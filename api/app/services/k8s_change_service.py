# -*- coding: utf-8 -*-
"""k8s_change 审批执行器（A2-3，2026-12-08）。

审批单经四眼通过后，按 target_json + action + params 执行 K8s 变更。
安全约束：
- 仅允许白名单动作（删除 Pod / 滚动重启 / 回滚 / 扩缩容 / 节点封锁）
- 资源名、命名空间、Kind 全部正则校验，禁止 shell 拼接注入
- 命令在目标集群由 executor 执行，结果回写审批单
"""
from __future__ import annotations

import re

from app.core.logging import get_logger

logger = get_logger("api-server.k8s_change")

# DNS label / 资源名（允许 . 以兼容部分 StatefulSet）
_NAME_RE = re.compile(r"^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$")
# 节点名（部分环境含大写/下划线）
_NODE_RE = re.compile(r"^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$")

WORKLOAD_KINDS = ("deployment", "statefulset", "daemonset")
ALLOWED_ACTIONS = ("delete_pod", "rolling_restart", "rollback", "scale", "cordon", "uncordon")


def _name(value) -> str:
    s = str(value or "").strip()
    return s if _NAME_RE.match(s) else ""


def build_kubectl_command(action: str, target: dict, params: dict | None = None) -> tuple[str | None, str | None]:
    """构造 kubectl 命令。返回 (command, error)。纯函数，便于离线单测。"""
    action = (action or "").strip()
    params = params or {}
    if action not in ALLOWED_ACTIONS:
        return None, f"k8s_change 不支持动作 {action or '(空)'}"

    ns = _name(target.get("namespace"))
    name = _name(target.get("name") or target.get("resource_name"))
    kind = str(target.get("kind") or target.get("resource_type") or "").strip().lower()

    if action in ("cordon", "uncordon"):
        node = str(target.get("node") or name).strip()
        if not _NODE_RE.match(node):
            return None, "节点名非法或缺失"
        return f"kubectl {action} {node}", None

    if not ns:
        return None, "target 缺少合法 namespace"
    if not name:
        return None, "target 缺少合法资源名"

    if action == "delete_pod":
        return f"kubectl delete pod {name} -n {ns}", None

    if kind not in WORKLOAD_KINDS:
        return None, f"动作 {action} 仅支持 {', '.join(WORKLOAD_KINDS)}"

    if action == "rolling_restart":
        return f"kubectl rollout restart {kind}/{name} -n {ns}", None
    if action == "rollback":
        return f"kubectl rollout undo {kind}/{name} -n {ns}", None

    # scale
    try:
        replicas = int(params.get("replicas", target.get("replicas")))
    except (TypeError, ValueError):
        return None, "scale 需要整数参数 replicas"
    if replicas < 0 or replicas > 1000:
        return None, "replicas 必须在 0~1000"
    return f"kubectl scale {kind}/{name} -n {ns} --replicas={replicas}", None


async def execute(approval) -> str:
    """执行审批单（由 approval_engine 调用）。"""
    from app.clients.executor_client import executor_client
    from app.services.approval_engine_service import parse_target

    target, params = parse_target(approval.target_json)
    command, err = build_kubectl_command(approval.action, target, params)
    if err:
        raise ValueError(err)

    try:
        cluster_id = int(target.get("cluster_id"))
    except (TypeError, ValueError):
        raise ValueError("target 缺少合法 cluster_id")

    ns = str(target.get("namespace") or "")
    result = await executor_client.acall(executor_client.execute_command, cluster_id, ns, command)
    if not result.get("success"):
        raise RuntimeError(f"执行失败：{(result.get('error') or '')[:300]}")
    output = (result.get("output") or "").strip()
    logger.info("k8s_change 审批 %s 执行成功：%s", approval.id, command)
    return f"已执行：{command}" + (f"；输出：{output[:300]}" if output else "")
