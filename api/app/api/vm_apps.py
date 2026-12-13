# -*- coding: utf-8 -*-
"""虚拟机应用 API（R41 vm-app）：VM 上运行的服务/进程纳管

口径（2026-12-13）：
- 资产两级：Host（已纳管主机/VM）→ VmApp（VM 上的应用/服务）；
- 只读探测四件套：进程 TOP / systemd 状态 / 日志尾部 / 磁盘占用，
  命令构造与执行全部在 ``app.services.vm_app_service``，本文件只管 CRUD + 参数校验；
- 权限（RBAC 第二批）：列表按主机可见范围（项目绑定 ∪ 分组可见）过滤；
  创建/编辑/删除/探测校验主机 operate 权限，统一复用
  ``host_group_service.host_access``，无权一律 403；
- ``log_paths`` / ``ports`` 落库为 JSON 字符串，出参统一解析成数组；
- 错误一律走 ``{"code": 400/404, ...}`` 业务码，不让校验失败冒成 500。
"""
import json
import re

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from app.core.database import async_session
from app.middleware.permission import require_operator
from app.models import Host, VmApp
from app.services import host_group_service as hgs
from app.services import vm_app_service
from app.services.user_permission_service import visible_host_ids

router = APIRouter(prefix="/api/v1/vm-apps")

# systemd unit 名白名单（与 vm_app_service 同一口径）
_UNIT_RE = re.compile(r"^[A-Za-z0-9_.@-]+$")

_MAX_LOG_PATHS = 50
_MAX_PORTS = 50


def _ok(data=None) -> dict:
    return {"code": 200, "message": "success", "data": data}


def _err(message: str, code: int = 400) -> dict:
    return {"code": code, "message": message, "data": None}


def _json_list(raw) -> list:
    """健壮解析 JSON 数组字段（脏数据回退空列表）。"""
    try:
        data = json.loads(raw or "[]")
        return data if isinstance(data, list) else []
    except (TypeError, ValueError):
        return []


def _row(app: VmApp) -> dict:
    return {
        "id": app.id,
        "name": app.name,
        "host_id": app.host_id,
        "service_unit": app.service_unit or "",
        "deploy_dir": app.deploy_dir or "",
        "log_paths": _json_list(app.log_paths),
        "ports": [p for p in _json_list(app.ports) if isinstance(p, int)],
        "description": app.description or "",
        "enabled": bool(app.enabled),
        "created_at": str(app.created_at) if app.created_at else None,
    }


async def _require_host(user, host_id, action: str = "操作") -> Host:
    """按 host_id 取主机并校验 operate 权限：不存在 404，无权限 403。

    判定统一复用 ``host_group_service.host_access``（平台 admin / 分组角色 /
    项目主机绑定三者任一命中），不在本文件自建 ACL。
    """
    try:
        pk = int(host_id)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="主机 id 非法") from None
    async with async_session() as s:
        host = await s.get(Host, pk)
    if host is None:
        raise HTTPException(status_code=404, detail=f"主机 {pk} 不存在")
    if not await hgs.host_access(user, host, "operate"):
        raise HTTPException(status_code=403, detail=f"无该主机{action}权限")
    return host


async def _host_scope_ids(user, session) -> set[int] | None:
    """可见主机 id 集合；None = 全量（平台 admin）。

    口径与 ``hosts.py`` 列表一致：项目主机绑定 ∪ 分组可见主机，
    避免「列表可见但写操作被拒」这类不一致。
    """
    if hgs.is_platform_admin(user):
        return None
    ids: set[int] = set(await visible_host_ids(user) or [])
    gids = await hgs.visible_group_ids(user) or set()
    if gids:
        rows = (await session.execute(select(Host.id).where(Host.group_id.in_(gids)))).scalars()
        ids.update(rows)
    return ids


def _normalize_log_paths(raw) -> list[str]:
    """日志路径：列表或 JSON 字符串 → 绝对路径列表；非法抛 ValueError。"""
    paths = vm_app_service.parse_paths(raw)
    if len(paths) > _MAX_LOG_PATHS:
        raise ValueError(f"日志路径最多 {_MAX_LOG_PATHS} 条")
    return paths


def _normalize_ports(raw) -> list[int]:
    """端口：列表或 JSON 字符串 → 去重保序的端口号列表；非法抛 ValueError。"""
    if raw is None or raw == "":
        return []
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            # 允许前端直接送 "80,443"（含中文逗号）这种串
            data = [x.strip() for x in text.replace("，", ",").split(",") if x.strip()]
    else:
        data = raw
    if isinstance(data, bool):
        raise ValueError("端口必须是整数")
    if isinstance(data, int):
        data = [data]
    if isinstance(data, str):
        data = [x.strip() for x in data.replace("，", ",").split(",") if x.strip()]
    if not isinstance(data, (list, tuple)):
        raise ValueError("端口配置必须是数组")
    result: list[int] = []
    seen: set[int] = set()
    for item in data:
        if isinstance(item, bool):
            raise ValueError("端口必须是整数")
        if isinstance(item, str):
            item = item.strip()
            if not item:
                continue
        try:
            port = int(item)
        except (TypeError, ValueError):
            raise ValueError(f"端口必须是整数: {item}") from None
        if port < 1 or port > 65535:
            raise ValueError(f"端口超出范围（1-65535）: {port}")
        if port not in seen:
            seen.add(port)
            result.append(port)
    if len(result) > _MAX_PORTS:
        raise ValueError(f"端口最多 {_MAX_PORTS} 个")
    return result


def _validate_payload(payload: dict, partial: bool = False) -> str | None:
    """校验写入字段；返回错误文案（None=通过）。partial=True 时只校验出现的字段。"""
    if not partial or "name" in payload:
        name = str(payload.get("name") or "").strip()
        if not name:
            return "名称必填"
        if len(name) > 100:
            return "名称最长 100 字"
    if not partial or "host_id" in payload:
        host_id = payload.get("host_id")
        if host_id in (None, ""):
            return "主机必填"
        try:
            int(host_id)
        except (TypeError, ValueError):
            return "主机 id 非法"
    if "service_unit" in payload:
        unit = str(payload.get("service_unit") or "").strip()
        if unit and not _UNIT_RE.match(unit):
            return f"systemd 服务名非法: {unit}"
    if "deploy_dir" in payload:
        deploy_dir = str(payload.get("deploy_dir") or "").strip()
        if deploy_dir and not deploy_dir.startswith("/"):
            return "部署目录必须是绝对路径"
    if "log_paths" in payload:
        try:
            _normalize_log_paths(payload.get("log_paths"))
        except ValueError as exc:
            return str(exc)
    if "ports" in payload:
        try:
            _normalize_ports(payload.get("ports"))
        except ValueError as exc:
            return str(exc)
    return None


@router.get("")
async def list_vm_apps(host_id: int | None = None, user=Depends(require_operator)):
    async with async_session() as s:
        scope = await _host_scope_ids(user, s)
        if scope is not None and not scope:
            return _ok([])
        stmt = select(VmApp).order_by(VmApp.id.desc())
        if host_id is not None:
            stmt = stmt.where(VmApp.host_id == host_id)
        if scope is not None:
            stmt = stmt.where(VmApp.host_id.in_(scope))
        rows = (await s.execute(stmt)).scalars().all()
    return _ok([_row(r) for r in rows])


@router.post("")
async def create_vm_app(payload: dict, user=Depends(require_operator)):
    err = _validate_payload(payload)
    if err:
        return _err(err)
    host = await _require_host(user, payload["host_id"], "操作")
    host_id = host.id
    async with async_session() as s:
        app = VmApp(
            name=str(payload["name"]).strip(),
            host_id=host_id,
            service_unit=str(payload.get("service_unit") or "").strip(),
            deploy_dir=str(payload.get("deploy_dir") or "").strip(),
            log_paths=json.dumps(_normalize_log_paths(payload.get("log_paths")), ensure_ascii=False),
            ports=json.dumps(_normalize_ports(payload.get("ports"))),
            description=str(payload.get("description") or "").strip(),
            enabled=bool(payload.get("enabled", True)),
            created_by=int(getattr(user, "id", 0) or 0),
        )
        s.add(app)
        await s.commit()
        await s.refresh(app)
        return _ok(_row(app))


@router.put("/{app_id}")
async def update_vm_app(app_id: int, payload: dict, user=Depends(require_operator)):
    err = _validate_payload(payload, partial=True)
    if err:
        return _err(err)
    async with async_session() as s:
        app = await s.get(VmApp, app_id)
    if app is None:
        return _err(f"虚拟机应用 {app_id} 不存在", 404)
    # 现挂主机与目标主机都必须有 operate 权限，防止越权编辑 / 越权改挂
    await _require_host(user, app.host_id, "操作（编辑）")
    new_host_id = None
    if "host_id" in payload:
        new_host_id = (await _require_host(user, payload["host_id"], "操作（改挂）")).id
    async with async_session() as s:
        app = await s.get(VmApp, app_id)
        if app is None:
            return _err(f"虚拟机应用 {app_id} 不存在", 404)
        if new_host_id is not None:
            app.host_id = new_host_id
        if "name" in payload:
            app.name = str(payload["name"]).strip()
        if "service_unit" in payload:
            app.service_unit = str(payload.get("service_unit") or "").strip()
        if "deploy_dir" in payload:
            app.deploy_dir = str(payload.get("deploy_dir") or "").strip()
        if "log_paths" in payload:
            app.log_paths = json.dumps(_normalize_log_paths(payload.get("log_paths")), ensure_ascii=False)
        if "ports" in payload:
            app.ports = json.dumps(_normalize_ports(payload.get("ports")))
        if "description" in payload:
            app.description = str(payload.get("description") or "").strip()
        if "enabled" in payload:
            app.enabled = bool(payload.get("enabled"))
        await s.commit()
        await s.refresh(app)
        return _ok(_row(app))


@router.delete("/{app_id}")
async def delete_vm_app(app_id: int, user=Depends(require_operator)):
    async with async_session() as s:
        app = await s.get(VmApp, app_id)
    if app is None:
        return _err(f"虚拟机应用 {app_id} 不存在", 404)
    await _require_host(user, app.host_id, "操作（删除）")
    async with async_session() as s:
        app = await s.get(VmApp, app_id)
        if app is None:
            return _err(f"虚拟机应用 {app_id} 不存在", 404)
        await s.delete(app)
        await s.commit()
    return _ok({"id": app_id})


@router.post("/{app_id}/probe")
async def probe_vm_app(app_id: int, payload: dict, user=Depends(require_operator)):
    """执行一次只读探测；服务层把可预期失败收成 {tool, error}，这里转成 400。"""
    tool = str(payload.get("tool") or "").strip()
    if tool not in vm_app_service.PROBE_TOOLS:
        return _err(f"不支持的探测工具: {tool or '(空)'}")
    params = payload.get("params") or {}
    if not isinstance(params, dict):
        return _err("params 必须是对象")
    async with async_session() as s:
        app = await s.get(VmApp, app_id)
    if app is None:
        return _err(f"虚拟机应用 {app_id} 不存在", 404)
    await _require_host(user, app.host_id, "操作（探测）")
    result = await vm_app_service.probe(app_id, tool, params)
    if isinstance(result, dict) and result.get("error"):
        return _err(str(result["error"]))
    return _ok(result)
