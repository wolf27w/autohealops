# -*- coding: utf-8 -*-
"""修复计划执行器：支持「平台内置动作」步骤（2026-10-29）

背景：原来的修复计划 steps 全是 shell 命令，交给 executor 的 `ExecutePlan` 逐条跑。
「探针调参」这类动作不是 shell，而是结构化 API 调用（executor `UpdateProbe`），
硬塞成 shell 既不可靠也不可审计。

做法：step 里带 `platform_action` 的由 api-server 本地执行，其余仍交 executor。
两种步骤可以混用（按原顺序执行，进度统一成 execute_plan 的 progress 结构）。

step 示例：
    {"platform_action": "update_probe",
     "description": "调整 deployment efreight-prm 容器 efreight-prm 的 liveness 探针：timeout 1s→5s，failureThreshold 1→3",
     "params": {"namespace": "prod-lch", "deployment": "efreight-prm", "container": "efreight-prm",
                "probe_type": "liveness", "probe_kind": "httpGet", "path": "/actuator/health",
                "port": 8082, "timeout_seconds": 5, "failure_threshold": 3,
                "period_seconds": 10, "initial_delay_seconds": 40, "success_threshold": 1}}
"""
import json
import os

from app.clients.executor_client import executor_client
from app.core.logging import get_logger

logger = get_logger("api-server.plan_runner")

# 执行失败后是否自动执行计划里的 rollback_command（逆序）。
# 2026-11-25：老板口径「应用层变差自动回滚开」；只回滚**已实际执行**的步骤，未跑到的步骤不回滚。
AUTO_ROLLBACK_ON_FAILURE = os.getenv("AUTO_ROLLBACK_ON_FAILURE", "true").lower() in ("1", "true", "yes", "on")


def _run_update_probe(cluster_id: int, params: dict, trace_id: str = "") -> tuple[bool, str]:
    probe = {
        "container": params.get("container", ""),
        "probe_type": params.get("probe_type", ""),
        "probe_kind": params.get("probe_kind", ""),
        "path": params.get("path", ""),
        "port": int(params.get("port") or 0),
        "command": params.get("command") or [],
        "initial_delay_seconds": int(params.get("initial_delay_seconds") or 0),
        "period_seconds": int(params.get("period_seconds") or 0),
        "timeout_seconds": int(params.get("timeout_seconds") or 0),
        "failure_threshold": int(params.get("failure_threshold") or 0),
        "success_threshold": int(params.get("success_threshold") or 0),
    }
    r = executor_client.update_probe(
        cluster_id, params.get("namespace", ""), params.get("deployment", ""), probe, trace_id)
    return bool(r.get("success")), (r.get("message") or r.get("error") or "")[:300]


def _run_rollback(cluster_id: int, params: dict, trace_id: str = "") -> tuple[bool, str]:
    """2026-11-23 R70/R75.5：回滚到指定/上一个版本（平台动作，走 executor RollbackWorkload RPC）。

    params: {namespace, deployment, to_revision(可选，0=上一个), kind(可选，默认 deployment；支持 statefulset/daemonset)}
    注：deployment 键为工作负载名（沿用历史命名，兼容已有计划），kind 非 deployment 时同名键即 STS/DS 名。
    """
    ns = params.get("namespace", "")
    name = params.get("deployment", "") or params.get("name", "")
    kind = str(params.get("kind") or "deployment").lower()
    to_rev = int(params.get("to_revision") or 0)
    r = executor_client.rollback_workload(cluster_id, kind, ns, name, to_rev, trace_id)
    if not r.get("success"):
        return False, (r.get("message") or r.get("error") or "回滚失败")[:300]
    return True, (r.get("message") or f"已回滚 {ns}/{name} 到 revision {r.get('to_revision')}")[:300]


_PLATFORM_ACTIONS = {"update_probe": _run_update_probe, "rollback_deployment": _run_rollback}


def _run_platform_action(cluster_id: int, step: dict, trace_id: str) -> tuple[bool, str]:
    name = step.get("platform_action", "")
    fn = _PLATFORM_ACTIONS.get(name)
    if not fn:
        return False, f"未知平台动作: {name}"
    try:
        return fn(cluster_id, step.get("params") or {}, trace_id)
    except Exception as e:  # noqa: BLE001
        logger.error("平台动作 %s 执行异常: %s", name, e)
        return False, str(e)[:300]


def run_plan(cluster_id: int, plan_id: int, plan_json: str, trace_id: str = "") -> list[dict]:
    """执行修复计划（同步；调用方用 asyncio.to_thread 包装）

    返回与 executor `ExecutePlan` 同构的 progress 列表：
    [{step_index, command, success, output, message, finished}]
    """
    try:
        steps = json.loads(plan_json or "{}").get("steps") or []
    except json.JSONDecodeError:
        steps = []
    if not steps:
        return []

    if not isinstance(steps, list) or any(not isinstance(s, dict) for s in steps):
        raise ValueError("修复计划 steps 必须是对象数组")
    progress: list[dict] = []
    executed_shell: list[dict] = []
    failed = False
    index = 0
    # 连续命令仍交给执行器做灰度处理；平台动作保持计划中的原始位置。
    while index < len(steps) and not failed:
        step = steps[index]
        if step.get("platform_action"):
            ok, msg = _run_platform_action(cluster_id, step, trace_id)
            progress.append({"step_index": index, "command": step.get("description") or step["platform_action"],
                             "success": ok, "output": msg, "message": msg, "finished": False})
            failed = not ok
            index += 1
            continue
        end = index
        while end < len(steps) and not steps[end].get("platform_action"):
            end += 1
        batch = steps[index:end]
        succeeded: set[int] = set()
        try:
            for raw in executor_client.execute_plan(
                cluster_id, plan_id, json.dumps({"steps": batch}, ensure_ascii=False), trace_id
            ):
                item = dict(raw)
                local_index = int(item.get("step_index", -1))
                item["step_index"] = index + local_index if local_index >= 0 else -1
                item["finished"] = False
                progress.append(item)
                if not item.get("success"):
                    failed = True
                elif 0 <= local_index < len(batch):
                    succeeded.add(local_index)
            if len(succeeded) != len(batch):
                failed = True
                progress.append({"step_index": index, "command": "execute_plan", "success": False,
                                 "output": "", "message": "执行器未确认全部步骤成功", "finished": False})
        except Exception as e:  # noqa: BLE001
            failed = True
            progress.append({"step_index": index, "command": "execute_plan", "success": False,
                             "output": str(e)[:300], "message": str(e)[:300], "finished": False})
        executed_shell.extend(batch[i] for i in sorted(succeeded))
        index = end

    if failed and AUTO_ROLLBACK_ON_FAILURE:
        rb_steps = [s for s in executed_shell if (s.get("rollback_command") or "").strip()]
        if rb_steps:
            try:
                rb = executor_client.rollback_plan(
                    cluster_id, plan_id, json.dumps({"steps": rb_steps}, ensure_ascii=False), trace_id)
                ok, msg = bool(rb.get("success")), str(rb.get("message") or "")[:300]
            except Exception as e:  # noqa: BLE001
                ok, msg = False, str(e)[:300]
            progress.append({"step_index": len(steps), "command": "auto_rollback", "success": ok,
                             "output": msg, "message": msg, "finished": False})
    if progress:
        progress[-1]["finished"] = True
    return progress


def execution_error(progress: list[dict]) -> str:
    """自动与审批路径共享结果判定；空结果或任何失败都不能算执行成功。"""
    if not progress:
        return "修复计划未执行任何步骤"
    failures = [p for p in progress if not p.get("success")]
    return "; ".join(str(p.get("message") or p.get("output") or "步骤执行失败") for p in failures)[:1000]
