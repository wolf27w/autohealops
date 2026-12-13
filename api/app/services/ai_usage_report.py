# -*- coding: utf-8 -*-
"""AI 用量与诊断配额报表（2026-12-12）

数据源：ai_usage_logs（每次诊断写一条）+ Redis 配额计数。
口径：
- admin 看全量；非 admin 只看自己的流水，项目额度按自己所在项目汇总。
- 「今日额度」= Redis 计数（用户/项目），与 diagnosis_quota 的检查逻辑同源。
"""
from datetime import datetime, timedelta

from sqlalchemy import func, select

from app.core.config import settings
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import redis_pool
from app.models import AIUsageLog, UserProjectPermission

logger = get_logger(__name__)


def _today() -> str:
    return datetime.now().strftime("%Y%m%d")


async def _quota(user) -> dict:
    """今日诊断额度（读 Redis，与配额检查同键）。"""
    from app.services import system_setting_service as _sys_settings

    day = _today()
    user_limit = await _sys_settings.get_int(
        "diag_quota_user_daily", int(getattr(settings, "DIAG_QUOTA_USER_DAILY", 10) or 0))
    proj_limit = await _sys_settings.get_int(
        "diag_quota_project_daily", int(getattr(settings, "DIAG_QUOTA_PROJECT_DAILY", 20) or 0))
    used_user = 0
    used_projects: dict[int, int] = {}
    try:
        raw = await redis_pool.get(f"quota:diag:user:{user.id}:{day}")
        used_user = int(raw or 0)
        async with async_session() as session:
            pids = list((await session.execute(
                select(UserProjectPermission.project_id).where(UserProjectPermission.user_id == user.id)
            )).scalars())
        for pid in pids:
            v = await redis_pool.get(f"quota:diag:proj:{pid}:{day}")
            if v:
                used_projects[int(pid)] = int(v)
    except Exception as e:  # noqa: BLE001
        logger.warning("读取诊断额度失败: %s", e)
    return {
        "user_daily_limit": user_limit,
        "user_used_today": used_user,
        "user_remaining": max(0, user_limit - used_user) if user_limit else None,
        "project_daily_limit": proj_limit,
        "project_used_today": used_projects,
    }


async def summary(user, days: int = 7) -> dict:
    days = max(1, min(int(days or 7), 90))
    since = datetime.now() - timedelta(days=days)
    today_start = datetime.combine(datetime.now().date(), datetime.min.time())
    is_admin = getattr(user, "role", None) == "admin"

    async with async_session() as session:
        base_filters = [AIUsageLog.created_at >= since]
        if not is_admin:
            base_filters.append(AIUsageLog.user_id == user.id)

        total = (await session.execute(
            select(
                func.count(),
                func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                func.coalesce(func.sum(AIUsageLog.cost), 0),
            ).where(*base_filters)
        )).one()
        today = (await session.execute(
            select(
                func.count(),
                func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                func.coalesce(func.sum(AIUsageLog.cost), 0),
            ).where(*base_filters, AIUsageLog.created_at >= today_start)
        )).one()

        by_model = (await session.execute(
            select(AIUsageLog.model, func.count(),
                   func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0))
            .where(*base_filters)
            .group_by(AIUsageLog.model).order_by(func.count().desc()).limit(10)
        )).all()

        by_day = (await session.execute(
            select(func.date(AIUsageLog.created_at), func.count(),
                   func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0))
            .where(*base_filters)
            .group_by(func.date(AIUsageLog.created_at))
            .order_by(func.date(AIUsageLog.created_at).desc()).limit(30)
        )).all()

        by_project = []
        if is_admin:
            rows = (await session.execute(
                select(AIUsageLog.project_id, func.count(),
                       func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0))
                .where(*base_filters)
                .group_by(AIUsageLog.project_id).order_by(func.count().desc()).limit(10)
            )).all()
            by_project = [{"project_id": pid, "calls": int(c), "tokens": int(t)} for pid, c, t in rows]

    return {
        "days": days,
        "scope": "all" if is_admin else "mine",
        "total": {"calls": int(total[0]), "tokens": int(total[1]), "cost": round(float(total[2]), 4)},
        "today": {"calls": int(today[0]), "tokens": int(today[1]), "cost": round(float(today[2]), 4)},
        "by_model": [{"model": m or "unknown", "calls": int(c), "tokens": int(t)} for m, c, t in by_model],
        "by_day": [{"date": str(d), "calls": int(c), "tokens": int(t)} for d, c, t in by_day],
        "by_project": by_project,
        "quota": await _quota(user),
    }


async def list_logs(user, page: int = 1, page_size: int = 20, kind: str = "") -> dict:
    page = max(1, int(page or 1))
    page_size = min(max(1, int(page_size or 20)), 200)
    is_admin = getattr(user, "role", None) == "admin"
    conds = []
    if not is_admin:
        conds.append(AIUsageLog.user_id == user.id)
    if kind:
        conds.append(AIUsageLog.kind == kind)

    async with async_session() as session:
        total = int((await session.execute(
            select(func.count()).select_from(AIUsageLog).where(*conds)
        )).scalar() or 0)
        rows = list((await session.execute(
            select(AIUsageLog).where(*conds)
            .order_by(AIUsageLog.id.desc())
            .offset((page - 1) * page_size).limit(page_size)
        )).scalars())

    return {"items": [
        {
            "id": r.id, "user_id": r.user_id, "project_id": r.project_id,
            "alert_id": r.alert_id, "task_id": r.task_id, "kind": r.kind,
            "scene": r.scene, "model": r.model,
            "tokens_in": r.tokens_in, "tokens_out": r.tokens_out, "cost": round(float(r.cost or 0), 4),
            "created_at": str(r.created_at) if r.created_at else "",
        } for r in rows
    ], "total": total, "page": page, "page_size": page_size}
