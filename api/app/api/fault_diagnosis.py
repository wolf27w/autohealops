# -*- coding: utf-8 -*-
"""故障诊断 API（针对告警的 AI 诊断）

诊断分三类，本模块只负责「故障诊断」（告警）：
- 故障诊断      → 本模块（告警的 AI 诊断）
- 应用程序诊断  → AI 诊断助手（/agent，K8s Pod 会话式诊断）
- 数据库诊断    → 诊断中心（/diagnostic，数据库）
"""
from fastapi import APIRouter, Depends
from sqlalchemy import and_, func, or_, select

from app.core.database import async_session
from app.middleware.permission import require_any_user, require_operator
from app.models import AIDiagnosisResult, AiFeedback, Alert, Cluster

router = APIRouter(prefix="/api/v1/fault-diagnoses")


async def _alert_visibility_conditions(user):
    """非 admin 用户：返回 Alert 可见范围过滤条件列表；admin 返回 None（全量）。"""
    if getattr(user, "role", None) == "admin":
        return None
    from app.models import DBConnection
    from app.services.user_permission_service import visible_cluster_namespaces, visible_db_ids
    conds = []
    scope = await visible_cluster_namespaces(user)
    for cid, ns_set in (scope or {}).items():
        if ns_set is None:
            conds.append(Alert.cluster_id == cid)
        elif ns_set:
            conds.append(and_(Alert.cluster_id == cid, Alert.namespace.in_(sorted(ns_set))))
    db_ids = await visible_db_ids(user)
    if db_ids:
        async with async_session() as session:
            db_names = list((await session.execute(
                select(DBConnection.name).where(DBConnection.id.in_(db_ids))
            )).scalars())
        if db_names:
            conds.append(and_(Alert.cluster_id.is_(None), Alert.resource_name.in_(db_names)))
    return conds


async def _list_grouped(page: int, page_size: int, category: str, with_total: bool, user):
    """按「集群 + namespace + 资源名 + fault_type」归并的诊断台账

    同一问题多次告警只出一行：occurrences = 告警次数，diagnosis_count = 诊断条数，
    代表行 = 该问题最近一条告警（alert_id / detected_at / 诊断结论均取最新）。
    """
    key_cols = (Alert.cluster_id, Alert.namespace, Alert.resource_name, Alert.fault_type)
    agg = (
        select(
            Alert.cluster_id.label("cluster_id"),
            Alert.namespace.label("namespace"),
            Alert.resource_name.label("resource_name"),
            Alert.fault_type.label("fault_type"),
            func.count(func.distinct(Alert.id)).label("occurrences"),
            func.count(func.distinct(AIDiagnosisResult.id)).label("diagnosis_count"),
            func.max(Alert.id).label("last_alert_id"),
            func.max(Alert.detected_at).label("last_detected_at"),
        )
        .select_from(Alert)
        .outerjoin(AIDiagnosisResult, AIDiagnosisResult.alert_id == Alert.id)
    )
    if category:
        agg = agg.where(Alert.diag_category == category)
    vis_conds = await _alert_visibility_conditions(user)
    if vis_conds is not None:
        agg = agg.where(or_(*vis_conds) if vis_conds else Alert.id == -1)
    agg = agg.group_by(*key_cols).subquery()

    async with async_session() as session:
        total = 0
        if with_total:
            total = int((await session.execute(select(func.count()).select_from(agg))).scalar() or 0)
        grow_rows = list((await session.execute(
            select(agg).order_by(agg.c.last_detected_at.desc(), agg.c.last_alert_id.desc())
            .offset((page - 1) * page_size).limit(page_size)
        )).all())
        alert_ids = [r.last_alert_id for r in grow_rows]
        alerts: dict[int, Alert] = {}
        if alert_ids:
            for a in (await session.execute(select(Alert).where(Alert.id.in_(alert_ids)))).scalars():
                alerts[a.id] = a
        diags: dict[int, AIDiagnosisResult] = {}
        if alert_ids:
            for d in (await session.execute(
                select(AIDiagnosisResult).where(AIDiagnosisResult.alert_id.in_(alert_ids))
                .order_by(AIDiagnosisResult.id.desc())
            )).scalars():
                diags.setdefault(d.alert_id, d)  # 保留最新
        _cl = list((await session.execute(select(Cluster))).scalars())
        cluster_names = {c.id: c.name for c in _cl}
        cluster_envs = {c.id: (getattr(c, "env_tag", "") or "") for c in _cl}

    import json as _json
    data = []
    for r in grow_rows:
        a = alerts.get(r.last_alert_id)
        if not a:
            continue
        d = diags.get(a.id)
        root_cause = ""
        if d and d.diagnosis_json:
            try:
                root_cause = str(_json.loads(d.diagnosis_json).get("root_cause", ""))[:120]
            except Exception:  # noqa: BLE001
                root_cause = ""
        data.append({
            "alert_id": a.id, "cluster_id": a.cluster_id, "cluster_name": cluster_names.get(a.cluster_id, ""),
            "env": (getattr(a, "env", "") or cluster_envs.get(a.cluster_id, "")),
            "resource_type": a.resource_type, "resource_name": a.resource_name, "namespace": a.namespace,
            "fault_type": a.fault_type, "severity": a.severity, "status": a.status,
            "diag_category": a.diag_category,
            "message": (a.message or "")[:200], "detected_at": str(a.detected_at),
            "has_diagnosis": d is not None,
            "confidence": d.confidence if d else None,
            "diagnosis_time": str(d.created_at) if d else "",
            "root_cause": root_cause,
            "occurrences": int(r.occurrences or 0),
            "diagnosis_count": int(r.diagnosis_count or 0),
            "grouped": True,
        })
    if with_total:
        return {"code": 200, "message": "success", "data": {"items": data, "total": total, "page": page, "page_size": page_size}}
    return {"code": 200, "message": "success", "data": data}


@router.get("")
async def list_fault_diagnoses(page: int = 1, page_size: int = 50, category: str = "",
                              with_total: bool = False, group: bool = True,
                              user=Depends(require_any_user)):
    """列出告警及其诊断状态（故障诊断列表）

    category（N3 诊断分离）：cluster=集群故障 / app=应用故障 / db=数据库故障；空=全部。
    按 alerts.diag_category（STORED 生成列）过滤，三类互不串。

    group（默认 true，2026-10-29）：按「集群 + namespace + 资源名 + fault_type」归并，
    同一问题只列一行（occurrences=告警次数，diagnosis_count=诊断条数），latest = 最近一条告警。
    原来同一 Pod 反复告警 → 一屏几十行完全重复的诊断，老板看不下去。
    """
    if category not in ("", "cluster", "app", "db"):
        return {"code": 400, "message": "category 仅支持 cluster/app/db", "data": None}
    # 分页参数兜底（防 page/page_size 非法或过大拖库）
    page = max(1, int(page or 1))
    page_size = min(max(1, int(page_size or 50)), 500)
    if group:
        return await _list_grouped(page, page_size, category, with_total, user)
    vis_conds = await _alert_visibility_conditions(user)
    vc = or_(*vis_conds) if vis_conds else Alert.id == -1
    async with async_session() as session:
        stmt = select(Alert)
        if category:
            stmt = stmt.where(Alert.diag_category == category)
        if vis_conds is not None:
            stmt = stmt.where(vc)
        total = 0
        if with_total:
            cnt_stmt = select(func.count()).select_from(Alert)
            if category:
                cnt_stmt = cnt_stmt.where(Alert.diag_category == category)
            if vis_conds is not None:
                cnt_stmt = cnt_stmt.where(vc)
            total = int((await session.execute(cnt_stmt)).scalar() or 0)
        alerts = list((await session.execute(
            stmt.order_by(Alert.detected_at.desc(), Alert.id.desc())
            .offset((page - 1) * page_size).limit(page_size)
        )).scalars())
        alert_ids = [a.id for a in alerts]
        diags: dict[int, AIDiagnosisResult] = {}
        if alert_ids:
            drows = (await session.execute(
                select(AIDiagnosisResult).where(AIDiagnosisResult.alert_id.in_(alert_ids))
                .order_by(AIDiagnosisResult.id.desc())
            )).scalars().all()
            for d in drows:
                if d.alert_id not in diags:
                    diags[d.alert_id] = d  # 保留最新
        cluster_names = {c.id: c.name for c in (await session.execute(select(Cluster))).scalars()}
    data = []
    for a in alerts:
        d = diags.get(a.id)
        root_cause = ""
        if d and d.diagnosis_json:
            try:
                import json as _json
                root_cause = (str(_json.loads(d.diagnosis_json).get("root_cause", "")))[:120]
            except Exception:  # noqa: BLE001
                root_cause = ""
        data.append({
            "alert_id": a.id, "cluster_id": a.cluster_id, "cluster_name": cluster_names.get(a.cluster_id, ""),
            "env": (getattr(a, "env", "") or cluster_envs.get(a.cluster_id, "")),
            "resource_type": a.resource_type, "resource_name": a.resource_name, "namespace": a.namespace,
            "fault_type": a.fault_type, "severity": a.severity, "status": a.status,
            "diag_category": a.diag_category,
            "message": (a.message or "")[:200], "detected_at": str(a.detected_at),
            "has_diagnosis": d is not None,
            "confidence": d.confidence if d else None,
            "diagnosis_time": str(d.created_at) if d else "",
            "root_cause": root_cause,
        })
    if with_total:
        return {"code": 200, "message": "success", "data": {"items": data, "total": total, "page": page, "page_size": page_size}}
    return {"code": 200, "message": "success", "data": data}


@router.get("/failures")
async def list_diagnosis_failures(page: int = 1, page_size: int = 50, days: int = 7,
                                  fault_type: str = "", user=Depends(require_any_user)):
    """诊断失败记录（老板 2026-10-29 口径：诊断失败要单独记录）"""
    from app.services import diagnosis_failure_service as dfs
    data = await dfs.list_failures(page=page, page_size=page_size, fault_type=fault_type, days=days)
    return {"code": 200, "message": "success", "data": data}


@router.get("/failures/stats")
async def diagnosis_failure_stats(days: int = 7, user=Depends(require_any_user)):
    """诊断失败统计（按原因/故障类型/阶段）"""
    from app.services import diagnosis_failure_service as dfs
    return {"code": 200, "message": "success", "data": await dfs.stats(days=days)}


@router.get("/quality")
async def diagnosis_quality(days: int = 7, user=Depends(require_any_user)):
    """诊断质量概览（人工/隐式评价 + 有用率）"""
    from app.services import diagnosis_feedback_service as dfb
    return {"code": 200, "message": "success", "data": await dfb.quality_stats(days=days)}


@router.get("/{alert_id}/feedback")
async def get_feedback(alert_id: int, user=Depends(require_any_user)):
    """AI 诊断反馈（C5）：列表 + 有用/无用统计"""
    async with async_session() as session:
        rows = list((await session.execute(
            select(AiFeedback).where(AiFeedback.alert_id == alert_id).order_by(AiFeedback.id.desc())
        )).scalars())
    useful = sum(1 for r in rows if r.rating > 0)
    useless = sum(1 for r in rows if r.rating < 0)
    return {"code": 200, "message": "success", "data": {
        "useful": useful, "useless": useless,
        "items": [{"id": r.id, "rating": r.rating, "comment": r.comment, "username": r.username,
                   "created_at": str(r.created_at)} for r in rows],
    }}


@router.post("/{alert_id}/feedback")
async def add_feedback(alert_id: int, payload: dict, user=Depends(require_operator)):
    """提交 AI 结果反馈：rating=1 有用 / -1 无用"""
    try:
        rating = int(payload.get("rating", 0))
    except (TypeError, ValueError):
        rating = 0
    if rating not in (1, -1):
        return {"code": 400, "message": "rating 必须是 1（有用）或 -1（无用）", "data": None}
    # A-3（2026-10-29）：反馈同时回写最近一条诊断的 is_useful（原来只写 ai_feedback，is_useful 永远是 NULL）
    from app.services import diagnosis_feedback_service as dfb
    data = await dfb.user_feedback(alert_id, rating, payload.get("comment") or "",
                                  user.username if user else "")
    return {"code": 200, "message": "success", "data": data}


@router.get("/{alert_id}")
async def get_fault_diagnosis(alert_id: int, user=Depends(require_any_user)):
    """查看某告警的最新诊断结果"""
    async with async_session() as session:
        d = (await session.execute(
            select(AIDiagnosisResult).where(AIDiagnosisResult.alert_id == alert_id)
            .order_by(AIDiagnosisResult.id.desc()).limit(1)
        )).scalar_one_or_none()
    if not d:
        return {"code": 404, "message": "无诊断结果", "data": None}
    return {"code": 200, "message": "success", "data": {
        "diagnosis_json": d.diagnosis_json, "confidence": d.confidence, "created_at": str(d.created_at),
    }}
