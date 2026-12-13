# -*- coding: utf-8 -*-
"""C3 跨域时间线：按对象聚合 告警→诊断→审批→执行→工单（+ 主机审计/会话）。

复用 trace_service 的轨迹组装（trace_id = alert-<id>），不新增表。
"""
import json

from sqlalchemy import select

from app.core.database import async_session
from app.models import (
    Alert, Approval, Application, Cluster, DBConnection, Host, HostCommandAudit, HostSession, Ticket,
)
from app.services import trace_service
from app.services.application_service import parse_target
from app.services.user_permission_service import (
    check_cluster_permission, check_db_permission, check_permission,
)

OBJECT_TYPES = ("alert", "ticket", "approval", "application", "host", "db", "cluster")


def _event(ts, etype: str, title: str, actor: str = "", result: str = "",
           link: str = "", trace_id: str = "") -> dict:
    return {"ts": str(ts) if ts else "", "type": etype, "title": title, "actor": actor,
            "result": result, "link": link, "trace_id": trace_id}


async def build_timeline(object_type: str, object_id: int, user, trace_id: str = "",
                         limit: int = 200) -> dict | None:
    """返回 {"object_type","object_id","events":[...]}；无权限返回 None。"""
    if object_type not in OBJECT_TYPES:
        return None
    alert_ids: list[int] = []

    async with async_session() as session:
        if object_type == "alert":
            alert = await session.get(Alert, object_id)
            if not alert:
                return None
            if alert.cluster_id and not await check_cluster_permission(user, alert.cluster_id):
                return None
            alert_ids = [alert.id]
        elif object_type == "ticket":
            ticket = await session.get(Ticket, object_id)
            if not ticket:
                return None
            if not await _can_view_ticket(ticket, user):
                return None
            if ticket.alert_id:
                alert_ids = [ticket.alert_id]
        elif object_type == "approval":
            approval = await session.get(Approval, object_id)
            if not approval:
                return None
            if not await _can_view_approval(approval, user):
                return None
            if approval.alert_id:
                alert_ids = [approval.alert_id]
            elif approval.biz_type == "ticket" and approval.biz_id:
                ticket = await session.get(Ticket, approval.biz_id)
                if ticket and ticket.alert_id:
                    alert_ids = [ticket.alert_id]
        elif object_type == "application":
            app = await session.get(Application, object_id)
            if not app:
                return None
            if not await check_permission(user, app.project_id, "app", app.id, "read"):
                return None
            target = parse_target(app.target_json)
            if app.runtime_type == "k8s" and target.get("cluster_id"):
                alert_ids = await _alert_ids_for_k8s(
                    session, int(target["cluster_id"]), str(target.get("namespace") or ""),
                    str(target.get("name") or ""), limit,
                )
        elif object_type == "host":
            host = await session.get(Host, object_id)
            if not host:
                return None
            from app.services import host_group_service as hgs
            if not await hgs.host_access(user, host, "view"):
                return None
            rows = (await session.execute(
                select(Alert.id).where(Alert.resource_type == "host", Alert.resource_name == host.name)
                .order_by(Alert.id.desc()).limit(limit)
            )).all()
            alert_ids = [r[0] for r in rows]
        elif object_type == "db":
            conn = await session.get(DBConnection, object_id)
            if not conn:
                return None
            if not await check_db_permission(user, conn.id):
                return None
            rows = (await session.execute(
                select(Alert.id).where(Alert.resource_type == "db", Alert.resource_name == conn.name)
                .order_by(Alert.id.desc()).limit(limit)
            )).all()
            alert_ids = [r[0] for r in rows]
        elif object_type == "cluster":
            cluster = await session.get(Cluster, object_id)
            if not cluster:
                return None
            if not await check_cluster_permission(user, cluster.id):
                return None
            rows = (await session.execute(
                select(Alert.id).where(Alert.cluster_id == cluster.id)
                .order_by(Alert.id.desc()).limit(limit)
            )).all()
            alert_ids = [r[0] for r in rows]

    if trace_id.startswith("alert-"):
        try:
            alert_ids = [int(trace_id[len("alert-"):])]
        except ValueError:
            pass

    events: list[dict] = []
    for alert_id in alert_ids[:20]:
        trace = await trace_service.get_trace(f"alert-{alert_id}", user=user)
        if not trace:
            continue
        for step in trace.get("steps", []):
            events.append(_event(
                step.get("ts"), step.get("kind") or "step", step.get("title") or "",
                actor="", result=(step.get("result_summary") or step.get("status") or "")[:500],
                link=f"/api/v1/agent-traces/alert-{alert_id}", trace_id=f"alert-{alert_id}",
            ))

    if object_type == "host":
        events.extend(await _host_events(object_id))
    if object_type == "db":
        events.extend(await _db_events(object_id))

    events.sort(key=lambda e: e["ts"] or "")
    return {"object_type": object_type, "object_id": object_id, "events": events[:limit]}


async def _alert_ids_for_k8s(session, cluster_id: int, namespace: str, name: str,
                             limit: int) -> list[int]:
    query = select(Alert.id).where(Alert.cluster_id == cluster_id)
    if namespace:
        query = query.where(Alert.namespace == namespace)
    if name:
        query = query.where(Alert.resource_name == name)
    rows = (await session.execute(query.order_by(Alert.id.desc()).limit(limit))).all()
    return [r[0] for r in rows]


async def _host_events(host_id: int) -> list[dict]:
    events: list[dict] = []
    async with async_session() as session:
        audits = list((await session.execute(
            select(HostCommandAudit).where(HostCommandAudit.host_id == host_id)
            .order_by(HostCommandAudit.id.desc()).limit(50)
        )).scalars())
        sessions = list((await session.execute(
            select(HostSession).where(HostSession.host_id == host_id)
            .order_by(HostSession.id.desc()).limit(20)
        )).scalars())
    for a in audits:
        events.append(_event(a.created_at, "host_command",
                             f"{a.action}: {a.command[:120]}", actor=a.username,
                             result=a.reason or a.risk,
                             link=f"/api/v1/host-audits/{a.id}" if hasattr(a, "id") else ""))
    for s in sessions:
        events.append(_event(s.started_at, "host_session",
                             f"远程会话 {s.status}", actor=s.username,
                             result=f"{s.duration_sec}s",
                             link=f"/api/v1/host-sessions/{s.id}"))
    return events


async def _db_events(db_id: int) -> list[dict]:
    # 预留：慢 SQL / 诊断报告接入（当前由告警链路覆盖）
    return []


async def _can_view_ticket(ticket: Ticket, user) -> bool:
    if user.role == "admin":
        return True
    try:
        from app.services import ticket_service
        return await ticket_service._check_visible(ticket, user)
    except Exception:  # noqa: BLE001
        return False


async def _can_view_approval(approval: Approval, user) -> bool:
    if user.role == "admin":
        return True
    if approval.requested_by and approval.requested_by == user.username:
        return True
    try:
        approvers = json.loads(approval.approvers or "[]")
    except (TypeError, ValueError):
        approvers = []
    if user.username in approvers:
        return True
    if approval.project_id:
        from app.services.scope_service import project_ids_of, visible_scope
        projects = project_ids_of(await visible_scope(user))
        if projects is None or approval.project_id in projects:
            return True
    return False
