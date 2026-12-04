# -*- coding: utf-8 -*-
"""统一动作网关（Action Gateway，第一阶段：进程内模块化）。

目标：把「变更类动作」的鉴权 + 审计 + 参数绑定收敛到一个入口，避免每个路由各写一套。
当前阶段覆盖高风险旁路（MCP 工具 / 批量执行 / 定时任务脚本），后续可把资源变更路由逐步迁入。

设计：
- 动作必须显式注册（未注册 = 拒绝），防止新入口绕过。
- 资源级权限：cluster（集群+namespace）或 db（数据库连接）统一走 user_permission_service。
- 参数哈希：审批/执行前后校验目标+参数未被替换（与 approvals.params_hash 配合）。
- 审计：写动作统一落 audit_record；审计失败则拒绝执行（fail-closed）。
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from app.core.logging import get_logger
from app.core.security import generate_trace_id
from app.services import audit_service
from app.services.user_permission_service import check_cluster_permission, check_db_permission

logger = get_logger("api-server.action_gateway")


class ActionDenied(Exception):
    """动作被拒绝（权限不足/未注册/角色不符）。"""


@dataclass(frozen=True)
class ActionSpec:
    name: str
    risk: str                 # low / medium / high / critical
    resource: str             # cluster / db / none
    required: str = "operate"  # read / operate
    allow_roles: tuple[str, ...] = ("admin", "operator")


_REGISTRY: dict[str, ActionSpec] = {}


def register(spec: ActionSpec) -> ActionSpec:
    """注册动作（重复注册直接覆盖，便于测试/扩展）。"""
    _REGISTRY[spec.name] = spec
    return spec


def get_spec(action: str) -> ActionSpec:
    spec = _REGISTRY.get(action)
    if spec is None:
        raise ActionDenied(f"未注册的动作：{action}")
    return spec


def list_actions() -> list[ActionSpec]:
    return sorted(_REGISTRY.values(), key=lambda s: s.name)


def params_hash(action: str, target: dict, params: dict) -> str:
    """目标 + 动作 + 参数的规范化 SHA256（审批单绑定用）。"""
    canonical = json.dumps(
        {"action": action, "target": target, "params": params},
        sort_keys=True, ensure_ascii=False, default=str, separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def guard(user, action: str, *, cluster_id: int | None = None, namespace: str = "",
                db_conn_id: int | None = None) -> ActionSpec:
    """鉴权闸门：角色 + 资源级权限。不通过抛 ActionDenied。"""
    spec = get_spec(action)
    if spec.allow_roles and getattr(user, "role", "") not in spec.allow_roles:
        raise ActionDenied(f"动作 {action} 需要角色 {spec.allow_roles}")
    if spec.resource == "cluster":
        if cluster_id is None:
            raise ActionDenied(f"动作 {action} 缺少 cluster_id")
        if not await check_cluster_permission(user, int(cluster_id), namespace or "", required=spec.required):
            raise ActionDenied(f"无集群/命名空间权限：cluster={cluster_id} ns={namespace or '*'}")
    elif spec.resource == "db":
        if db_conn_id is None:
            raise ActionDenied(f"动作 {action} 缺少 db_conn_id")
        if not await check_db_permission(user, int(db_conn_id), required=spec.required):
            raise ActionDenied(f"无数据库连接权限：conn={db_conn_id}")
    return spec


async def audit(user, action: str, *, cluster_id: int | None = None, namespace: str = "",
                params: dict | None = None, detail: str = "") -> str:
    """写动作审计（fail-closed：审计异常由调用方决定是否拒绝执行）。"""
    payload = {
        "source": "action_gateway",
        "action": action,
        "user": getattr(user, "username", ""),
        "role": getattr(user, "role", ""),
        "cluster_id": cluster_id,
        "namespace": namespace,
        "params": params or {},
        "detail": detail,
    }
    return await audit_service.create_audit_record(
        generate_trace_id(),
        trigger_snapshot=json.dumps({"source": "action_gateway", "action": action}, ensure_ascii=False),
        execution_detail=json.dumps(payload, ensure_ascii=False, default=str),
    )


# ---------- 内置动作注册（第一阶段覆盖高风险旁路）----------
register(ActionSpec("mcp.tool.read", "low", "cluster", "read", ()))
register(ActionSpec("mcp.tool.operate", "medium", "cluster", "operate"))
register(ActionSpec("mcp.db.read", "low", "db", "read", ()))
register(ActionSpec("batch.create", "medium", "cluster", "operate"))
register(ActionSpec("batch.execute", "high", "cluster", "operate"))
register(ActionSpec("custom_task.create", "medium", "cluster", "operate"))
register(ActionSpec("custom_task.script", "high", "cluster", "operate", ("admin",)))
