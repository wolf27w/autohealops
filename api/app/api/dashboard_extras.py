# -*- coding: utf-8 -*-
"""仪表盘扩展指标（F2，2026-12-13）

独立于 /stats/dashboard 主聚合：首屏快接口先出，本接口异步补
「诊断质量 / AI 成本 / 待认领工单」三块，避免拖慢现有仪表盘缓存链路。
"""
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, case, func, or_, select

from app.core.database import async_session
from app.middleware.permission import require_any_user
from app.models import AIDiagnosisResult, AIUsageLog, Alert, Ticket
from app.services.scope_service import scope_alert_conds, scope_cluster_conds, scope_db_conds, visible_scope

router = APIRouter(prefix="/api/v1/stats")

_RANGE_DAYS = {"24h": 1, "7d": 7, "30d": 30}


@router.get("/dashboard-extras")
async def dashboard_extras(
    range_: str = Query("24h", alias="range"),
    user=Depends(require_any_user),
):
    """诊断质量 + AI 成本 + 待认领工单（可见范围收敛）。"""
    days = _RANGE_DAYS.get((range_ or "").strip(), 1)
    since = datetime.now() - timedelta(days=days)
    today_start = datetime.combine(datetime.now().date(), datetime.min.time())
    scope = await visible_scope(user)
    is_admin = bool(getattr(user, "role", "") == "admin")

    async with async_session() as session:
        # 1) 诊断质量（按告警集群收敛）
        alert_conds = scope_alert_conds(scope, Alert)
        diag_base = select(
            func.count(AIDiagnosisResult.id),
            func.sum(case((AIDiagnosisResult.is_useful == 1, 1), else_=0)),
            func.sum(case((AIDiagnosisResult.is_useful == -1, 1), else_=0)),
            func.sum(case((AIDiagnosisResult.confidence < 0.5, 1), else_=0)),
        ).select_from(AIDiagnosisResult).join(Alert, Alert.id == AIDiagnosisResult.alert_id).where(
            AIDiagnosisResult.created_at >= since, *alert_conds,
        )
        total, useful, useless, low_conf = (await session.execute(diag_base)).one()
        total = int(total or 0)
        useful = int(useful or 0)
        useless = int(useless or 0)
        judged = useful + useless

        # 2) AI 成本（非 admin 只看自己）
        cost_where = [AIUsageLog.created_at >= since]
        today_where = [AIUsageLog.created_at >= today_start]
        if not is_admin:
            cost_where.append(AIUsageLog.user_id == user.id)
            today_where.append(AIUsageLog.user_id == user.id)
        window_calls, window_tokens, window_cost = (await session.execute(
            select(
                func.count(),
                func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                func.coalesce(func.sum(AIUsageLog.cost), 0.0),
            ).where(*cost_where)
        )).one()
        today_calls, today_tokens, today_cost = (await session.execute(
            select(
                func.count(),
                func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                func.coalesce(func.sum(AIUsageLog.cost), 0.0),
            ).where(*today_where)
        )).one()

        # 3) 待认领工单（系统自动转人工、未指派）
        ticket_conds = [
            Ticket.assignee_id.is_(None),
            Ticket.assignee_scope == "project",
            Ticket.status.in_(["open", "processing"]),
        ]
        if not is_admin:
            sc = scope_cluster_conds(scope, Ticket.cluster_id)
            dc = scope_db_conds(scope, Ticket.db_connection_id)
            # 集群类工单按集群收敛；数据库类工单按库收敛；两者都为空则不可见
            ticket_conds.append(or_(
                and_(Ticket.cluster_id.isnot(None), *sc) if sc else Ticket.cluster_id.isnot(None),
                and_(Ticket.db_connection_id.isnot(None), *dc) if dc else Ticket.db_connection_id.isnot(None),
            ))
        claimable = int((await session.execute(
            select(func.count()).select_from(Ticket).where(*ticket_conds)
        )).scalar() or 0)

    return {
        "code": 200,
        "message": "success",
        "data": {
            "range": range_,
            "diagnosis": {
                "total": total,
                "judged": judged,
                "useful": useful,
                "useless": useless,
                "useful_rate": round(useful / judged * 100, 1) if judged else None,
                "low_confidence": int(low_conf or 0),
            },
            "ai_cost": {
                "today_calls": int(today_calls or 0),
                "today_tokens": int(today_tokens or 0),
                "today_cost": round(float(today_cost or 0), 4),
                "window_calls": int(window_calls or 0),
                "window_tokens": int(window_tokens or 0),
                "window_cost": round(float(window_cost or 0), 4),
            },
            "tickets": {"claimable": claimable},
        },
    }
