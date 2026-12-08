# -*- coding: utf-8 -*-
"""故障处理 Run 服务（2026-12-07）。

职责：
- 创建 Run（告警自动 / 手动描述），校验来源与资源类型
- 查询 Run 列表 / 详情（含 agent_steps）
- 追加 / 结束 Agent 步骤（trace）
- 收敛（resolved）与失败（failed）

结论写 diagnosis_runs；证据细节由 Agent 写入 findings（复用 D2 证据总线）。
"""
import json
from datetime import datetime

from sqlalchemy import desc, func, select

from app.core.database import async_session
from app.models import AgentStep, DiagnosisRun
from app.models.diagnosis_run import RUN_STATUSES, RUN_TYPES, STEP_STATUSES


def _loads(raw):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None


def run_to_dict(r: DiagnosisRun, include_steps: bool = False) -> dict:
    data = {
        "id": r.id,
        "title": r.title,
        "source": r.source,
        "resource_type": r.resource_type,
        "object_name": r.object_name or "",
        "target": _loads(r.target_json),
        "status": r.status,
        "progress": r.progress or 0,
        "confidence": float(r.confidence or 0),
        "conclusion": r.conclusion,
        "result": _loads(r.result_json),
        "cause": _loads(r.cause_json),
        "action": _loads(r.action_json),
        "alert_id": r.alert_id,
        "dedup_key": getattr(r, "dedup_key", None),
        "ticket_id": r.ticket_id,
        "project_id": r.project_id,
        "created_by": r.created_by,
        "started_at": str(r.started_at) if r.started_at else None,
        "resolved_at": str(r.resolved_at) if r.resolved_at else None,
        "created_at": str(r.created_at) if r.created_at else None,
        "updated_at": str(r.updated_at) if r.updated_at else None,
    }
    if include_steps:
        data["steps"] = []
    return data


def step_to_dict(s: AgentStep) -> dict:
    return {
        "id": s.id,
        "run_id": s.run_id,
        "seq": s.seq,
        "agent": s.agent,
        "call_no": s.call_no,
        "depth": s.depth,
        "status": s.status,
        "action": s.action,
        "tool": s.tool,
        "result_summary": s.result_summary,
        "started_at": str(s.started_at) if s.started_at else None,
        "finished_at": str(s.finished_at) if s.finished_at else None,
    }


def validate_create(payload: dict) -> str | None:
    """返回错误信息；合法返回 None。纯函数，便于离线单测。"""
    if not payload.get("title", "").strip():
        return "title 不能为空"
    if payload.get("source", "manual") not in ("alert", "manual"):
        return "source 仅支持 alert / manual"
    rt = payload.get("resource_type", "k8s")
    if rt not in RUN_TYPES:
        return f"resource_type 仅支持 {', '.join(RUN_TYPES)}"
    return None


def _dumps(obj) -> str | None:
    if obj is None:
        return None
    return json.dumps(obj, ensure_ascii=False)


async def create_run(payload: dict, created_by: int = 0) -> dict:
    err = validate_create(payload)
    if err:
        raise ValueError(err)
    async with async_session() as session:
        r = DiagnosisRun(
            title=payload["title"].strip(),
            source=payload.get("source", "manual"),
            resource_type=payload.get("resource_type", "k8s"),
            object_name=(payload.get("object_name") or "").strip(),
            target_json=_dumps(payload.get("target")),
            alert_id=payload.get("alert_id"),
            ticket_id=payload.get("ticket_id"),
            project_id=payload.get("project_id"),
            created_by=created_by,
        )
        session.add(r)
        await session.commit()
        await session.refresh(r)
        return run_to_dict(r)


async def get_run(run_id: int, include_steps: bool = True) -> dict | None:
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            return None
        data = run_to_dict(r)
        if include_steps:
            steps = (await session.execute(
                select(AgentStep).where(AgentStep.run_id == run_id).order_by(AgentStep.id)
            )).scalars().all()
            data["steps"] = [step_to_dict(s) for s in steps]
        return data


async def list_runs(status: str | None = None, source: str | None = None,
                    resource_type: str | None = None, project_id: int | None = None,
                    page: int = 1, page_size: int = 20) -> dict:
    page = max(1, page)
    page_size = max(1, min(page_size, 100))
    async with async_session() as session:
        stmt = select(DiagnosisRun)
        if status:
            stmt = stmt.where(DiagnosisRun.status == status)
        if source:
            stmt = stmt.where(DiagnosisRun.source == source)
        if resource_type:
            stmt = stmt.where(DiagnosisRun.resource_type == resource_type)
        if project_id is not None:
            stmt = stmt.where(DiagnosisRun.project_id == project_id)
        total = (await session.execute(
            select(func.count()).select_from(stmt.subquery())
        )).scalar() or 0
        rows = (await session.execute(
            stmt.order_by(desc(DiagnosisRun.id)).offset((page - 1) * page_size).limit(page_size)
        )).scalars().all()
        return {
            "items": [run_to_dict(r) for r in rows],
            "total": int(total),
            "page": page,
            "page_size": page_size,
        }


async def append_step(run_id: int, agent: str, action: str, status: str = "running",
                      call_no: int = 1, depth: int = 0, tool: str | None = None) -> dict:
    if status not in STEP_STATUSES:
        raise ValueError(f"status 仅支持 {', '.join(STEP_STATUSES)}")
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            raise KeyError("run 不存在")
        seq = (await session.execute(
            select(func.coalesce(func.max(AgentStep.seq), 0)).where(AgentStep.run_id == run_id)
        )).scalar() or 0
        s = AgentStep(
            run_id=run_id, seq=int(seq) + 1, agent=agent, action=action,
            status=status, call_no=call_no, depth=depth, tool=tool,
        )
        session.add(s)
        if r.status in ("pending",):
            r.status = "running"
        if r.started_at is None:
            r.started_at = datetime.now()
        await session.commit()
        await session.refresh(s)
        return step_to_dict(s)


async def finish_step(step_id: int, status: str = "done", result_summary: str | None = None) -> dict | None:
    if status not in STEP_STATUSES:
        raise ValueError(f"status 仅支持 {', '.join(STEP_STATUSES)}")
    async with async_session() as session:
        s = await session.get(AgentStep, step_id)
        if s is None:
            return None
        s.status = status
        if result_summary is not None:
            s.result_summary = result_summary
        s.finished_at = datetime.now()
        await session.commit()
        return step_to_dict(s)


async def resolve_run(run_id: int, confidence: float, conclusion: str,
                      result: dict | None = None, cause: dict | None = None,
                      action: dict | None = None) -> dict | None:
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            return None
        r.status = "resolved"
        r.progress = 100
        r.confidence = confidence
        r.conclusion = conclusion
        r.result_json = _dumps(result)
        r.cause_json = _dumps(cause)
        r.action_json = _dumps(action)
        r.resolved_at = datetime.now()
        await session.commit()
        await session.refresh(r)
        return run_to_dict(r)


async def fail_run(run_id: int, reason: str) -> dict | None:
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            return None
        r.status = "failed"
        r.conclusion = reason
        await session.commit()
        await session.refresh(r)
        return run_to_dict(r)
