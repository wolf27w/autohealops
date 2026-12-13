# -*- coding: utf-8 -*-
"""诊断用量配额与成本流水（2026-12-12）

三层配额（老板 2026-12-12 定）：
- 单用户/天：默认 10 次（admin 不受限）
- 单项目/天：默认 20 次（含项目内所有成员）
- 单告警：24h 最多 3 次，两次间隔 ≥ 10 分钟

设计要点：
- 人工诊断与自动诊断分开：本模块只约束「人工触发」（kind=manual），告警自动诊断不占人工额度。
- Redis 不可用时**放行**（可用性优先），只记 warning，不阻断业务。
- 每次调用都写 ai_usage_logs，用于成本归集与"谁烧的"追溯。
"""
from datetime import datetime

from sqlalchemy import select

from app.core.config import settings
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import redis_pool
from app.models import AIUsageLog, ProjectClusterNS, ProjectDBConnection, UserProjectPermission

logger = get_logger(__name__)


def _today() -> str:
    return datetime.now().strftime("%Y%m%d")


async def project_of_cluster(cluster_id: int | None) -> int | None:
    """按集群反查所属项目（成本归集用；无项目返回 None）。"""
    if not cluster_id:
        return None
    try:
        async with async_session() as session:
            rows = (await session.execute(
                select(ProjectClusterNS.project_id).where(ProjectClusterNS.cluster_id == int(cluster_id)).limit(1)
            )).scalars().all()
        return int(rows[0]) if rows else None
    except Exception as e:  # noqa: BLE001
        logger.warning("按集群解析项目失败 cluster=%s: %s", cluster_id, e)
        return None


async def resolve_project_id(user, cluster_id: int | None = None,
                             db_connection_id: int | None = None) -> int | None:
    """把集群/数据库映射到「用户所在的某个项目」，用于项目级配额与成本归集。

    找不到（未加入任何项目）返回 None —— 此时只按用户维度计数。
    """
    if user is None:
        return None
    try:
        async with async_session() as session:
            pids = set((await session.execute(
                select(UserProjectPermission.project_id)
                .where(UserProjectPermission.user_id == user.id)
            )).scalars().all())
            if not pids:
                return None
            if cluster_id is not None:
                rows = (await session.execute(
                    select(ProjectClusterNS.project_id).where(
                        ProjectClusterNS.cluster_id == int(cluster_id),
                        ProjectClusterNS.project_id.in_(pids),
                    ).limit(1)
                )).scalars().all()
                if rows:
                    return int(rows[0])
            if db_connection_id is not None:
                rows = (await session.execute(
                    select(ProjectDBConnection.project_id).where(
                        ProjectDBConnection.db_connection_id == int(db_connection_id),
                        ProjectDBConnection.project_id.in_(pids),
                    ).limit(1)
                )).scalars().all()
                if rows:
                    return int(rows[0])
    except Exception as e:  # noqa: BLE001
        logger.warning("解析项目归属失败 user=%s cluster=%s db=%s: %s",
                       getattr(user, "id", None), cluster_id, db_connection_id, e)
    return None


async def check_and_consume(user, *, project_id: int | None = None,
                            alert_id: int | None = None, kind: str = "manual") -> tuple[bool, str]:
    """检查并占用一次诊断配额。返回 (allowed, reason)。

    admin 跳过个人额度，但仍计入项目额度；自动诊断不调用本函数。
    """
    if kind != "manual":
        return True, ""
    try:
        from app.services import system_setting_service as _sys_settings

        interval_key = None
        # 1) 同一告警的最小间隔（防连点）
        interval = await _sys_settings.get_int(
            "diag_quota_alert_interval_seconds",
            int(getattr(settings, "DIAG_QUOTA_ALERT_INTERVAL_SECONDS", 600) or 0),
        )
        if alert_id and interval > 0:
            interval_key = f"quota:diag:alertint:{int(alert_id)}"
            ok = await redis_pool.set(interval_key, "1", nx=True, ex=interval)
            if not ok:
                return False, f"该告警刚诊断过，请 {max(1, interval // 60)} 分钟后再试"

        checks: list[tuple[str, int, str]] = []
        is_admin = getattr(user, "role", None) == "admin"
        user_limit = await _sys_settings.get_int(
            "diag_quota_user_daily", int(getattr(settings, "DIAG_QUOTA_USER_DAILY", 10) or 0))
        proj_limit = await _sys_settings.get_int(
            "diag_quota_project_daily", int(getattr(settings, "DIAG_QUOTA_PROJECT_DAILY", 20) or 0))
        alert_limit = await _sys_settings.get_int(
            "diag_quota_alert_daily", int(getattr(settings, "DIAG_QUOTA_ALERT_DAILY", 3) or 0))

        if not is_admin and user_limit > 0:
            checks.append((f"quota:diag:user:{user.id}:{_today()}", user_limit, "个人"))
        if project_id is not None and proj_limit > 0:
            checks.append((f"quota:diag:proj:{int(project_id)}:{_today()}", proj_limit, "项目"))
        if alert_id and alert_limit > 0:
            checks.append((f"quota:diag:alert:{int(alert_id)}:{_today()}", alert_limit, "该告警"))

        consumed: list[str] = []
        for key, limit, label in checks:
            n = await redis_pool.incr(key)
            if n == 1:
                await redis_pool.expire(key, 86400 * 2)
            if n > limit:
                await redis_pool.decr(key)
                for k in consumed:  # 回滚已占用的其他维度
                    await redis_pool.decr(k)
                if interval_key:  # 额度不足不应占用“间隔锁”，否则白等 10 分钟
                    await redis_pool.delete(interval_key)
                return False, f"{label}今日诊断额度已用完（上限 {limit} 次），明日 00:00 重置"
            consumed.append(key)
        return True, ""
    except Exception as e:  # noqa: BLE001  Redis 故障不阻断诊断
        logger.warning("诊断配额检查失败，本次放行: %s", e)
        return True, ""


def _extract_tokens(diagnosis) -> tuple[int, int, str]:
    """从 AI 返回里尽力提取 token / 模型名（不同链路字段不一致）。"""
    if not isinstance(diagnosis, dict):
        return 0, 0, ""
    model = str(diagnosis.get("model_used") or diagnosis.get("model") or "")
    usage = diagnosis.get("token_usage") or diagnosis.get("usage") or {}
    tin = tout = 0
    if isinstance(usage, dict):
        tin = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
        tout = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    if not tin and diagnosis.get("tokens_in"):
        tin = int(diagnosis.get("tokens_in") or 0)
    if not tout and diagnosis.get("tokens_out"):
        tout = int(diagnosis.get("tokens_out") or 0)
    return tin, tout, model


async def record_usage(*, user_id: int | None = None, project_id: int | None = None,
                       alert_id: int | None = None, task_id: int | None = None,
                       kind: str = "manual", scene: str = "", model: str = "",
                       tokens_in: int = 0, tokens_out: int = 0, cost: float = 0.0,
                       diagnosis=None) -> None:
    """写一条用量流水；失败只告警，不影响主链路。"""
    try:
        if diagnosis is not None:
            tin, tout, m = _extract_tokens(diagnosis)
            tokens_in = tokens_in or tin
            tokens_out = tokens_out or tout
            model = model or m
        async with async_session() as session:
            session.add(AIUsageLog(
                user_id=user_id, project_id=project_id, alert_id=alert_id, task_id=task_id,
                kind=kind, scene=scene[:40], model=model[:80],
                tokens_in=int(tokens_in or 0), tokens_out=int(tokens_out or 0),
                cost=float(cost or 0.0),
            ))
            await session.commit()
    except Exception as e:  # noqa: BLE001
        logger.warning("写 AI 用量流水失败: %s", e)
