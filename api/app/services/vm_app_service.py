# -*- coding: utf-8 -*-
"""R41 vm-app 只读探测服务（2026-12-13）。

口径：
- 只做四类只读探测：进程 TOP、systemd 状态、日志尾部、磁盘占用；
- 命令白名单硬编码，unit 名严格正则，日志只允许读应用配置的白名单路径；
- 任何处置动作（重启/停服/清理）都不在这里，走审批链路。
- 探测命令统一以 ``role="readonly"`` 过 command_guard，主机侧再兜一层。

纯函数（可直接单测，不碰 DB/主机）：
    parse_paths(raw) -> list[str]
    build_probe_command(app, tool, params=None) -> str
"""
from __future__ import annotations

import json
import re
import shlex
from typing import Any

from app.core.database import async_session
from app.models import Host, VmApp

# stdout 截断上限（200KB），避免大日志把 API/前端拖死
MAX_STDOUT_BYTES = 200 * 1024

DEFAULT_TOP_N = 20
MAX_TOP_N = 100
DEFAULT_TAIL_N = 200
MAX_TAIL_N = 2000

PROBE_TOOLS = ("proc_top", "service_status", "read_log", "disk_usage")

# systemd unit 名白名单（与 vm_change_service 一致：不接受空格/分号/管道等）
_UNIT_RE = re.compile(r"^[A-Za-z0-9_.@-]+$")

PROBE_TIMEOUT_SEC = 30.0


def _resolve_count(params: dict | None, key: str, default: int, maximum: int) -> int:
    """取 n 参数并夹到 [1, maximum]；非整数直接 ValueError。"""
    raw: Any = (params or {}).get(key, default)
    if isinstance(raw, bool):
        raise ValueError(f"{key} 必须是整数")
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise ValueError(f"{key} 必须是整数")
    if value < 1:
        value = 1
    if value > maximum:
        value = maximum
    return value


def parse_paths(raw) -> list[str]:
    """解析日志路径配置：JSON 字符串 / 列表 → 去重保序的绝对路径列表。

    - 空值返回 []；
    - 每一项必须是绝对路径（以 / 开头），否则 ValueError；
    - 重复项保序去重；空白项忽略。
    """
    if raw is None:
        return []
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError("日志路径配置不是合法 JSON") from exc
    else:
        data = raw

    if not isinstance(data, (list, tuple)):
        raise ValueError("日志路径配置必须是数组")

    result: list[str] = []
    seen: set[str] = set()
    for item in data:
        if not isinstance(item, str):
            raise ValueError("日志路径必须是字符串")
        path = item.strip()
        if not path:
            continue
        if "\x00" in path:
            raise ValueError("日志路径包含非法字符")
        if not path.startswith("/"):
            raise ValueError(f"日志路径必须是绝对路径: {path}")
        if path not in seen:
            seen.add(path)
            result.append(path)
    return result


def build_probe_command(app, tool: str, params: dict | None = None) -> str:
    """构造只读探测命令。app 只需有 service_unit / log_paths 属性。

    非法 tool、非法 unit、非白名单路径、非法 n 一律 ValueError。
    """
    tool = (tool or "").strip()
    params = params or {}

    if tool == "proc_top":
        n = _resolve_count(params, "n", DEFAULT_TOP_N, MAX_TOP_N)
        return f"ps -eo pid,pcpu,pmem,rss,args --sort=-pcpu | head -n {n}"

    if tool == "service_status":
        unit = str(params.get("unit") or getattr(app, "service_unit", "") or "").strip()
        if not unit:
            raise ValueError("service_status 需要 unit（应用未配置 systemd 服务）")
        if not _UNIT_RE.match(unit):
            raise ValueError(f"unit 名非法: {unit}")
        return f"systemctl status {unit} --no-pager || true"

    if tool == "read_log":
        path = str(params.get("path") or "").strip()
        if not path:
            raise ValueError("read_log 需要 path")
        if not path.startswith("/"):
            raise ValueError(f"日志路径必须是绝对路径: {path}")
        if ".." in path.split("/"):
            raise ValueError(f"日志路径不允许包含 ..: {path}")
        if "\x00" in path:
            raise ValueError("日志路径包含非法字符")
        allowed = parse_paths(getattr(app, "log_paths", "[]"))
        if path not in allowed:
            raise ValueError(f"日志路径不在白名单内: {path}")
        n = _resolve_count(params, "n", DEFAULT_TAIL_N, MAX_TAIL_N)
        return f"tail -n {n} {shlex.quote(path)}"

    if tool == "disk_usage":
        return "df -h"

    raise ValueError(f"不支持的探测工具: {tool or '(空)'}")


async def probe(app_id: int, tool: str, params: dict | None = None) -> dict:
    """执行一次只读探测。

    返回 {tool, exit_code, stdout, stderr}；应用不存在/被禁用/主机缺失/
    命令非法/执行失败时返回 {tool, error}，不向上抛异常。
    """
    tool_name = (tool or "").strip()

    try:
        pk = int(app_id)
    except (TypeError, ValueError):
        return {"tool": tool_name, "error": f"应用 id 非法: {app_id!r}"}

    async with async_session() as session:
        app = await session.get(VmApp, pk)
        if app is None:
            return {"tool": tool_name, "error": f"虚拟机应用 {pk} 不存在"}
        if not app.enabled:
            return {"tool": tool_name, "error": f"应用 {app.name} 已禁用，禁止探测"}
        host = await session.get(Host, app.host_id)

    if host is None:
        return {"tool": tool_name, "error": f"应用 {app.name} 绑定的主机 {app.host_id} 不存在"}

    try:
        command = build_probe_command(app, tool_name, params)
    except ValueError as exc:
        return {"tool": tool_name, "error": str(exc)}

    from app.services import host_exec_service

    try:
        result = await host_exec_service.run_command(
            host, command, timeout=PROBE_TIMEOUT_SEC, role="readonly"
        )
    except RuntimeError as exc:
        return {"tool": tool_name, "error": f"主机命令执行失败: {exc}"}

    stdout = result.get("stdout") or ""
    if isinstance(stdout, bytes):
        stdout = stdout.decode("utf-8", "replace")
    if len(stdout) > MAX_STDOUT_BYTES:
        stdout = stdout[:MAX_STDOUT_BYTES]

    stderr = result.get("stderr") or ""
    if isinstance(stderr, bytes):
        stderr = stderr.decode("utf-8", "replace")

    return {
        "tool": tool_name,
        "exit_code": int(result.get("exit_code", -1)),
        "stdout": stdout,
        "stderr": stderr,
    }
