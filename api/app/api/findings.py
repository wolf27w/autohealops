# -*- coding: utf-8 -*-
"""D2 Evidence Bus API：Finding 写入/查询/聚合。"""
from fastapi import APIRouter, Depends

from app.middleware.permission import require_any_user, require_operator
from app.services import evidence_service

router = APIRouter(prefix="/api/v1/findings")


@router.post("")
async def create_finding(payload: dict, user=Depends(require_operator)):
    """内部 Agent 写入证据（敏感字段自动打码）。"""
    try:
        finding_id = await evidence_service.create_finding(
            incident_id=payload.get("incident_id") or "",
            trace_id=payload.get("trace_id") or "",
            agent=payload.get("agent") or "",
            source=payload.get("source") or "unknown",
            target=payload.get("target"),
            query_text=payload.get("query"),
            result_summary=payload.get("result_summary"),
            result_ref=payload.get("result_ref"),
            confidence=payload.get("confidence", 0),
            hypothesis=payload.get("hypothesis"),
            next_queries=payload.get("next_queries"),
            risk=payload.get("risk", "low"),
        )
    except ValueError as e:
        return {"code": 422, "message": str(e), "data": None}
    return {"code": 200, "message": "success", "data": {"id": finding_id}}


@router.get("")
async def list_findings(incident_id: str = "", trace_id: str = "", agent: str = "",
                        page: int = 1, page_size: int = 50, user=Depends(require_any_user)):
    data = await evidence_service.list_findings(incident_id, trace_id, agent, page, page_size)
    return {"code": 200, "message": "success", "data": data}


@router.get("/incidents/{incident_id}/summary")
async def incident_summary(incident_id: str, user=Depends(require_any_user)):
    return {"code": 200, "message": "success",
            "data": await evidence_service.aggregate(incident_id)}


@router.get("/{finding_id}")
async def get_finding(finding_id: int, user=Depends(require_any_user)):
    data = await evidence_service.get_finding(finding_id)
    if not data:
        return {"code": 404, "message": "证据不存在", "data": None}
    return {"code": 200, "message": "success", "data": data}
