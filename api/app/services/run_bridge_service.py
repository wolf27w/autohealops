# -*- coding: utf-8 -*-
"""告警 → 故障处理 Run 桥接（R2，2026-12-08）。

职责：
- 告警进入自动处理时，幂等地创建一条 DiagnosisRun（source=alert）
- 带入 IncidentContext（集群/命名空间/工作负载/故障类型/严重度/消息摘要）
- 去重：同一活跃故障（alerts.dedup_key）只保留一条未结束 Run；冷却期内不重复创建
- 收口：关联告警已 resolved/self_healed 的 Run 由后台扫描自动置 resolved

说明：
- 本模块只做「建单 + 收口」，诊断步骤（AgentStep）由后续 Agent 执行时写入；
- 2026-12-09 统一口径：资源阈值 / Pod 重启告警也建 Run，诊断过程统一进「诊断分析」，
  避免告警页与诊断页两套结论。
"""
import hashlib
import json
from datetime import datetime, timedelta

from sqlalchemy import select

from app.core.config import settings
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import redis_pool
from app.models import AIDiagnosisResult, AgentStep, Alert, DiagnosisRun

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


OUTCOME_HEALED = "healed"
OUTCOME_RECOVERED = "recovered"
OUTCOME_AWAITING = "awaiting_approval"
OUTCOME_TICKETED = "ticketed"
OUTCOME_MANUAL = "manual_required"
OUTCOME_DIAG_FAILED = "diagnosis_failed"
OUTCOME_IN_PROGRESS = "in_progress"


def _diagnosis_degraded(diag) -> bool:
    """诊断结果是否降级/模型失败（402、空返回、ReAct decide_error）。"""
    if diag is None:
        return False
    try:
        data = json.loads(getattr(diag, "diagnosis_json", "") or "{}")
    except (TypeError, ValueError):
        return False
    if data.get("degraded"):
        return True
    text = str(data.get("root_cause") or "") + str(data.get("handling_advice") or "")
    markers = ("降级", "所有模型调用失败", "402 Payment Required", "decide_error", "模型返回内容为空")
    return any(m in text for m in markers)


def outcome_from_alert(alert, diagnosis=None) -> tuple[str, str]:
    """告警状态 + 诊断结果 → Run 业务结果（纯函数）。"""
    if _diagnosis_degraded(diagnosis):
        return OUTCOME_DIAG_FAILED, "AI 模型不可用/返回降级，未完成诊断"
    status = (getattr(alert, "status", "") or "").strip()
    if status == "self_healed":
        return OUTCOME_HEALED, "平台自动修复并验证成功"
    if status == "resolved":
        return OUTCOME_RECOVERED, "故障自行恢复（平台未执行修复）"
    if status == "awaiting_approval":
        return OUTCOME_AWAITING, "等待人工审批"
    if status == "ticketed":
        return OUTCOME_TICKETED, "已转工单，等待人工处理"
    if getattr(alert, "manual_required", False):
        return OUTCOME_MANUAL, "平台无可用自动方案，需人工处理"
    return OUTCOME_IN_PROGRESS, ""




def _diag_payload(diag) -> dict:
    try:
        data = json.loads(getattr(diag, "diagnosis_json", "") or "{}")
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError):
        return {}


def _apply_diag_to_run(run: DiagnosisRun, diag) -> None:
    """把 alert 的 ai_diagnosis_results 回填到 Run（结论/根因/建议/证据）。"""
    if diag is None:
        return
    data = _diag_payload(diag)
    if not data:
        return
    degraded = bool(data.get("degraded"))
    root = str(data.get("root_cause") or "").strip()
    if degraded:
        run.conclusion = "AI 模型不可用/诊断降级，未完成诊断"
    elif root and (not run.conclusion or run.conclusion.startswith("关联告警已恢复")):
        run.conclusion = root
    if data.get("root_cause_chain") or root:
        run.cause_json = run.cause_json or json.dumps(
            data.get("root_cause_chain") or {"root_cause": root}, ensure_ascii=False)
    if data.get("suggestions_detail") or data.get("suggestions"):
        run.action_json = run.action_json or json.dumps(
            data.get("suggestions_detail") or data.get("suggestions"), ensure_ascii=False)
    run.result_json = run.result_json or json.dumps(data, ensure_ascii=False)
    try:
        if diag.confidence is not None and float(diag.confidence) > float(run.confidence or 0):
            run.confidence = float(diag.confidence)
    except (TypeError, ValueError):
        pass


def _add_diag_step(run_id: int, diag) -> AgentStep | None:
    data = _diag_payload(diag)
    if not data:
        return None
    root = str(data.get("root_cause") or "")
    return AgentStep(
        run_id=run_id, seq=1, agent="alert_diagnosis", status="done",
        action="AI 诊断（告警）", tool="diagnosis",
        result_json=json.dumps(data, ensure_ascii=False),
        result_summary=root[:500],
    )


async def ensure_run_for_alert(alert: Alert) -> dict | None:
    """幂等创建告警 Run。

    返回：新建/已存在的 Run dict；跳过时返回 None。
    任何异常都由调用方兜底（不得影响告警主流程）。
    """
    if alert is None or getattr(alert, "id", None) is None:
        return None
    if (alert.status or "") not in _ACTIVE_ALERT_STATUSES:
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
            outcome="in_progress",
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

        alert_ids = {r.alert_id for r in runs if r.alert_id}
        alerts = {
            a.id: a
            for a in (await session.execute(
                select(Alert).where(Alert.id.in_(alert_ids))
            )).scalars()
        } if alert_ids else {}
        diag_rows = (await session.execute(
            select(AIDiagnosisResult)
            .where(AIDiagnosisResult.alert_id.in_(alert_ids))
            .order_by(AIDiagnosisResult.id.desc())
        )).scalars() if alert_ids else []
        latest_diag: dict[int, AIDiagnosisResult] = {}
        for d in diag_rows:
            latest_diag.setdefault(int(d.alert_id), d)
        run_ids = {r.id for r in runs}
        existing_steps = set((await session.execute(
            select(AgentStep.run_id).where(AgentStep.run_id.in_(run_ids))
        )).scalars()) if run_ids else set()

        closed = 0
        now = datetime.now()
        for r in runs:
            alert = alerts.get(r.alert_id)
            if alert is None:
                r.status = "failed"
                r.outcome = OUTCOME_DIAG_FAILED
                r.outcome_reason = "关联告警记录已删除"
                r.conclusion = "关联告警记录已删除，Run 自动终止"
                closed += 1
                continue

            diag = latest_diag.get(int(alert.id))
            outcome, reason = outcome_from_alert(alert, diag)
            _apply_diag_to_run(r, diag)
            if diag is not None and r.id not in existing_steps:
                st = _add_diag_step(r.id, diag)
                if st is not None:
                    session.add(st)
                    existing_steps.add(r.id)
            r.outcome = outcome
            r.outcome_reason = reason
            if outcome in (OUTCOME_HEALED, OUTCOME_RECOVERED):
                r.status = "resolved"
                r.progress = 100
                if not r.conclusion:
                    r.conclusion = "平台已治愈" if outcome == OUTCOME_HEALED else "故障已恢复"
                r.resolved_at = r.resolved_at or now
            elif outcome == OUTCOME_DIAG_FAILED:
                r.status = "failed"
                if not r.conclusion:
                    r.conclusion = "AI 模型不可用，诊断未完成（不是已治愈）"
            # awaiting_approval / ticketed / manual_required：保持 status，UI 按 outcome 展示
            if outcome != OUTCOME_IN_PROGRESS:
                r.progress = 100
                closed += 1
        if closed:
            await session.commit()
    if closed:
        logger.info("Run 收口扫描：本轮关闭 %d 条", closed)
    return closed


async def backfill_outcomes(limit: int = 5000) -> int:
    """一次性回填历史 Run 的 outcome（升级后旧数据默认 in_progress）。"""
    async with async_session() as session:
        runs = list((await session.execute(
            select(DiagnosisRun)
            .where((DiagnosisRun.outcome == "in_progress") | (DiagnosisRun.outcome.is_(None)))
            .order_by(DiagnosisRun.id.asc())
            .limit(limit)
        )).scalars())
        if not runs:
            return 0
        alert_ids = {r.alert_id for r in runs if r.alert_id}
        alerts = {
            a.id: a for a in (await session.execute(
                select(Alert).where(Alert.id.in_(alert_ids))
            )).scalars()
        } if alert_ids else {}
        latest_diag: dict[int, AIDiagnosisResult] = {}
        if alert_ids:
            for d in (await session.execute(
                select(AIDiagnosisResult)
                .where(AIDiagnosisResult.alert_id.in_(alert_ids))
                .order_by(AIDiagnosisResult.id.desc())
            )).scalars():
                latest_diag.setdefault(int(d.alert_id), d)
        n = 0
        for r in runs:
            if r.alert_id and r.alert_id in alerts:
                outcome, reason = outcome_from_alert(alerts[r.alert_id], latest_diag.get(int(r.alert_id)))
            elif r.status == "failed":
                outcome, reason = OUTCOME_DIAG_FAILED, "历史 Run 失败"
            elif r.status == "resolved":
                outcome, reason = OUTCOME_MANUAL, "历史诊断已结束"
            else:
                continue
            r.outcome = outcome
            r.outcome_reason = reason
            if outcome == OUTCOME_DIAG_FAILED:
                r.status = "failed"
                if (r.conclusion or "").startswith("关联告警已恢复"):
                    r.conclusion = "AI 模型不可用，诊断未完成（不是已治愈）"
            elif outcome in (OUTCOME_HEALED, OUTCOME_RECOVERED):
                r.status = "resolved"
            n += 1
        if n:
            await session.commit()
    return n


async def ensure_runs_for_recent_alerts(limit: int = 100) -> int:
    """补齐没有 Run 的告警（资源阈值/Pod 重启/巡检等旁路告警），保证诊断分析能看到全部异常。"""
    async with async_session() as session:
        existing = select(DiagnosisRun.alert_id).where(DiagnosisRun.alert_id.is_not(None))
        alerts = list((await session.execute(
            select(Alert)
            .where(Alert.id.not_in(existing), Alert.detected_at >= datetime.now() - timedelta(days=7))
            .order_by(Alert.id.desc())
            .limit(limit)
        )).scalars())
        if not alerts:
            return 0
        alert_ids = {a.id for a in alerts}
        latest_diag: dict[int, AIDiagnosisResult] = {}
        for d in (await session.execute(
            select(AIDiagnosisResult)
            .where(AIDiagnosisResult.alert_id.in_(alert_ids))
            .order_by(AIDiagnosisResult.id.desc())
        )).scalars():
            latest_diag.setdefault(int(d.alert_id), d)
        n = 0
        for a in alerts:
            outcome, reason = outcome_from_alert(a, latest_diag.get(int(a.id)))
            status = "resolved" if outcome in (OUTCOME_HEALED, OUTCOME_RECOVERED) else (
                "failed" if outcome == OUTCOME_DIAG_FAILED else "pending"
            )
            ctx = build_incident_context(a)
            diag = latest_diag.get(int(a.id))
            run = DiagnosisRun(
                title=build_run_title(a),
                source="alert",
                resource_type=map_resource_type(a),
                object_name=(a.deployment_name or a.resource_name or "")[:255],
                target_json=json.dumps(ctx, ensure_ascii=False),
                status=status,
                outcome=outcome,
                outcome_reason=reason,
                progress=100 if status in ("resolved", "failed") else 0,
                dedup_key=compute_dedup_key(a),
                alert_id=a.id,
                created_by=0,
            )
            _apply_diag_to_run(run, diag)
            session.add(run)
            await session.flush()
            if diag is not None:
                st = _add_diag_step(run.id, diag)
                if st is not None:
                    session.add(st)
            n += 1
        if n:
            await session.commit()
    if n:
        logger.info("告警诊断 Run 补建：%d 条", n)
    return n
