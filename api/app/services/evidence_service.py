# -*- coding: utf-8 -*-
"""D2 Evidence Bus 服务：Finding 写入/查询/聚合 + 保留期清理。

所有写库文本先过 `mask_sensitive`（密码/token/secret/Bearer），避免凭据进证据库。
"""
import hashlib
import json
import re
from datetime import datetime, timedelta

from sqlalchemy import delete, func, select

from app.core.database import async_session
from app.models import Finding

RISK_LEVELS = ("low", "medium", "high", "critical")
AGENTS = ("app", "db", "host", "log", "code", "security", "orchestrator")

MASK_PATTERNS = (
    re.compile(r"(?i)\b(password|passwd|pwd|token|secret|api[_-]?key)\b(\s*[:=]\s*)([^\s,;\"']+)"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]+"),
)


def mask_sensitive(text: str | None, limit: int = 8000) -> str | None:
    """打码常见凭据字段并截断（纯函数，便于单测）。"""
    if not text:
        return text
    masked = MASK_PATTERNS[0].sub(lambda m: f"{m.group(1)}{m.group(2)}***", text)
    masked = MASK_PATTERNS[1].sub("Bearer ***", masked)
    return masked[:limit]


def _dump(value, limit: int = 4000) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return mask_sensitive(value, limit)
    return mask_sensitive(json.dumps(value, ensure_ascii=False, default=str), limit)


def _confidence(value) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 0.0
    return min(1.0, max(0.0, v))


def compute_dedup_key(incident_id: str, agent: str, source: str, query_text=None,
                      target=None) -> str:
    """证据去重键：同一故障 + 同一 Agent + 同源 + 同一查询/目标 → 视为重复。纯函数。"""
    raw = "|".join([
        (incident_id or "").strip(),
        (agent or "").strip(),
        (source or "").strip(),
        json.dumps(query_text, ensure_ascii=False, sort_keys=True, default=str) if query_text else "",
        json.dumps(target, ensure_ascii=False, sort_keys=True, default=str) if target else "",
    ])
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


async def create_finding(incident_id: str, trace_id: str, agent: str, source: str,
                         target=None, query_text: str | None = None,
                         result_summary: str | None = None, result_ref: str | None = None,
                         confidence: float = 0, hypothesis: str | None = None,
                         next_queries=None, risk: str = "low", dedup: bool = True) -> int:
    if not incident_id or not trace_id:
        raise ValueError("incident_id/trace_id 必填")
    if agent not in AGENTS:
        raise ValueError(f"agent 必须是 {'/'.join(AGENTS)}")
    if risk not in RISK_LEVELS:
        risk = "low"
    dk = compute_dedup_key(incident_id, agent, source, query_text, target)
    async with async_session() as session:
        if dedup:
            existing = (await session.execute(
                select(Finding.id).where(
                    Finding.incident_id == incident_id.strip(),
                    Finding.dedup_key == dk,
                ).order_by(Finding.id.desc()).limit(1)
            )).scalar_one_or_none()
            if existing:
                return int(existing)
        row = Finding(
            incident_id=incident_id.strip(),
            trace_id=trace_id.strip(),
            agent=agent,
            source=(source or "unknown")[:32],
            target_json=_dump(target, 4000),
            query_text=_dump(query_text, 8000),
            result_summary=_dump(result_summary, 8000),
            result_ref=(result_ref or None) and str(result_ref)[:500],
            confidence=_confidence(confidence),
            hypothesis=_dump(hypothesis, 4000),
            next_queries_json=_dump(next_queries, 4000),
            risk=risk,
            dedup_key=dk,
        )
        session.add(row)
        await session.commit()
        await session.refresh(row)
        return row.id


async def list_findings(incident_id: str = "", trace_id: str = "", agent: str = "",
                        page: int = 1, page_size: int = 50) -> dict:
    page = max(1, page)
    page_size = min(max(1, page_size), 500)
    filters = []
    if incident_id:
        filters.append(Finding.incident_id == incident_id)
    if trace_id:
        filters.append(Finding.trace_id == trace_id)
    if agent:
        filters.append(Finding.agent == agent)
    async with async_session() as session:
        total = (await session.execute(
            select(func.count()).select_from(Finding).where(*filters)
        )).scalar_one()
        rows = list((await session.execute(
            select(Finding).where(*filters).order_by(Finding.id.desc())
            .offset((page - 1) * page_size).limit(page_size)
        )).scalars())
    return {"items": [to_dict(r) for r in rows], "total": total,
            "page": page, "page_size": page_size}


async def get_finding(finding_id: int):
    async with async_session() as session:
        row = await session.get(Finding, finding_id)
    return to_dict(row) if row else None


async def aggregate(incident_id: str) -> dict:
    """按 agent 聚合：条数 / 最高置信度 / 风险分布（D4 报告引用）。"""
    async with async_session() as session:
        rows = list((await session.execute(
            select(Finding).where(Finding.incident_id == incident_id).order_by(Finding.id)
        )).scalars())
    by_agent: dict[str, dict] = {}
    for r in rows:
        item = by_agent.setdefault(r.agent, {"agent": r.agent, "count": 0, "max_confidence": 0.0,
                                              "risks": {}})
        item["count"] += 1
        item["max_confidence"] = max(item["max_confidence"], float(r.confidence or 0))
        item["risks"][r.risk] = item["risks"].get(r.risk, 0) + 1
    return {"incident_id": incident_id, "total": len(rows), "agents": list(by_agent.values())}


async def purge_old(days: int = 30) -> int:
    days = max(1, int(days))
    cutoff = datetime.utcnow() - timedelta(days=days)
    async with async_session() as session:
        result = await session.execute(delete(Finding).where(Finding.created_at < cutoff))
        await session.commit()
        return result.rowcount or 0


def to_dict(row: Finding) -> dict:
    return {
        "id": row.id,
        "incident_id": row.incident_id,
        "trace_id": row.trace_id,
        "agent": row.agent,
        "source": row.source,
        "target": _loads(row.target_json),
        "query": row.query_text,
        "result_summary": row.result_summary,
        "result_ref": row.result_ref,
        "confidence": float(row.confidence or 0),
        "hypothesis": row.hypothesis,
        "next_queries": _loads(row.next_queries_json),
        "risk": row.risk,
        "created_at": str(row.created_at) if row.created_at else "",
    }


def _loads(raw):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return raw
