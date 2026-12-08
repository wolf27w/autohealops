# -*- coding: utf-8 -*-
"""P3：共享 IncidentContext（只读）+ 证据总线视图（2026-12-08）。

- 以 `run:{run_id}` 作为 evidence 的 incident_id（统一口径）
- Context 一次性给 Agent 提供：Run 目标快照、告警摘要、预算余量、证据聚合
- 只读：调用方不得修改 Context；所有证据只能通过 Evidence Bus 追加
"""
from app.services import evidence_service, run_service
from app.services.agent_protocol import snapshot as budget_snapshot


def incident_id_for_run(run_id: int) -> str:
    return f"run:{run_id}"


async def get_context(run_id: int, finding_limit: int = 50) -> dict | None:
    """返回只读 IncidentContext；Run 不存在返回 None。"""
    run = await run_service.get_run(run_id, include_steps=False)
    if run is None:
        return None

    incident_id = incident_id_for_run(run_id)
    evidence = await evidence_service.list_findings(
        incident_id=incident_id, page=1, page_size=max(1, min(finding_limit, 200)))
    aggregate = await evidence_service.aggregate(incident_id)

    return {
        "readonly": True,
        "run": {
            "id": run["id"],
            "title": run["title"],
            "source": run["source"],
            "resource_type": run["resource_type"],
            "object_name": run.get("object_name"),
            "status": run["status"],
            "progress": run.get("progress", 0),
            "alert_id": run.get("alert_id"),
            "ticket_id": run.get("ticket_id"),
            "project_id": run.get("project_id"),
        },
        "incident": run.get("target") or {},
        "budget": await budget_snapshot(run_id),
        "evidence": {
            "incident_id": incident_id,
            "total": evidence["total"],
            "items": evidence["items"],
            "by_agent": aggregate.get("agents", []),
        },
    }
