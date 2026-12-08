# -*- coding: utf-8 -*-
"""vm_change 审批执行器（A2-3 / E2，2026-12-08）。

通过 SSH 在目标主机执行 systemd 服务操作。安全约束：
- 仅允许 start / stop / restart
- unit 名严格白名单正则，命令不做任何 shell 拼接
- 操作写审计（approval_engine._finish 已落 execution 审计）
"""
from __future__ import annotations

import asyncio
import re

from app.core.database import async_session
from app.core.logging import get_logger
from app.models import Host

logger = get_logger("api-server.vm_change")

# systemd unit 名白名单（与 E2 规格一致）
_UNIT_RE = re.compile(r"^[a-zA-Z0-9_.@-]+$")
ALLOWED_ACTIONS = ("start", "stop", "restart")


def build_systemctl_command(action: str, unit: str) -> tuple[str | None, str | None]:
    """构造 systemctl 命令。返回 (command, error)。纯函数。"""
    action = (action or "").strip()
    unit = (unit or "").strip()
    if action not in ALLOWED_ACTIONS:
        return None, f"vm_change 不支持动作 {action or '(空)'}"
    if not _UNIT_RE.match(unit):
        return None, "unit 名非法或缺失"
    return f"systemctl {action} {unit}", None


async def execute(approval) -> str:
    """执行审批单：SSH 到目标主机执行 systemctl。"""
    from app.services import host_ssh
    from app.services.approval_engine_service import parse_target

    target, params = parse_target(approval.target_json)
    unit = str(params.get("unit") or target.get("unit") or target.get("unit_name") or "").strip()
    action = approval.action or str(params.get("action") or "").strip()
    command, err = build_systemctl_command(action, unit)
    if err:
        raise ValueError(err)

    try:
        host_id = int(target.get("host_id"))
    except (TypeError, ValueError):
        raise ValueError("target 缺少合法 host_id")

    async with async_session() as session:
        host = await session.get(Host, host_id)
    if host is None:
        raise ValueError(f"主机 {host_id} 不存在")
    if (host.source or "direct") == "agent":
        raise ValueError("agent 主机不支持平台直连 systemctl（需 host runtime）")

    conn = None
    try:
        conn = await asyncio.wait_for(host_ssh.connect(host, connect_timeout=8), timeout=15)
        result = await asyncio.wait_for(conn.run(command), timeout=30)
        if result.exit_status != 0:
            stderr = (result.stderr or "").strip()
            # 非 root 且已配置免密 sudo 时补一次，不交互、不等待密码
            if "permission denied" in stderr.lower() or "access denied" in stderr.lower():
                result = await asyncio.wait_for(conn.run(f"sudo -n {command}"), timeout=30)
            if result.exit_status != 0:
                raise RuntimeError(f"systemctl 失败(exit {result.exit_status}): {(result.stderr or '').strip()[:300]}")
    except asyncio.TimeoutError:
        raise RuntimeError("连接或执行超时")
    finally:
        if conn is not None:
            conn.close()
            try:
                await conn.wait_closed()
            except Exception:  # noqa: BLE001
                pass

    logger.info("vm_change 审批 %s 执行成功：host=%s %s", approval.id, host_id, command)
    return f"已在主机 {host.name} 执行：{command}"
