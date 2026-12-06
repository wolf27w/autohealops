# -*- coding: utf-8 -*-
"""应用登记服务（C1）：runtime 枚举、target_json 校验、序列化。

Phase 1 只做登记与状态占位：
- `validate_target` 是纯函数，便于单测；
- `check_target_exists` 只校验平台已纳管对象（K8s 集群 / 主机）；
  Docker/Swarm endpoint 模型属 Phase 2 E1/E3，当前跳过存在性校验。
"""
import json
from typing import Any

from sqlalchemy import select

from app.core.database import async_session
from app.models import Cluster, Host

RUNTIME_TYPES = ("k8s", "docker", "swarm", "jar")

# 必填字段（除 jar 二选一外，其余全部必填且非空）
REQUIRED_FIELDS: dict[str, tuple[str, ...]] = {
    "k8s": ("cluster_id", "namespace", "kind", "name"),
    "docker": ("endpoint_id", "container_name"),
    "swarm": ("endpoint_id", "service_name"),
    "jar": ("host_id",),
}

_INT_FIELDS = {
    "k8s": ("cluster_id",),
    "docker": ("endpoint_id",),
    "swarm": ("endpoint_id",),
    "jar": ("host_id",),
}


def parse_target(raw: Any) -> dict:
    """target 允许 dict 或 JSON 字符串；非法返回空 dict。"""
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            value = json.loads(raw)
        except (TypeError, ValueError):
            return {}
        return value if isinstance(value, dict) else {}
    return {}


def validate_target(runtime_type: str, target: Any) -> list[str]:
    """校验 runtime_type + target，返回错误列表（空 = 通过）。"""
    errors: list[str] = []
    if runtime_type not in RUNTIME_TYPES:
        return [f"runtime_type 必须是 {'/'.join(RUNTIME_TYPES)}"]

    data = parse_target(target)
    if not data:
        return ["target 必须是 JSON 对象"]

    for field in REQUIRED_FIELDS[runtime_type]:
        value = data.get(field)
        if isinstance(value, str):
            value = value.strip()
        if value in (None, ""):
            errors.append(f"target.{field} 必填")

    for field in _INT_FIELDS[runtime_type]:
        if data.get(field) in (None, ""):
            continue
        try:
            int(data[field])
        except (TypeError, ValueError):
            errors.append(f"target.{field} 必须是整数")

    if runtime_type == "jar":
        unit = (data.get("unit_name") or "").strip() if isinstance(data.get("unit_name"), str) else data.get("unit_name")
        jar_path = (data.get("jar_path") or "").strip() if isinstance(data.get("jar_path"), str) else data.get("jar_path")
        if not unit and not jar_path:
            errors.append("target.unit_name 与 target.jar_path 至少填一个")

    return errors


async def check_target_exists(runtime_type: str, target: Any) -> str | None:
    """校验目标是否已纳管；返回错误消息，None = 通过/不适用。"""
    data = parse_target(target)
    if runtime_type == "k8s":
        try:
            cluster_id = int(data.get("cluster_id"))
        except (TypeError, ValueError):
            return "target.cluster_id 必须是整数"
        async with async_session() as session:
            cluster = await session.get(Cluster, cluster_id)
        if not cluster:
            return f"集群 {cluster_id} 不存在"
    elif runtime_type == "jar":
        try:
            host_id = int(data.get("host_id"))
        except (TypeError, ValueError):
            return "target.host_id 必须是整数"
        async with async_session() as session:
            host = await session.get(Host, host_id)
        if not host:
            return f"主机 {host_id} 不存在"
    # docker/swarm：Phase 2 E1/E3 引入 endpoint 模型后再校验
    return None


def application_to_dict(app, project_name: str = "") -> dict:
    return {
        "id": app.id,
        "project_id": app.project_id,
        "project_name": project_name,
        "environment": app.environment or "",
        "name": app.name,
        "runtime_type": app.runtime_type,
        "target": parse_target(app.target_json),
        "health_check": parse_target(app.health_check_json) if app.health_check_json else None,
        "log_path": app.log_path or "",
        "config": parse_target(app.config_json) if app.config_json else None,
        "status": app.status,
        "created_by": app.created_by,
        "created_at": str(app.created_at) if app.created_at else "",
        "updated_at": str(app.updated_at) if app.updated_at else "",
    }
