# -*- coding: utf-8 -*-
"""诊断质量反馈（A-3，2026-10-29）

问题：`ai_diagnosis_results.is_useful` 一直全是 NULL、`ai_feedback` 只有 2 条 ——
质量好坏没有任何信号，多模型选型/提示词调优都没依据。

两条来源：
1. **人工反馈**（前端「有用 👍 / 无用 👎」）→ `user_feedback()`：写 ai_feedback + 回写 is_useful
2. **隐式反馈**（修复结果验证）→ `implicit_feedback()`：
   - 修复执行 + 验证通过 → is_useful=1（诊断方向对了）
   - 执行失败 / 验证未通过 → is_useful=-1（诊断/方案没解决问题）
   隐式标记不覆盖人工标记（人工优先）。
"""
from sqlalchemy import select, update

from app.core.database import async_session
from app.core.logging import get_logger
from app.models import AIDiagnosisResult, AiFeedback

logger = get_logger("api-server.diagnosis_feedback")


async def _template_id_of(session, diag_id: int | None) -> int | None:
    if not diag_id:
        return None
    return (await session.execute(
        select(AIDiagnosisResult.template_id).where(AIDiagnosisResult.id == diag_id)
    )).scalar_one_or_none()


async def _bump_template_invalid(template_id: int, reason: str) -> None:
    """R13 熔断：无效计数 +1 并判定是否降级（异常不影响主流程）"""
    try:
        from app.services import prompt_health_service as phs
        r = await phs.record_invalid(template_id, reason)
        if r and r.get("tripped"):
            logger.warning("提示词模板 %d 已熔断（%s）", template_id, reason)
    except Exception as e:  # noqa: BLE001
        logger.warning("模板熔断判定失败（忽略）: %s", e)


async def _latest_diagnosis_id(session, alert_id: int) -> int | None:
    return (await session.execute(
        select(AIDiagnosisResult.id).where(AIDiagnosisResult.alert_id == alert_id)
        .order_by(AIDiagnosisResult.id.desc()).limit(1)
    )).scalar_one_or_none()


async def user_feedback(alert_id: int, rating: int, comment: str = "", username: str = "") -> dict:
    """人工反馈：写 ai_feedback，并回写最近一条诊断的 is_useful"""
    async with async_session() as session:
        diag_id = await _latest_diagnosis_id(session, alert_id)
        fb = AiFeedback(alert_id=alert_id, diagnosis_id=diag_id, rating=rating,
                        comment=(comment or "")[:500], username=(username or "")[:50])
        session.add(fb)
        if diag_id:
            await session.execute(
                update(AIDiagnosisResult).where(AIDiagnosisResult.id == diag_id)
                .values(is_useful=1 if rating > 0 else -1)
            )
        tpl_id = await _template_id_of(session, diag_id)
        await session.commit()
        await session.refresh(fb)
    # R13 熔断：人工判「无用」→ 给该模板记一次无效（异步判定，不阻塞反馈返回）
    if rating < 0 and tpl_id:
        await _bump_template_invalid(tpl_id, "人工标记诊断无效")
    return {"id": fb.id, "diagnosis_id": diag_id}


async def implicit_feedback(alert_id: int, solved: bool, note: str = "") -> None:
    """隐式反馈：按修复结果打标（不覆盖已有标记）"""
    try:
        async with async_session() as session:
            diag_id = await _latest_diagnosis_id(session, alert_id)
            if not diag_id:
                return
            row = (await session.execute(
                select(AIDiagnosisResult).where(AIDiagnosisResult.id == diag_id)
            )).scalar_one_or_none()
            if row is None or row.is_useful is not None:
                return  # 人工已评价过 → 人工优先
            row.is_useful = 1 if solved else -1
            session.add(AiFeedback(
                alert_id=alert_id, diagnosis_id=diag_id, rating=1 if solved else -1,
                comment=(("修复验证通过" if solved else "修复未通过") + (f"：{note}" if note else ""))[:500],
                username="system_auto",
            ))
            await session.commit()
            logger.info("隐式反馈：告警 %d 诊断 %d → %s", alert_id, diag_id, "有用" if solved else "无用")
            if not solved and row.template_id:
                await _bump_template_invalid(row.template_id, "修复验证未通过")
    except Exception as e:  # noqa: BLE001
        logger.warning("隐式反馈失败（忽略）: %s", e)


async def quality_stats(days: int = 7, user=None) -> dict:
    """诊断质量概览：评价分布、有用率、待复盘清单（低置信度 / 被标无用）。

    A2（2026-12-12）：支持按用户可见范围收敛——非 admin 只看自己可见告警的诊断。
    """
    from datetime import datetime, timedelta

    from sqlalchemy import and_, case, func

    from app.models import Alert
    from app.services.scope_service import alert_visible_conds

    days = max(1, int(days or 7))
    since = datetime.now() - timedelta(days=days)

    scope_conds = None
    if user is not None:
        scope_conds = await alert_visible_conds(user)  # None = admin 全量

    def _scoped(stmt):
        if scope_conds is not None:
            stmt = stmt.where(AIDiagnosisResult.alert_id.in_(
                select(Alert.id).where(and_(*scope_conds)) if scope_conds else select(Alert.id).where(Alert.id == -1)
            ))
        return stmt

    async with async_session() as session:
        total = int((await session.execute(
            _scoped(select(func.count()).select_from(AIDiagnosisResult)
                    .where(AIDiagnosisResult.created_at >= since))
        )).scalar() or 0)
        labeled_q = select(AIDiagnosisResult.is_useful, func.count()) \
            .where(AIDiagnosisResult.created_at >= since, AIDiagnosisResult.is_useful.isnot(None))
        if scope_conds is not None:
            labeled_q = labeled_q.where(AIDiagnosisResult.alert_id.in_(
                select(Alert.id).where(and_(*scope_conds)) if scope_conds else select(Alert.id).where(Alert.id == -1)
            ))
        labeled = (await session.execute(labeled_q.group_by(AIDiagnosisResult.is_useful))).all()
        low_conf_rows = (await session.execute(
            _scoped(select(AIDiagnosisResult, Alert)
                    .outerjoin(Alert, Alert.id == AIDiagnosisResult.alert_id)
                    .where(AIDiagnosisResult.created_at >= since,
                           AIDiagnosisResult.confidence < 0.5,
                           AIDiagnosisResult.diagnosis_json != ""))
            .order_by(AIDiagnosisResult.id.desc()).limit(20)
        )).all()
        neg_q = (select(AiFeedback).where(AiFeedback.created_at >= since, AiFeedback.rating == -1))
        if scope_conds is not None:
            neg_q = neg_q.where(AiFeedback.alert_id.in_(
                select(Alert.id).where(and_(*scope_conds)) if scope_conds else select(Alert.id).where(Alert.id == -1)
            ))
        neg_rows = (await session.execute(
            neg_q.order_by(AiFeedback.id.desc()).limit(20)
        )).scalars().all()

        # 按故障类型：有用/无用分布（Top 10）
        fault_rows = (await session.execute(
            _scoped(select(
                Alert.fault_type,
                func.count(AIDiagnosisResult.id),
                func.sum(case((AIDiagnosisResult.is_useful == 1, 1), else_=0)),
                func.sum(case((AIDiagnosisResult.is_useful == -1, 1), else_=0)),
            ).join(Alert, Alert.id == AIDiagnosisResult.alert_id)
             .where(AIDiagnosisResult.created_at >= since))
            .group_by(Alert.fault_type)
            .order_by(func.count(AIDiagnosisResult.id).desc())
            .limit(10)
        )).all()

        # 按模型：从 diagnosis_json 里解析 model_used（最近 1000 条）
        recent_rows = (await session.execute(
            _scoped(select(AIDiagnosisResult.is_useful, AIDiagnosisResult.diagnosis_json)
                    .where(AIDiagnosisResult.created_at >= since))
            .order_by(AIDiagnosisResult.id.desc()).limit(1000)
        )).all()

    import json as _json

    by_model: dict[str, dict] = {}
    for is_useful, dj in recent_rows:
        try:
            payload = _json.loads(dj or "{}")
        except (ValueError, TypeError):
            continue
        m = str(payload.get("model_used") or payload.get("model") or "unknown")
        d = by_model.setdefault(m, {"model": m, "diagnoses": 0, "judged": 0, "useful": 0, "useless": 0})
        d["diagnoses"] += 1
        if is_useful == 1:
            d["judged"] += 1
            d["useful"] += 1
        elif is_useful == -1:
            d["judged"] += 1
            d["useless"] += 1
    for d in by_model.values():
        d["useful_rate"] = round(d["useful"] / d["judged"] * 100, 1) if d["judged"] else None

    by_fault_type = []
    for ftype, cnt, useful_cnt, useless_cnt in fault_rows:
        u = int(useful_cnt or 0)
        n = int(useless_cnt or 0)
        by_fault_type.append({
            "fault_type": ftype or "未知",
            "diagnoses": int(cnt or 0),
            "judged": u + n,
            "useful": u,
            "useless": n,
            "useful_rate": round(u / (u + n) * 100, 1) if (u + n) else None,
        })

    dist = {str(k): int(v) for k, v in labeled}
    useful = dist.get("1", 0)
    useless = dist.get("-1", 0)
    judged = useful + useless
    return {
        "days": days, "diagnoses": total, "judged": judged,
        "useful": useful, "useless": useless,
        "useful_rate": round(useful / judged * 100, 1) if judged else None,
        "scoped": scope_conds is not None,
        "low_confidence": [
            {
                "diagnosis_id": d.id, "alert_id": d.alert_id,
                "confidence": round(float(d.confidence or 0), 2),
                "fault_type": getattr(a, "fault_type", "") or "",
                "resource_name": getattr(a, "resource_name", "") or "",
                "namespace": getattr(a, "namespace", "") or "",
                "created_at": str(d.created_at) if d.created_at else "",
            }
            for d, a in low_conf_rows
        ],
        "by_fault_type": by_fault_type,
        "by_model": sorted(by_model.values(), key=lambda x: x["diagnoses"], reverse=True)[:10],
        "negative_feedback": [
            {
                "id": f.id, "alert_id": f.alert_id, "rating": f.rating,
                "comment": f.comment or "", "username": f.username or "",
                "created_at": str(f.created_at) if f.created_at else "",
            }
            for f in neg_rows
        ],
    }


async def submit_feedback_and_learn(
    diagnosis_id: int,
    is_accurate: bool,
    corrected_root_cause: str = "",
    corrected_solution: str = "",
    operator: str = "",
) -> dict:
    """提交诊断准确性反馈，并在人工纠正根因时一键沉淀到知识库"""
    import json
    from app.services import knowledge_service

    root_cause = (corrected_root_cause or "").strip()
    solution = (corrected_solution or "").strip()

    async with async_session() as session:
        diag = (await session.execute(
            select(AIDiagnosisResult).where(AIDiagnosisResult.id == diagnosis_id)
        )).scalar_one_or_none()
        if diag is None:
            return {"ok": False, "message": "诊断记录不存在"}

        diag.is_useful = 1 if is_accurate else -1
        if is_accurate:
            comment = "诊断准确"
        else:
            parts = []
            if root_cause:
                parts.append(f"纠正根因：{root_cause}")
            if solution:
                parts.append(f"纠正方案：{solution}")
            comment = "；".join(parts) if parts else "诊断不准确"

        session.add(AiFeedback(
            alert_id=diag.alert_id,
            diagnosis_id=diag.id,
            rating=1 if is_accurate else -1,
            comment=comment[:500],
            username=(operator or "")[:50],
        ))
        tpl_id = diag.template_id
        diag_json_raw = diag.diagnosis_json or ""
        await session.commit()

    if not is_accurate and tpl_id:
        await _bump_template_invalid(tpl_id, "人工纠正诊断结果")

    if is_accurate:
        return {"ok": True, "learned": False}

    if not root_cause:
        return {"ok": True, "learned": False}

    parsed: dict = {}
    if diag_json_raw:
        try:
            loaded = json.loads(diag_json_raw)
            if isinstance(loaded, dict):
                parsed = loaded
        except Exception:  # noqa: BLE001
            parsed = {}

    fault_type = str(
        parsed.get("fault_type")
        or parsed.get("title")
        or parsed.get("category")
        or f"diagnosis_{diagnosis_id}"
    ).strip()

    repair_steps = solution
    if not repair_steps:
        fallback_steps = parsed.get("repair_steps") or parsed.get("solution") or ""
        if isinstance(fallback_steps, list):
            repair_steps = "\n".join(str(s) for s in fallback_steps if s)
        else:
            repair_steps = str(fallback_steps).strip()

    knowledge_id = await knowledge_service.add_knowledge(
        fault_type=fault_type,
        root_cause=root_cause,
        repair_steps=repair_steps,
        tags=f"feedback_corrected,diagnosis_{diagnosis_id}",
        source="manual",
        is_locked=False,
    )
    logger.info("诊断 %d 纠正反馈已沉淀知识库 knowledge_id=%s", diagnosis_id, knowledge_id)
    return {"ok": True, "learned": True, "knowledge_id": knowledge_id}


async def check_low_quality_and_alert(days: int = 7, min_judged: int | None = None,
                                      threshold: float | None = None) -> dict:
    """诊断质量预警：某故障类型有用率低于阈值且样本足够 → 站内通知管理员（每日去重）。

    阈值/样本下限优先读系统设置（quality_alert_threshold / quality_alert_min_judged），
    显式传参时以传参为准（接口调试用）。
    """
    from datetime import datetime as _dt

    from app.core.redis_client import redis_pool
    from app.models import User
    from app.services import notification_service, system_setting_service as _sys_settings

    if min_judged is None:
        min_judged = await _sys_settings.get_int("quality_alert_min_judged", 5)
    if threshold is None:
        threshold = await _sys_settings.get_float("quality_alert_threshold", 50.0)

    stats = await quality_stats(days)
    bad = [x for x in stats.get("by_fault_type", [])
           if x["judged"] >= min_judged and (x["useful_rate"] or 0) < threshold]
    if not bad:
        return {"alerted": 0, "fault_types": [], "threshold": threshold, "min_judged": min_judged}

    day = _dt.now().strftime("%Y%m%d")
    async with async_session() as session:
        admin_ids = list((await session.execute(
            select(User.id).where(User.role == "admin")
        )).scalars())

    alerted: list[str] = []
    for x in bad:
        key = f"diagquality:alert:{day}:{x['fault_type']}"
        try:
            if not await redis_pool.set(key, "1", nx=True, ex=86400 * 2):
                continue  # 今天已提醒过
        except Exception:  # noqa: BLE001  Redis 不可用则照发
            pass
        for uid in admin_ids:
            await notification_service.write_in_app_message(
                uid,
                f"诊断质量预警：{x['fault_type']} 有用率 {x['useful_rate']}%",
                f"近 {days} 天 {x['judged']} 次评价（有用 {x['useful']} / 无用 {x['useless']}），"
                f"低于阈值 {threshold}%。建议排查该故障类型的提示词与模型。",
                kind="alert", link="/diagnose/quality",
            )
        alerted.append(x["fault_type"])
    return {"alerted": len(alerted), "fault_types": alerted,
            "threshold": threshold, "min_judged": min_judged}
