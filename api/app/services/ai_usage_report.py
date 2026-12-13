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
from app.models import AIUsageLog, Project, User, UserProjectPermission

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


def _agg(row) -> dict:
    return {"calls": int(row[0]), "tokens": int(row[1]), "cost": round(float(row[2]), 4)}


async def _project_role(session, user, project_id: int) -> str | None:
    """用户在项目里的角色（read/operate/manager），非成员返回 None。"""
    row = (await session.execute(
        select(UserProjectPermission.permission).where(
            UserProjectPermission.user_id == user.id,
            UserProjectPermission.project_id == int(project_id),
        ).limit(1)
    )).first()
    return row[0] if row else None


async def summary(user, days: int = 7, project_id: int | None = None) -> dict:
    days = max(1, min(int(days or 7), 90))
    since = datetime.now() - timedelta(days=days)
    today_start = datetime.combine(datetime.now().date(), datetime.min.time())
    is_admin = getattr(user, "role", None) == "admin"
    pid = int(project_id) if project_id else None

    async with async_session() as session:
        # 项目级权限：admin 全权；非成员降级回个人 scope，避免越权读项目汇总
        role = None
        if pid:
            role = "admin" if is_admin else await _project_role(session, user, pid)
            if role is None:
                pid = None

        base_filters = [AIUsageLog.created_at >= since]
        if pid:
            base_filters.append(AIUsageLog.project_id == pid)
        elif not is_admin:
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
        if is_admin and not pid:
            rows = (await session.execute(
                select(AIUsageLog.project_id, func.count(),
                       func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0))
                .where(*base_filters)
                .group_by(AIUsageLog.project_id).order_by(func.count().desc()).limit(10)
            )).all()
            by_project = [{"project_id": pid_, "calls": int(c), "tokens": int(t)} for pid_, c, t in rows]

        # 项目级汇总：仅 manager/operate（及 admin）可见，read 成员不返回
        project_scope = None
        if pid and role in ("admin", "manager", "operate"):
            proj_filters = [AIUsageLog.project_id == pid, AIUsageLog.created_at >= since]
            p_total = (await session.execute(
                select(
                    func.count(),
                    func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                    func.coalesce(func.sum(AIUsageLog.cost), 0),
                ).where(*proj_filters)
            )).one()
            p_today = (await session.execute(
                select(
                    func.count(),
                    func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                    func.coalesce(func.sum(AIUsageLog.cost), 0),
                ).where(*proj_filters, AIUsageLog.created_at >= today_start)
            )).one()
            # 一次 join users 聚合出成员明细，避免按成员 N+1
            member_rows = (await session.execute(
                select(
                    AIUsageLog.user_id,
                    User.username,
                    func.count(),
                    func.coalesce(func.sum(AIUsageLog.tokens_in + AIUsageLog.tokens_out), 0),
                    func.coalesce(func.sum(AIUsageLog.cost), 0),
                )
                .outerjoin(User, User.id == AIUsageLog.user_id)
                .where(*proj_filters)
                .group_by(AIUsageLog.user_id, User.username)
                .order_by(func.count().desc())
                .limit(20)
            )).all()
            proj_name = (await session.execute(
                select(Project.name).where(Project.id == pid)
            )).scalar() or ""
            project_scope = {
                "project_id": pid,
                "name": proj_name,
                "total": _agg(p_total),
                "today": _agg(p_today),
                "by_member": [
                    {
                        "user_id": uid, "username": uname or "未知用户",
                        "calls": int(c), "tokens": int(t), "cost": round(float(cost or 0), 4),
                    } for uid, uname, c, t, cost in member_rows
                ],
            }

    return {
        "days": days,
        "scope": "project" if pid else ("all" if is_admin else "mine"),
        "total": {"calls": int(total[0]), "tokens": int(total[1]), "cost": round(float(total[2]), 4)},
        "today": {"calls": int(today[0]), "tokens": int(today[1]), "cost": round(float(today[2]), 4)},
        "by_model": [{"model": m or "unknown", "calls": int(c), "tokens": int(t)} for m, c, t in by_model],
        "by_day": [{"date": str(d), "calls": int(c), "tokens": int(t)} for d, c, t in by_day],
        "by_project": by_project,
        "project_scope": project_scope,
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
