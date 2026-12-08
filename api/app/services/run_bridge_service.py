# -*- coding: utf-8 -*-
"""告警 → 故障处理 Run 桥接（R2，2026-12-08）。

职责：
- 告警进入自动处理时，幂等地创建一条 DiagnosisRun（source=alert）
- 带入 IncidentContext（集群/命名空间/工作负载/故障类型/严重度/消息摘要）
- 去重：同一活跃故障（alerts.dedup_key）只保留一条未结束 Run；冷却期内不重复创建
- 收口：关联告警已 resolved/self_healed 的 Run 由后台扫描自动置 resolved

说明：
- 本模块只做「建单 + 收口」，诊断步骤（AgentStep）由后续 Agent 执行时写入；
- 资源阈值类、Pod 重启诊断类告警已有独立闭环，不再建 Run（避免重复诊断）。
"""
import hashlib
import json
from datetime import datetime

from sqlalchemy import select

from app.core.config import settings
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import redis_pool
from app.models import Alert, DiagnosisRun

logger = get_logger("api-server.run_bridge")

# 告警资源类型 → Run 资源类型
_RESOURCE_TYPE_MAP = {
    "pod": "k8s",
    "k8s": "k8s",
    "deployment": "k8s",
    "workload": "k8s",
    "node": "node",
    "host": "node",
    "vm": "node",
    "db": "db",
    "docker": "docker",
    "jar": "jar",
}

# Run 可创建/可收口的告警状态（活跃态）
_ACTIVE_ALERT_STATUSES = ("pending", "awaiting_approval", "ticketed")
# Run 未结束状态
_OPEN_RUN_STATUSES = ("pending", "running")
_DEDUP_COOLDOWN_KEY = "run:dedup:{}"


def map_resource_type(alert) -> str:
    """告警资源类型 → Run 资源类型（未知按 k8s 处理）。纯函数。"""
    raw = (getattr(alert, "resource_type", "") or "").lower()
    return _RESOURCE_TYPE_MAP.get(raw, "k8s")


def build_incident_context(alert) -> dict:
    """构造 IncidentContext（只读快照，供 Agent 共享）。纯函数，值均为 JSON 安全类型。"""
    def _ts(value):
        return str(value) if value else None

    return {
        "alert_id": getattr(alert, "id", None),
        "cluster_id": getattr(alert, "cluster_id", None),
        "env": getattr(alert, "env", "") or "",
        "namespace": getattr(alert, "namespace", "") or "",
        "resource_type": getattr(alert, "resource_type", "") or "",
        "fault_type": getattr(alert, "fault_type", "") or "",
        "severity": getattr(alert, "severity", "") or "",
        "deployment": getattr(alert, "deployment_name", "") or "",
        "resource_name": getattr(alert, "resource_name", "") or "",
        "message": (getattr(alert, "message", "") or "")[:800],
        "occurred_at": _ts(getattr(alert, "occurred_at", None)),
        "detected_at": _ts(getattr(alert, "detected_at", None)),
    }


def compute_dedup_key(alert) -> str:
    """去重键：优先复用告警生成列 dedup_key；缺失时按故障四元组计算。纯函数。"""
    existing = (getattr(alert, "dedup_key", None) or "").strip()
    if existing:
        return existing[:255]
    raw = "|".join([
        str(getattr(alert, "cluster_id", "") or ""),
        str(getattr(alert, "namespace", "") or ""),
        str(getattr(alert, "deployment_name", "") or getattr(alert, "resource_name", "") or ""),
        str(getattr(alert, "fault_type", "") or ""),
    ])
    return "alert:" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:40]


def build_run_title(alert) -> str:
    """Run 标题：故障类型 + 对象。纯函数。"""
    fault = (getattr(alert, "fault_type", "") or "故障").strip()
    ns = (getattr(alert, "namespace", "") or "").strip()
    obj = (getattr(alert, "deployment_name", "") or getattr(alert, "resource_name", "") or "").strip()
    if ns and obj:
        return f"{fault} · {ns}/{obj}"[:255]
    if obj:
        return f"{fault} · {obj}"[:255]
    return fault[:255]


def should_create_run(existing_open_id, cooldown_hit: bool) -> bool:
    """是否创建新 Run：已有未结束 Run 或命中冷却 → 不创建。纯函数，便于离线单测。"""
    return existing_open_id is None and not cooldown_hit


def _skip_fault_types() -> set:
    """已有独立诊断闭环、不建 Run 的故障类型（延迟导入，避免循环依赖）。"""
    from app.services.pod_restart_service import POD_RESTART_FAULT_TYPES
    from app.services.resource_alert_service import RESOURCE_ALERT_FAULT_TYPES

    return set(POD_RESTART_FAULT_TYPES) | set(RESOURCE_ALERT_FAULT_TYPES)


async def ensure_run_for_alert(alert: Alert) -> dict | None:
    """幂等创建告警 Run。

    返回：新建/已存在的 Run dict；跳过时返回 None。
    任何异常都由调用方兜底（不得影响告警主流程）。
    """
    if alert is None or getattr(alert, "id", None) is None:
        return None
    if (alert.status or "") not in _ACTIVE_ALERT_STATUSES:
        return None
    if alert.fault_type in _skip_fault_types():
        return None

    dedup_key = compute_dedup_key(alert)
    cooldown_s = max(0, int(float(getattr(settings, "RUN_ALERT_DEDUP_MINUTES", 30) or 30) * 60))

    async with async_session() as session:
        existing = (await session.execute(
            select(DiagnosisRun)
            .where(
                DiagnosisRun.dedup_key == dedup_key,
                DiagnosisRun.status.in_(_OPEN_RUN_STATUSES),
            )
            .order_by(DiagnosisRun.id.desc())
            .limit(1)
        )).scalar_one_or_none()

    cooldown_hit = False
    if existing is None and cooldown_s > 0:
        try:
            cooldown_hit = bool(await redis_pool.get(_DEDUP_COOLDOWN_KEY.format(dedup_key)))
        except Exception as e:  # noqa: BLE001
            logger.warning("Run 去重冷却读取失败（按未命中处理）: %s", e)

    if not should_create_run(existing.id if existing else None, cooldown_hit):
        return None

    ctx = build_incident_context(alert)
    async with async_session() as session:
        run = DiagnosisRun(
            title=build_run_title(alert),
            source="alert",
            resource_type=map_resource_type(alert),
            object_name=(alert.deployment_name or alert.resource_name or "")[:255],
            target_json=json.dumps(ctx, ensure_ascii=False),
            status="pending",
            dedup_key=dedup_key,
            alert_id=alert.id,
            project_id=None,
            created_by=0,
        )
        session.add(run)
        await session.commit()
        await session.refresh(run)
        run_id = run.id
        data = {
            "id": run.id,
            "title": run.title,
            "status": run.status,
            "resource_type": run.resource_type,
            "alert_id": run.alert_id,
            "dedup_key": run.dedup_key,
        }

    if cooldown_s > 0:
        try:
            await redis_pool.set(_DEDUP_COOLDOWN_KEY.format(dedup_key), str(run_id), ex=cooldown_s)
        except Exception as e:  # noqa: BLE001
            logger.warning("Run 去重冷却写入失败: %s", e)

    logger.info("告警 %s 创建故障处理 Run %s（%s, dedup=%s）", alert.id, run_id, data["title"], dedup_key)
    return data


async def sweep_closed_runs(limit: int = 200) -> int:
    """收口扫描：关联告警已恢复/关闭的 Run 自动置 resolved。

    - 告警 resolved / self_healed → Run resolved（结论标注联动收口）
    - 告警记录不存在 → Run failed（来源已删除）
    返回本次收口数量。
    """
    async with async_session() as session:
        runs = list((await session.execute(
            select(DiagnosisRun)
            .where(
                DiagnosisRun.status.in_(_OPEN_RUN_STATUSES),
                DiagnosisRun.alert_id.is_not(None),
            )
            .order_by(DiagnosisRun.id.asc())
            .limit(limit)
        )).scalars())

        if not runs:
            return 0

        alerts = {
            a.id: a
            for a in (await session.execute(
                select(Alert).where(Alert.id.in_({r.alert_id for r in runs}))
            )).scalars()
        }

        closed = 0
        now = datetime.now()
        for r in runs:
            alert = alerts.get(r.alert_id)
            if alert is None:
                r.status = "failed"
                r.conclusion = "关联告警记录已删除，Run 自动终止"
            elif (alert.status or "") in ("resolved", "self_healed"):
                r.status = "resolved"
                r.progress = 100
                r.conclusion = r.conclusion or "关联告警已恢复，Run 自动收口"
                r.resolved_at = r.resolved_at or now
            else:
                continue
            closed += 1
        if closed:
            await session.commit()
    if closed:
        logger.info("Run 收口扫描：本轮关闭 %d 条", closed)
    return closed
