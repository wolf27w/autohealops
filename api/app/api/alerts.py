# -*- coding: utf-8 -*-
"""告警管理 API"""
import asyncio
import hmac
from datetime import datetime, timedelta
from types import SimpleNamespace

from fastapi import APIRouter, Depends, Request
from sqlalchemy import delete, select

from app.clients.ai_client import ai_client
from app.clients.executor_client import executor_client
from app.core.config import settings
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.security import generate_trace_id
from app.middleware.permission import require_any_user, require_operator
from app.models import AIDiagnosisResult, Alert, AlertComment, Approval, Cluster, DiagnosisFailure, DiagnosisRun, RepairPlan
from app.services import audit_service, diagnosis_quota
from app.services.alert_grouping import group_alerts

router = APIRouter(prefix="/api/v1/alerts")

logger = get_logger("api-server.alerts")



async def _page_group_ids(session, page_rows, limit: int = 20000) -> dict[int, list[int]]:
    """给当前页的告警组补 group_ids（含最新一条）。

    只查这一页涉及的分组键，并限制总条数（超限只保留已取到的），
    避免历史上的超大分组把内存打满。返回 {最新告警 id: [组内 id desc...]}。

    分组键与列表分组同口径（含**项目归属**，批次 A2）：集群/namespace/故障/服务全同
    但项目不同的告警不会出现在同一个 group_ids 里。
    """
    from sqlalchemy import and_, func, or_

    from app.services.alert_merge import project_scope

    if not page_rows:
        return {}
    svc = func.coalesce(func.nullif(Alert.deployment_name, ""), Alert.resource_name, "")
    ns = func.coalesce(Alert.namespace, "")
    joins, proj = project_scope()
    conds = []
    key_to_max: dict[tuple, int] = {}
    for r in page_rows:
        max_id, _cnt, cid, nsv, ft, sv, pid = int(r[0]), r[1], r[2], r[3], r[4], r[5], r[6]
        parts = [svc == sv, ns == nsv]
        parts.append(Alert.cluster_id.is_(None) if cid is None else Alert.cluster_id == cid)
        parts.append(Alert.fault_type.is_(None) if ft is None else Alert.fault_type == ft)
        parts.append(proj.is_(None) if pid is None else proj == pid)
        conds.append(and_(*parts))
        key_to_max[(cid, nsv, ft, sv, pid)] = max_id
    gid_q = select(Alert.id, Alert.cluster_id, ns, Alert.fault_type, svc, proj.label("pid")).select_from(Alert)
    for sub, onclause in joins:
        gid_q = gid_q.outerjoin(sub, onclause)
    rows = (await session.execute(
        gid_q.where(or_(*conds)).order_by(Alert.id.desc()).limit(limit)
    )).all()
    out: dict[int, list[int]] = {}
    for aid, cid, nsv, ft, sv, pid in rows:
        mid = key_to_max.get((cid, nsv, ft, sv, pid))
        if mid is not None:
            out.setdefault(mid, []).append(int(aid))
    return out


@router.get("")
async def list_alerts(cluster_id: int | None = None, severity: str | None = None, status: str | None = None,
                      fault_type: str | None = None, fault_family: str | None = None,
                      manual_required: bool | None = None,
                      env_tag: str | None = None,
                      project_id: int | None = None,
                      page: int = 1, page_size: int = 20, with_total: bool = False,
                      group: bool = True,
                      user=Depends(require_any_user)):
    """告警列表。

    with_total=true 时返回 `{items, total, page, page_size}`（服务端分页：告警列表/故障诊断台账用）；
    默认仍返回数组（兼容旧前端）。

    group=true（默认）时按「同 **项目** + cluster + namespace + fault_type + 服务」合并同类型告警
    （项目归属由 ProjectClusterNS / ProjectDBConnection 解析，跨项目的同名服务不会被并组）：
    每组只保留最新一条，total 为分组数（而非原始行数）；group=false 保留逐条行为。
    """
    from sqlalchemy import and_, func, or_

    async with async_session() as session:
        query = select(Alert)
        conditions = []
        if cluster_id:
            conditions.append(Alert.cluster_id == cluster_id)
        if severity:
            conditions.append(Alert.severity == severity)
        if status and status not in ("all", "*"):
            # status=active/open：未修复 = 活跃态（pending + awaiting_approval + ticketed），
            # 与仪表盘「活跃告警」同口径（alert_merge.ACTIVE_STATUSES）。
            if status in ("active", "open", "unresolved"):
                from app.services.alert_merge import ACTIVE_STATUSES
                conditions.append(Alert.status.in_(ACTIVE_STATUSES))
            else:
                conditions.append(Alert.status == status)
        elif not status:
            # 兼容旧行为：**不带** status 参数时只给待处理；前端用 status=all 显式要全量。
            # （2026-11-24）原来这个隐式默认和 UI 上“空的状态下拉”矛盾：用户以为看到全部，
            # 实际只看到 pending → 「运行态势 128 vs 列表几条」对不上。
            conditions.append(Alert.status == "pending")
        if fault_type:
            conditions.append(Alert.fault_type == fault_type)
        if fault_family:
            # R44：L2 故障族筛选（存量 fault_type 是自由文本，按映射表反查同族集合）
            from app.core.fault_taxonomy import FAULT_TYPE_TO_FAMILY, UNKNOWN, fault_types_of, is_known_family
            fam = (fault_family or "").strip()
            if fam == UNKNOWN:
                # 未分类 = 不在映射表里的自由文本（含空值）
                known = list(FAULT_TYPE_TO_FAMILY)
                conditions.append(or_(Alert.fault_type.is_(None), Alert.fault_type == "",
                                      ~Alert.fault_type.in_(known)))
            elif is_known_family(fam):
                types = list(fault_types_of(fam))
                conditions.append(Alert.fault_type.in_(types) if types else Alert.fault_type == "\x00")
        if env_tag:
            # 环境维度（R24）：集群告警按 clusters.env_tag，DB 告警按 alerts.env
            env_ids = [c.id for c in (await session.execute(
                select(Cluster.id).where(Cluster.env_tag == env_tag)
            )).scalars()]
            cluster_match = Alert.cluster_id.in_(env_ids) if env_ids else Alert.cluster_id == -1
            conditions.append(or_(Alert.env == env_tag, cluster_match))
        if manual_required is not None:
            conditions.append(Alert.manual_required == manual_required)
        if project_id is not None:
            from app.models import DBConnection, ProjectClusterNS, ProjectDBConnection
            if getattr(user, "role", None) != "admin":
                from app.services.scope_service import project_ids_of, visible_scope
                vis_pids = project_ids_of(await visible_scope(user))
                if vis_pids is not None and int(project_id) not in vis_pids:
                    conditions.append(Alert.id == -1)
            proj_conds = []
            ns_rows = (await session.execute(
                select(ProjectClusterNS.cluster_id, ProjectClusterNS.namespace)
                .where(ProjectClusterNS.project_id == int(project_id))
            )).all()
            by_cid: dict[int, set[str]] = {}
            for cid, ns_val in ns_rows:
                if cid is not None:
                    by_cid.setdefault(int(cid), set()).add((ns_val or "").strip())
            for cid, ns_set in by_cid.items():
                if "" in ns_set:
                    proj_conds.append(Alert.cluster_id == cid)
                elif ns_set:
                    proj_conds.append(and_(Alert.cluster_id == cid, Alert.namespace.in_(sorted(ns_set))))
            proj_db_names = list((await session.execute(
                select(DBConnection.name)
                .join(ProjectDBConnection, ProjectDBConnection.db_connection_id == DBConnection.id)
                .where(ProjectDBConnection.project_id == int(project_id))
            )).scalars())
            if proj_db_names:
                proj_conds.append(and_(Alert.cluster_id.is_(None), Alert.resource_name.in_(proj_db_names)))
            conditions.append(or_(*proj_conds) if proj_conds else Alert.id == -1)
        if getattr(user, "role", None) != "admin":
            from app.services.scope_service import alert_visible_conds
            vis_conds = await alert_visible_conds(user) or []
            conditions.append(or_(*vis_conds) if vis_conds else Alert.id == -1)
        if conditions:
            query = query.where(and_(*conditions))
        if page < 1:
            page = 1
        if page_size < 1:
            page_size = 20
        if page_size > 1000:
            page_size = 1000  # 上限放宽：支持服务端分页，不再静默截断
        query = query.order_by(Alert.id.desc())
        total = 0
        # group_info: alert_id -> 该组合并信息（group_count/group_ids）；不合并时为空
        group_info: dict[int, dict] = {}
        if group:
            # SQL 侧分组（2026-11-16，B17）：原来把全部命中行拉到 Python 分组，
            # pending 62 万行时单次 1s+；改为 GROUP BY 取每组 MAX(id)+COUNT(*)，只回一页的完整行。
            svc = func.coalesce(func.nullif(Alert.deployment_name, ""), Alert.resource_name, "")
            ns = func.coalesce(Alert.namespace, "")
            # 项目维度（批次 A2）：同集群同 namespace 的服务可能分属不同项目，
            # 合并键必须带上项目归属，否则两个项目的同名服务会被并成一组。
            from app.services.alert_merge import project_scope
            proj_joins, proj_col = project_scope()
            gq = select(
                Alert.cluster_id.label("cid"), ns.label("ns"), Alert.fault_type.label("ft"),
                svc.label("svc"), proj_col.label("pid"),
                func.max(Alert.id).label("max_id"), func.count().label("cnt"),
            ).select_from(Alert)
            for sub, onclause in proj_joins:
                gq = gq.outerjoin(sub, onclause)
            if conditions:
                gq = gq.where(and_(*conditions))
            gsub = gq.group_by(Alert.cluster_id, ns, Alert.fault_type, svc, proj_col).subquery()
            if with_total:
                total = int((await session.execute(
                    select(func.count()).select_from(gsub))).scalar() or 0)
            page_rows = (await session.execute(
                select(gsub.c.max_id, gsub.c.cnt, gsub.c.cid, gsub.c.ns,
                       gsub.c.ft, gsub.c.svc, gsub.c.pid)
                .order_by(gsub.c.max_id.desc())
                .offset((page - 1) * page_size).limit(page_size)
            )).all()
            max_ids = [int(r[0]) for r in page_rows]
            alert_by_id = {}
            if max_ids:
                alert_by_id = {a.id: a for a in (await session.execute(
                    select(Alert).where(Alert.id.in_(max_ids)))).scalars()}
            alerts = [alert_by_id[i] for i in max_ids if i in alert_by_id]
            group_info = {int(r[0]): {"group_count": int(r[1]), "group_ids": [int(r[0])]}
                          for r in page_rows}
            try:
                # 组内 id 列表只为前端展示（按页补，总量封顶，避免超大局打满内存）
                ids_map = await _page_group_ids(session, page_rows, limit=20000)
                for mid, ids in ids_map.items():
                    if mid in group_info:
                        group_info[mid]["group_ids"] = ids
            except Exception as e:  # noqa: BLE001
                logger.debug("告警组 ids 补全跳过：%s", e)
        else:
            if with_total:
                total = (await session.execute(
                    select(func.count()).select_from(Alert).where(and_(*conditions))
                )).scalar() or 0
            result = await session.execute(query.offset((page - 1) * page_size).limit(page_size))
            alerts = list(result.scalars())
        # 查集群名称（多集群区分）
        cluster_rows = list((await session.execute(select(Cluster))).scalars())
        cluster_names = {c.id: c.name for c in cluster_rows}
        cluster_envs = {c.id: c.env_tag for c in cluster_rows}
        # 审批状态（用于「已审核/已驳回」展示）：优先 alert_id 直连，其次经 repair_plans 关联
        ap_status_by_alert: dict[int, str] = {}
        if alerts:
            a_ids = [a.id for a in alerts]
            for ap in (await session.execute(
                select(Approval).where(Approval.alert_id.in_(a_ids)).order_by(Approval.id.desc())
            )).scalars():
                if ap.alert_id and ap.alert_id not in ap_status_by_alert:
                    ap_status_by_alert[ap.alert_id] = ap.status
            plan_rows = (await session.execute(
                select(RepairPlan.alert_id, Approval)
                .join(Approval, Approval.plan_id == RepairPlan.id)
                .where(RepairPlan.alert_id.in_(a_ids))
                .order_by(Approval.id.desc())
            )).all()
            for aid, ap in plan_rows:
                if aid and aid not in ap_status_by_alert:
                    ap_status_by_alert[aid] = ap.status
            run_by_alert: dict[int, DiagnosisRun] = {}
            for rr in (await session.execute(
                select(DiagnosisRun).where(DiagnosisRun.alert_id.in_(a_ids)).order_by(DiagnosisRun.id.desc())
            )).scalars():
                if rr.alert_id and rr.alert_id not in run_by_alert:
                    run_by_alert[rr.alert_id] = rr
    items = [
        {"id": a.id, "cluster_id": a.cluster_id, "cluster_name": cluster_names.get(a.cluster_id, ""),
         # R24：env 优先用告警自身（DB 告警），其次集群环境；source 是具体来源（集群名/数据库名）
         "env": (getattr(a, "env", "") or cluster_envs.get(a.cluster_id, "")),
         "env_tag": (getattr(a, "env", "") or cluster_envs.get(a.cluster_id, "")),
         "source": (cluster_names.get(a.cluster_id, "") if a.cluster_id else a.resource_name),
         "resource_type": a.resource_type, "resource_name": a.resource_name,
         "namespace": a.namespace, "fault_type": a.fault_type, "severity": a.severity, "status": a.status,
         # R44：读时派生的 L2 故障族 / L1 域（不落库，存量数据不用迁移）
         "fault_family": a.fault_family, "fault_domain": a.fault_domain,
         "approval_status": ap_status_by_alert.get(a.id, ""),
         "run_id": run_by_alert.get(a.id).id if run_by_alert.get(a.id) else None,
         "run_outcome": run_by_alert.get(a.id).outcome if run_by_alert.get(a.id) else "",
         "message": a.message, "event_count": a.event_count,
         "manual_required": bool(a.manual_required), "manual_reason": a.manual_reason or "",
         "resolved_by": a.resolved_by or "",
         "assigned_to": a.assigned_to or "", "assigned_at": str(a.assigned_at) if a.assigned_at else "",
         "acknowledged": bool(a.acknowledged), "acknowledged_by": a.acknowledged_by or "",
         "occurred_at": str(a.occurred_at) if a.occurred_at else "", "detected_at": str(a.detected_at),
         "group_count": group_info.get(a.id, {}).get("group_count", 1),
         "group_ids": group_info.get(a.id, {}).get("group_ids", [a.id])}
        for a in alerts
    ]
    if with_total:
        return {"code": 200, "message": "success",
                "data": {"items": items, "total": total, "page": page, "page_size": page_size}}
    return {"code": 200, "message": "success", "data": items}


@router.get("/{alert_id}")
async def get_alert(alert_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        result = await session.execute(select(AIDiagnosisResult).where(AIDiagnosisResult.alert_id == alert_id))
        diagnosis = result.scalar_one_or_none()
        run = (await session.execute(
            select(DiagnosisRun).where(DiagnosisRun.alert_id == alert_id).order_by(DiagnosisRun.id.desc()).limit(1)
        )).scalar_one_or_none()
    if not a:
        return {"code": 404, "message": "告警不存在", "data": None}
    from app.services.user_permission_service import can_access_alert
    if not await can_access_alert(user, a, required="read"):
        return {"code": 403, "message": "无权查看该告警", "data": None}
    return {"code": 200, "message": "success", "data": {
        "alert": {"id": a.id, "cluster_id": a.cluster_id, "resource_name": a.resource_name,
                  "fault_type": a.fault_type, "severity": a.severity, "status": a.status, "message": a.message},
        "diagnosis": {"diagnosis_json": diagnosis.diagnosis_json, "confidence": diagnosis.confidence} if diagnosis else None,
        "run": {"id": run.id, "status": run.status, "outcome": run.outcome, "outcome_reason": run.outcome_reason} if run else None,
    }}


@router.post("/{alert_id}/resolve")
async def resolve_alert(alert_id: int, user=Depends(require_any_user)):
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        if not await can_access_alert(user, a, required="operate"):
            return {"code": 403, "message": "无权处理该告警", "data": None}
        a.status = "resolved"
        a.resolved_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        a.resolved_by = user.username if user else ""
        await session.commit()
    # 人工确认解决 → 发「已解决」通知（闭环，失败不影响解决结果）
    from app.services.notification_service import send_recovery_notification
    try:
        await send_recovery_notification(a, title="已解决")
    except Exception as e:  # noqa: BLE001
        logger.warning("人工解决告警 %d 通知失败: %s", alert_id, e)
    # R13：未分类故障确认解决 → 异步触发「提示词建议」起草（不阻塞解决结果）
    try:
        from app.services.prompt_suggestion_trigger import maybe_generate
        asyncio.create_task(maybe_generate(a))
    except Exception as e:  # noqa: BLE001
        logger.debug("触发提示词建议失败: %s", e)
    return {"code": 200, "message": "success", "data": None}


@router.post("/{alert_id}/manual-resolve")
async def manual_resolve(alert_id: int, payload: dict, user=Depends(require_any_user)):
    """人工解决告警：输入解决方法 + 根因类型，沉淀知识库"""
    resolution = payload.get("resolution", "")
    root_cause_type = payload.get("root_cause_type", "")  # 环境问题 / 服务问题
    root_cause = payload.get("root_cause", "")
    if not resolution:
        return {"code": 400, "message": "请填写解决方法", "data": None}

    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        if not await can_access_alert(user, a, required="operate"):
            return {"code": 403, "message": "无权处理该告警", "data": None}
        a.status = "resolved"
        a.resolved_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        a.resolved_by = user.username if user else ""
        a.message = a.message + f"（人工解决：{resolution[:100]}）"
        await session.commit()
        fault_type = a.fault_type

    # 人工解决 → 发「已解决」通知（闭环，失败不影响解决结果）
    from app.services.notification_service import send_recovery_notification
    try:
        await send_recovery_notification(a, title="已解决")
    except Exception as e:  # noqa: BLE001
        logger.warning("人工解决告警 %d 通知失败: %s", alert_id, e)

    # 沉淀知识库（人工解决方法）
    from app.services import knowledge_service
    try:
        full_root_cause = f"[{root_cause_type}] {root_cause}" if root_cause_type else root_cause
        await knowledge_service.add_knowledge(fault_type, full_root_cause, resolution, tags=f"{fault_type},{root_cause_type}")
    except Exception as e:  # noqa: BLE001
        logger.warning("知识库沉淀失败: %s", e)
    # R13：未分类故障确认解决 → 异步触发「提示词建议」起草（不阻塞解决结果）
    try:
        from app.services.prompt_suggestion_trigger import maybe_generate
        asyncio.create_task(maybe_generate(a))
    except Exception as e:  # noqa: BLE001
        logger.debug("触发提示词建议失败: %s", e)
    return {"code": 200, "message": "success", "data": None}


@router.post("/batch-resolve")
async def batch_resolve(payload: dict, user=Depends(require_any_user)):
    """批量解决告警（需填写统一解决方法，并沉淀知识库）"""
    alert_ids = payload.get("alert_ids", [])
    resolution = payload.get("resolution", "")
    root_cause_type = payload.get("root_cause_type", "")
    if not alert_ids:
        return {"code": 400, "message": "alert_ids 不能为空", "data": None}
    if not resolution or not resolution.strip():
        return {"code": 400, "message": "请填写解决方法", "data": None}
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        result = await session.execute(select(Alert).where(Alert.id.in_(alert_ids)))
        all_alerts = list(result.scalars())
        alerts = [a for a in all_alerts if await can_access_alert(user, a, required="operate")]
        if all_alerts and not alerts:
            return {"code": 403, "message": "无权处理所选告警", "data": None}
        for a in alerts:
            a.status = "resolved"
            a.resolved_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            a.resolved_by = user.username if user else ""
            a.message = a.message + f"（人工解决：{resolution[:100]}）"
        await session.commit()
        # 去重故障类型，避免同类型多条告警重复沉淀
        fault_types = sorted({a.fault_type for a in alerts})

    # 批量人工解决 → 逐条发「已解决」通知（闭环，失败不影响解决结果）
    from app.services.notification_service import send_recovery_notification
    for a in alerts:
        try:
            await send_recovery_notification(a, title="已解决")
        except Exception as e:  # noqa: BLE001
            logger.warning("批量解决告警 %d 通知失败: %s", a.id, e)

    # 沉淀知识库（处理方式落到知识库，按故障类型各沉淀一条）
    from app.services import knowledge_service
    for ft in fault_types:
        try:
            full_root_cause = f"[{root_cause_type}] 批量人工处理" if root_cause_type else "批量人工处理"
            await knowledge_service.add_knowledge(ft, full_root_cause, resolution, tags=f"{ft},{root_cause_type}")
        except Exception as e:  # noqa: BLE001
            logger.warning("知识库沉淀失败: %s", e)
    # R13：未分类故障批量解决 → 按类型各触发一次（去重）
    try:
        from app.services.prompt_suggestion_trigger import maybe_generate
        seen = set()
        for a in alerts:
            if a.fault_type not in seen:
                seen.add(a.fault_type)
                asyncio.create_task(maybe_generate(a))
    except Exception as e:  # noqa: BLE001
        logger.debug("触发提示词建议失败: %s", e)
    return {"code": 200, "message": "success", "data": {"resolved": len(alerts)}}


@router.post("/{alert_id}/diagnose")
async def diagnose_alert(alert_id: int, user=Depends(require_any_user)):
    """触发 AI 诊断

    2026-11-23 老板反馈：服务启动失败只诊断出「探针问题」。原来这里只传告警基本信息，
    events/日志/退出码/探针/指标全为空 → 模型只能猜探针。现在按自动诊断同一口径采集
    容器退出证据（Last State/exitCode）、容器日志（含 --previous）、探针实测、指标趋势。
    """
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        if not await can_access_alert(user, a, required="operate"):
            return {"code": 403, "message": "无权诊断该告警", "data": None}
        # 2026-11-25：ReAct 需要 alert 对象（任务记忆/日志），先把属性拷出来避免 session 关闭后失效
        _alert_like = SimpleNamespace(
            id=a.id, cluster_id=a.cluster_id, namespace=a.namespace or "",
            resource_name=a.resource_name or "", resource_type=a.resource_type or "",
            deployment_name=a.deployment_name or "", fault_type=a.fault_type or "",
            severity=a.severity or "",
        )
        alert_data = {
            "alert_id": a.id, "cluster_name": str(a.cluster_id),
            "namespace": a.namespace, "resource_name": a.resource_name,
            "pod_name": a.resource_name if a.resource_type == "pod" else "",
            "node_name": a.resource_name if a.resource_type == "node" else "",
            "fault_type": a.fault_type, "severity": a.severity,
            "status_info": a.message,
        }
        cluster_id, namespace, resource_type = a.cluster_id, a.namespace, a.resource_type
        resource_name = a.resource_name
        _project_id = await diagnosis_quota.resolve_project_id(user, cluster_id=a.cluster_id)

    # 诊断配额（老板 2026-12-12：限制重诊频率与日额度，防 token 烧光）
    _allowed, _reason = await diagnosis_quota.check_and_consume(
        user, project_id=_project_id, alert_id=alert_id, kind="manual")
    if not _allowed:
        return {"code": 429, "message": _reason, "data": None}

    trace_id = generate_trace_id()
    diag_ctx: dict = {}
    if resource_type == "pod" and resource_name:
        first_error_line = None
        try:
            from app.services.termination_evidence import collect_pod_termination, first_error_line
            desc = await executor_client.acall(
                executor_client.execute_command, cluster_id, namespace, f"describe pod {resource_name}")
            recent_events = desc.get("output", "") if desc.get("success") else ""
            # 2026-11-23：Pod YAML 的 lastState.exitCode 最可靠，YAML 拿不到再回退 describe 文本
            term = await collect_pod_termination(cluster_id, namespace or "", resource_name)
            term_summary = term.get("summary") or ""
            if term_summary:
                alert_data["termination_evidence"] = term_summary
                diag_ctx["termination_evidence"] = term_summary
                recent_events = "【容器退出证据】\n" + term_summary + "\n\n" + recent_events
            if recent_events:
                alert_data["recent_events"] = recent_events[:4000]
        except Exception as e:  # noqa: BLE001
            logger.debug("手动诊断采集 describe/退出证据失败: %s", e)
        try:
            from app.utils.pod_logs import fetch_pod_logs
            logs_text = await fetch_pod_logs(cluster_id, namespace or "", resource_name)
            if logs_text:
                _err = first_error_line(logs_text) if first_error_line else ""
                alert_data["recent_logs"] = ((f"【首次异常】\n{_err}\n\n" if _err else "") + logs_text)[:4000]
        except Exception as e:  # noqa: BLE001
            logger.debug("手动诊断采集容器日志失败: %s", e)
        try:
            from app.services import diagnosis_metrics
            metrics_text = await diagnosis_metrics.alert_metrics_trend(
                cluster_id, resource_type, namespace or "", resource_name or "")
            if metrics_text:
                alert_data["metrics_trend"] = metrics_text
                diag_ctx["metrics_trend"] = metrics_text
        except Exception as e:  # noqa: BLE001
            logger.debug("手动诊断采集指标失败: %s", e)
        try:
            from app.services import probe_audit
            probe = await probe_audit.audit_pod(cluster_id, namespace or "", resource_name)
            if probe.get("text"):
                alert_data["probe_evidence"] = probe["text"]
                diag_ctx["probe_evidence"] = probe["text"]
        except Exception as e:  # noqa: BLE001
            logger.debug("手动诊断采集探针证据失败: %s", e)

    try:
        # 2026-11-25（老板反馈「改造完重新诊断结论还是不变」）：
        # 手动重新诊断原来走单次诊断——不问任何工具，只能拿已有日志猜；
        # 而 inspect_jar / get_workload_env 这些取证工具只在 ReAct 循环里可用。
        # 现在：能开 ReAct 就先跑 ReAct（带只读工具），失败才降级单次诊断。
        from app.services import agent_loop as _agent_loop
        diagnosis = None
        if _agent_loop.is_react_loop_enabled():
            try:
                diagnosis = await _agent_loop.diagnose_alert_react(
                    _alert_like, alert_data, diag_ctx,
                    severity=_alert_like.severity or "high", trace_id=trace_id)
                try:
                    from app.services import alert_auto_service as _aas
                    await _aas._persist_react_diagnosis(_alert_like, diagnosis, alert_data, diag_ctx)
                except Exception as _pe:  # noqa: BLE001
                    logger.debug("手动诊断 ReAct 结果落库失败: %s", _pe)
                logger.info("告警 %d 手动重新诊断完成（ReAct，%d 步，降级=%s）",
                            alert_id, len(diagnosis.get("tool_steps") or []),
                            diagnosis.get("degraded"))
            except Exception as _re:  # noqa: BLE001
                logger.warning("告警 %d 手动诊断 ReAct 失败，降级单次诊断: %s", alert_id, _re)
                diagnosis = None
        if diagnosis is None:
            diagnosis = await ai_client.diagnose(alert_id, alert_data, diag_ctx, trace_id)
    except Exception as e:  # noqa: BLE001
        return {"code": 500, "message": f"诊断失败: {e}", "data": None}

    # 审计
    await audit_service.create_audit_record(trace_id, ai_call_detail=str(diagnosis)[:500])
    # 用量流水（成本归集：谁、哪个项目、哪条告警）
    await diagnosis_quota.record_usage(
        user_id=getattr(user, "id", None), project_id=_project_id, alert_id=alert_id,
        kind="manual", scene="manual_diagnose", diagnosis=diagnosis)
    # 诊断结果广播给项目全体成员（老板 2026-12-12 流程：结果发给项目下所有用户）
    if _project_id:
        try:
            from app.services import notification_service as _ns
            _rc = diagnosis.get("root_cause") or diagnosis.get("analysis") or ""
            _sug = diagnosis.get("suggestions") or ""
            if isinstance(_sug, list):
                _sug = "；".join(str(x) for x in _sug[:3])
            await _ns.notify_project_members(
                _project_id,
                f"AI 诊断完成：{alert_data.get('fault_type') or ''} {alert_data.get('resource_name') or ''}".strip(),
                f"根因：{str(_rc)[:300]}\n建议：{str(_sug)[:500]}",
                kind="alert", link=f"/alerts/handling?alert={alert_id}",
            )
        except Exception as _ne:  # noqa: BLE001  广播失败不影响诊断
            logger.debug("诊断结果广播失败 alert=%s: %s", alert_id, _ne)
    # 重新诊断成功后清理旧失败记录（老板 2026-12-12：重诊后旧的失败诊断不保留）
    await _drop_superseded_diagnosis(alert_id)
    return {"code": 200, "message": "success", "data": diagnosis}


async def _drop_superseded_diagnosis(alert_id: int) -> None:
    """删除被本次重诊覆盖的失败记录 / 空结果占位。

    只删「失败」与「无结论」的历史行，成功诊断记录保留（复盘/评价需要）。
    """
    try:
        async with async_session() as session:
            await session.execute(delete(DiagnosisFailure).where(DiagnosisFailure.alert_id == alert_id))
            await session.execute(delete(AIDiagnosisResult).where(
                AIDiagnosisResult.alert_id == alert_id,
                AIDiagnosisResult.diagnosis_json == "",
            ))
            await session.commit()
    except Exception as e:  # noqa: BLE001  清理失败不影响诊断结果
        logger.warning("清理旧诊断记录失败 alert=%s: %s", alert_id, e)


@router.post("/{alert_id}/assign")
async def assign_alert(alert_id: int, payload: dict | None = None, user=Depends(require_any_user)):
    """认领告警：assignee 为空则认领给自己；传空字符串则取消认领"""
    payload = payload or {}
    assignee = payload.get("assignee", None)
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        if not await can_access_alert(user, a, required="operate"):
            return {"code": 403, "message": "无权认领该告警", "data": None}
        if assignee is None:
            assignee = user.username if user else ""
        a.assigned_to = assignee or ""
        a.assigned_at = datetime.now() if assignee else None
        await session.commit()
    return {"code": 200, "message": "success", "data": {"assigned_to": a.assigned_to}}


@router.post("/{alert_id}/ack")
async def ack_alert(alert_id: int, payload: dict | None = None, user=Depends(require_any_user)):
    """确认告警（已阅/已知悉）：acknowledged=true；body {acknowledged:false} 可取消"""
    payload = payload or {}
    acked = payload.get("acknowledged", True)
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        if not await can_access_alert(user, a, required="operate"):
            return {"code": 403, "message": "无权确认该告警", "data": None}
        a.acknowledged = bool(acked)
        a.acknowledged_by = (user.username if user else "") if acked else ""
        a.acknowledged_at = datetime.now() if acked else None
        await session.commit()
    return {"code": 200, "message": "success", "data": {"acknowledged": bool(a.acknowledged)}}


@router.get("/{alert_id}/comments")
async def list_alert_comments(alert_id: int, user=Depends(require_any_user)):
    """告警备注/协作记录"""
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if a and not await can_access_alert(user, a, required="read"):
            return {"code": 403, "message": "无权查看该告警备注", "data": None}
        result = await session.execute(
            select(AlertComment).where(AlertComment.alert_id == alert_id).order_by(AlertComment.id)
        )
        comments = list(result.scalars())
    return {"code": 200, "message": "success", "data": [
        {"id": c.id, "username": c.username, "content": c.content, "created_at": str(c.created_at)}
        for c in comments
    ]}


@router.post("/{alert_id}/comments")
async def add_alert_comment(alert_id: int, payload: dict, user=Depends(require_any_user)):
    """新增告警备注（协作记录）"""
    content = (payload.get("content") or "").strip()
    if not content:
        return {"code": 400, "message": "备注内容不能为空", "data": None}
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        if not await can_access_alert(user, a, required="operate"):
            return {"code": 403, "message": "无权评论该告警", "data": None}
        c = AlertComment(alert_id=alert_id, username=user.username if user else "", content=content[:2000])
        session.add(c)
        await session.commit()
        await session.refresh(c)
    return {"code": 200, "message": "success", "data": {"id": c.id}}


@router.post("/{alert_id}/auto-process")
async def auto_process_alert(alert_id: int, request: Request):
    """内部触发：告警写入后立即处理（知识库优先 → AI 诊断 → 修复 → 转人工）。

    由 k8s-executor watcher 在写入新告警后回调，避免等待后台 30s 轮询。
    异步执行不阻塞回调；保护：X-Internal-Token 必须等于内部令牌（与 ai-service 一致）。
    """
    token = request.headers.get("X-Internal-Token", "")
    if not token or not settings.internal_token or not hmac.compare_digest(str(token), str(settings.internal_token)):
        return {"code": 401, "message": "未认证", "data": None}
    from app.services.alert_auto_service import process_alert
    asyncio.create_task(process_alert(alert_id))
    return {"code": 200, "message": "success", "data": {"alert_id": alert_id, "triggered": True}}


@router.post("/{alert_id}/recovery-notify")
async def recovery_notify_alert(alert_id: int, request: Request):
    """内部触发：告警恢复后发送「已恢复」通知（由 k8s-executor watcher 在节点故障恢复关闭告警后回调）。

    保护：X-Internal-Token 必须等于内部令牌（与 auto-process 一致）。异步执行不阻塞回调。
    """
    token = request.headers.get("X-Internal-Token", "")
    if not token or not settings.internal_token or not hmac.compare_digest(str(token), str(settings.internal_token)):
        return {"code": 401, "message": "未认证", "data": None}
    from app.services.notification_service import send_recovery_notification
    # 外部（Go watcher）直接改库不会触发 api-server 的 ORM 缓存代次 → 此处显式递增，
    # 让仪表盘/大屏「活跃告警」在恢复时即时归零（SSE + 5s 轮询据此刷新）。
    from app.core.redis_client import bump_dashboard_generation
    await bump_dashboard_generation()
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
        if not a:
            return {"code": 404, "message": "告警不存在", "data": None}
        asyncio.create_task(send_recovery_notification(a))
    return {"code": 200, "message": "success", "data": {"alert_id": alert_id, "triggered": True}}


@router.get("/{alert_id}/diagnosis")
async def get_diagnosis(alert_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        result = await session.execute(
            select(AIDiagnosisResult).where(AIDiagnosisResult.alert_id == alert_id)
            .order_by(AIDiagnosisResult.id.desc())
        )
        d = result.scalars().first()
        a = await session.get(Alert, alert_id)
    if a is not None:
        from app.services.user_permission_service import can_access_alert
        if not await can_access_alert(user, a, required="read"):
            return {"code": 403, "message": "无权查看该告警诊断", "data": None}
    if not d:
        return {"code": 404, "message": "无诊断结果", "data": None}
    # 2026-11-26：诊断是否属于「上一轮故障」
    # 告警复发合并会复用同一行 alert 并重置 detected_at；此时最新诊断可能还是上一轮的，
    # 直接当本轮根因展示会误导（老板实测「新故障显示上一次的原因」）。前端据此标「已过期」。
    stale = False
    episode_start = getattr(a, "detected_at", None) if a else None
    if d.created_at and episode_start:
        stale = d.created_at < (episode_start - timedelta(seconds=120))
    # R68（2026-11-23）：解析 diagnosis_json 出七字段相关项（原因/证据/把握度/影响面），
    # 前端直接渲染，避免每个页面各自手写 JSON 解析；解析失败降级为原始字段。
    import json as _json
    data: dict = {}
    if d.diagnosis_json:
        try:
            data = _json.loads(d.diagnosis_json)
            if not isinstance(data, dict):
                data = {}
        except (ValueError, TypeError):
            data = {}
    refs = data.get("evidence_refs")
    if not isinstance(refs, list):
        refs = []
    # 2026-11-26（老板）：不能只给「诊断结果」，必须给「解决方法」。
    # 模型早就按要求输出了 suggestions_detail（立即止血/根因修复/验证/防复发）与 handling_advice，
    # 但接口只返回了拍平的 suggestions → 前端只能显示一句话。这里全部透出。
    sd = data.get("suggestions_detail")
    if not isinstance(sd, dict):
        sd = {}
    analysis = data.get("analysis") if isinstance(data.get("analysis"), dict) else {}
    return {"code": 200, "message": "success", "data": {
        "diagnosis_json": d.diagnosis_json, "confidence": d.confidence, "created_at": str(d.created_at),
        # 2026-11-26：把握度口径——basis=evidence（证据直接判定）/ model（模型自评）/ unknown（未评估，降级或证据不足）
        # 历史数据没有 basis：降级且 confidence=0 → unknown；否则有值当 model
        "confidence_basis": str(data.get("confidence_basis", "") or "") or (
            "unknown" if (data.get("degraded") and not (d.confidence or 0))
            else ("model" if d.confidence else "unknown")
        ),
        "degraded": bool(data.get("degraded")),
        # 2026-11-26：轮次标记（stale=True = 上一轮故障的诊断，本轮尚未重新诊断）
        "stale": stale, "episode_started_at": str(episode_start) if episode_start else "",
        # R68 七字段（诊断侧）
        "root_cause": str(data.get("root_cause", "") or "").strip(),
        "evidence_refs": [str(x).strip() for x in refs if str(x).strip()],
        "impact": data.get("impact"),
        "root_cause_layer": str(data.get("root_cause_layer", "") or "").strip(),
        "root_cause_chain": data.get("root_cause_chain") if isinstance(data.get("root_cause_chain"), dict) else {},
        "risk_level": str(data.get("risk_level", "") or "").strip(),
        "suggestions": data.get("suggestions", []),
        # 解决方法（结构化）
        "suggestions_detail": {
            "immediate": sd.get("immediate") or [],
            "root_fix": sd.get("root_fix") or [],
            "verification": sd.get("verification") or [],
            "prevention": sd.get("prevention") or [],
        },
        "handling_advice": str(data.get("handling_advice", "") or "").strip(),
        "eliminated": analysis.get("eliminated") or [],
        "evidence_gaps": analysis.get("evidence_gaps") or [],
    }}


@router.get("/{alert_id}/describe")
async def get_alert_describe(alert_id: int, user=Depends(require_any_user)):
    """查询 Pod 容器信息（describe events，容器故障查看用）"""
    async with async_session() as session:
        a = await session.get(Alert, alert_id)
    if not a or a.resource_type != "pod":
        return {"code": 400, "message": "仅容器故障支持查看容器信息", "data": None}
    from app.services.user_permission_service import can_access_alert
    if not await can_access_alert(user, a, required="read"):
        return {"code": 403, "message": "无权查看该告警容器信息", "data": None}
    result = await executor_client.acall(executor_client.execute_command, a.cluster_id, a.namespace, f"describe pod {a.resource_name}")
    return {"code": 200, "message": "success", "data": {
        "describe": result.get("output", "") if result.get("success") else "",
    }}
