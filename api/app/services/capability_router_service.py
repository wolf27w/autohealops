# -*- coding: utf-8 -*-
"""P6：类型驱动能力路由（2026-12-08）。

按 Run 的 resource_type 决定 Agent 可用的工具集合；不在集合内的调用直接拒绝。
- 路由层只做「能不能用」，不负责执行；执行仍走各 adapter/executor
- Docker/Swarm adapter 未接入时标记 unavailable，但路由表已就位
"""
from __future__ import annotations

from dataclasses import dataclass

CAPABILITIES: dict[str, tuple[dict, ...]] = {
    "k8s": (
        {"name": "list_pods", "available": True},
        {"name": "get_pod_logs", "available": True},
        {"name": "get_pod_events", "available": True},
        {"name": "describe_pod", "available": True},
        {"name": "exec_in_pod", "available": True},
        {"name": "query_prometheus", "available": True},
    ),
    "docker": (
        {"name": "docker_ps", "available": False, "reason": "Docker adapter 未接入（E1）"},
        {"name": "docker_logs", "available": False, "reason": "Docker adapter 未接入（E1）"},
        {"name": "docker_stats", "available": False, "reason": "Docker adapter 未接入（E1）"},
        {"name": "docker_exec", "available": False, "reason": "Docker adapter 未接入（E1）"},
    ),
    "jar": (
        {"name": "systemctl_status", "available": True},
        {"name": "journalctl", "available": True},
        {"name": "jvm_diagnose", "available": True},
        {"name": "ssh_exec", "available": True},
    ),
    "node": (
        {"name": "ssh_exec", "available": True},
        {"name": "journalctl", "available": True},
        {"name": "systemctl_status", "available": True},
        {"name": "node_metrics", "available": True},
    ),
    "db": (
        {"name": "sql_query", "available": True},
        {"name": "explain", "available": True},
        {"name": "slow_sql", "available": True},
        {"name": "lock_wait", "available": True},
    ),
}


@dataclass
class CapabilityDecision:
    allowed: bool
    capability: str
    resource_type: str
    reason: str = ""


def list_for(resource_type: str) -> list[dict]:
    return [dict(c) for c in CAPABILITIES.get(resource_type, ())]


def check(resource_type: str, capability: str) -> CapabilityDecision:
    """纯函数：判断某资源类型是否允许该能力。"""
    items = CAPABILITIES.get(resource_type)
    if not items:
        return CapabilityDecision(False, capability, resource_type, f"不支持的资源类型：{resource_type}")
    for item in items:
        if item["name"] == capability:
            if not item.get("available", True):
                return CapabilityDecision(False, capability, resource_type, item.get("reason") or "能力不可用")
            return CapabilityDecision(True, capability, resource_type)
    return CapabilityDecision(False, capability, resource_type, f"{resource_type} 不允许能力 {capability}")


async def for_run(run_id: int) -> dict | None:
    from app.services import run_service

    run = await run_service.get_run(run_id, include_steps=False)
    if run is None:
        return None
    rt = run.get("resource_type") or "k8s"
    return {"run_id": run_id, "resource_type": rt, "capabilities": list_for(rt)}
