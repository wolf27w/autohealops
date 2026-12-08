# -*- coding: utf-8 -*-
"""D3：App / DB Agent 封装（2026-12-08）。

把现有 tool_registry 的只读工具封装成可独立调用的 Agent：
- 每一步写 AgentStep（P5 trace）
- 结果写 Evidence Bus（findings，P3 去重）
- 预算走 agent_protocol（调用次数/深度）

当前支持：
- app：get_pod_metrics / describe_pod / search_logs / get_workload_events_timeline
- db：query_db_health
"""
from __future__ import annotations

from app.services import evidence_service, run_service, tool_registry
from app.services.incident_context_service import incident_id_for_run

APP_TOOLS = (
    ("get_pod_metrics", {}),
    ("describe_pod", {}),
    ("search_logs", {}),
    ("get_workload_events_timeline", {}),
)
DB_TOOLS = (("query_db_health", {}),)


def _context(run: dict) -> dict:
    target = run.get("target") or {}
    rt = run.get("resource_type") or "k8s"
    ctx = {
        "cluster_id": target.get("cluster_id"),
        "namespace": target.get("namespace") or "",
        "pod_name": target.get("name") or target.get("pod_name") or "",
        "workload_name": target.get("deployment") or target.get("name") or "",
        "db_conn_id": target.get("db_connection_id") or target.get("conn_id"),
        "user_id": run.get("created_by") or 0,
    }
    if rt == "db":
        ctx["pod_name"] = ""
    return ctx


def default_plan(agent: str) -> tuple:
    return DB_TOOLS if agent == "db" else APP_TOOLS


async def run_agent(run_id: int, agent: str, tools: list[tuple[str, dict]] | None = None) -> dict:
    """执行一次 Agent 取证。agent: app|db。返回 {steps, findings, errors}。"""
    run = await run_service.get_run(run_id, include_steps=False)
    if run is None:
        raise KeyError("Run 不存在")
    plan = tools or default_plan(agent)
    ctx = _context(run)
    incident_id = incident_id_for_run(run_id)
    agent_name = "db_agent" if agent == "db" else "app_agent"
    source = "mysql" if agent == "db" else "k8s"

    steps: list[dict] = []
    findings: list[int] = []
    errors: list[str] = []

    for tool_name, args in plan:
        try:
            step = await run_service.append_step(
                run_id=run_id, agent=agent_name, action=tool_name, status="running",
                call_no=1, depth=1, tool=tool_name, params=args or None,
            )
        except Exception as e:  # 预算超限等
            errors.append(str(e))
            break

        try:
            result = await tool_registry.execute_tool(tool_name, args or {}, ctx)
            ok = bool(result.get("success"))
            output = (result.get("output") or "")[:4000]
            summary = output[:500] if ok else (result.get("error") or "执行失败")[:500]
            await run_service.finish_step(
                step["id"], status="done" if ok else "failed",
                result_summary=summary,
                result={"output": output[:2000]} if ok else {"error": result.get("error")},
            )
            if ok:
                fid = await evidence_service.create_finding(
                    incident_id=incident_id,
                    trace_id=f"run-{run_id}-step-{step['id']}",
                    agent=("db" if agent == "db" else "app"),
                    source=source,
                    target=ctx,
                    query_text=tool_name,
                    result_summary=output[:2000],
                    confidence=0.6,
                    risk="low",
                )
                findings.append(fid)
            else:
                errors.append(f"{tool_name}: {result.get('error')}")
        except Exception as e:  # noqa: BLE001
            errors.append(f"{tool_name}: {e}")
            try:
                await run_service.finish_step(step["id"], status="failed", result_summary=str(e)[:500])
            except Exception:  # noqa: BLE001
                pass
        steps.append(step)

    return {
        "run_id": run_id,
        "agent": agent_name,
        "steps": steps,
        "findings": findings,
        "errors": errors,
        "incident_id": incident_id,
    }
