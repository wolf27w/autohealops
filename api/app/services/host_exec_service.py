# -*- coding: utf-8 -*-
"""主机非交互命令执行（R3）：direct=平台 SSH；agent=经隧道由集群内 agent SSH。

口径：
- agent 主机的 SSH 凭据只在 agent 本地（hosts.json + 挂载私钥），平台不保存、不下发；
- 平台按 host.source_key 找 agent 侧配置，命令与结果走 mTLS 隧道；
- 仅用于一次性命令（健康检查/变更脚本）；交互式终端走 HostTerminalStream（R4）。
"""
from __future__ import annotations

import asyncio
import json

from app.core.logging import get_logger
from app.models import Host
from app.services import command_guard, host_ssh

logger = get_logger("api-server.host-exec")


async def run_command(
    host: Host,
    command: str,
    timeout: float = 30.0,
    role: str | None = None,
) -> dict:
    """执行一条命令，返回 {exit_code, stdout, stderr}；失败抛 RuntimeError。"""
    command = (command or "").strip()
    if not command:
        raise RuntimeError("命令为空")
    if role is not None:
        allowed, reason = command_guard.check_command_for_role(command, role)
        if not allowed:
            logger.warning("主机命令被角色策略拦截: role=%s reason=%s command=%s", role, reason, command)
            return {
                "exit_code": 403,
                "stdout": "",
                "stderr": reason or "命令被角色策略拦截",
            }
    source = (getattr(host, "source", "direct") or "direct").strip()
    if source == "agent":
        cluster_id = getattr(host, "cluster_id", None)
        key = (getattr(host, "source_key", "") or "").strip()
        if not cluster_id or not key:
            raise RuntimeError("agent 主机缺少集群/key 归属信息")
        from app.clients.executor_client import check_agent_feature
        err = check_agent_feature(int(cluster_id), "host_exec")
        if err:
            raise RuntimeError(err)
        from app import hub
        payload = json.dumps({
            "key": key,
            "command": command,
            "timeout_sec": int(timeout),
        }, ensure_ascii=False).encode()
        raw = await asyncio.to_thread(
            hub.call, int(cluster_id), "ExecHostCommand", payload, float(timeout) + 5.0,
        )
        data = json.loads(raw)
        if data.get("error"):
            raise RuntimeError(str(data["error"]))
        return {
            "exit_code": int(data.get("exit_code") or 0),
            "stdout": data.get("stdout") or "",
            "stderr": data.get("stderr") or "",
        }

    conn = None
    try:
        conn = await asyncio.wait_for(host_ssh.connect(host, connect_timeout=8), timeout=15)
        result = await asyncio.wait_for(conn.run(command), timeout=timeout)
        return {
            "exit_code": int(result.exit_status or 0),
            "stdout": result.stdout or "",
            "stderr": result.stderr or "",
        }
    except asyncio.TimeoutError:
        raise RuntimeError("连接或执行超时")
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(host_ssh.describe_error(e))
    finally:
        if conn is not None:
            conn.close()
            try:
                await conn.wait_closed()
            except Exception:  # noqa: BLE001
                pass
