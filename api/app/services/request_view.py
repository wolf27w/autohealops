# -*- coding: utf-8 -*-
"""统一待办只读视图（A2 第一步，2026-12-12）

目标：不动表，先把「一个地方看全部待办」验证出来。
数据源（只读聚合）：
- Ticket（系统工单）
- Approval（审批单，排除 manual_assist）
- DbApprovalRequest（数据库审核单）

口径：
- 每个来源取最近 per_source 条，内存合并排序后分页（第一步的已知限制；
  确认体验后再换 SQL UNION 视图）。
- 可见性：admin 全量；非 admin 按项目/数据库范围收敛。
"""
import json
from datetime import datetime

from sqlalchemy import or_, select

from app.core.database import async_session
from app.core.logging import get_logger
from app.models import Approval, DbApprovalRequest

logger = get_logger(__name__)

KIND_LABEL = {"ticket": "系统工单", "approval": "审批单", "db_approval": "数据库审核"}

STATUS_LABEL = {
    # ticket
    "open": "待受理", "pending_approval": "待审批", "in_progress": "处理中",
    "processing": "处理中", "resolved": "已解决", "closed": "已关闭",
    # approval
    "pending": "待审批", "approved": "已通过", "rejected": "已拒绝", "cancelled": "已取消",
    "executing": "执行中", "executed": "已执行", "failed": "执行失败", "timeout": "已超时",
    # db approval
    "executed_db": "已执行",
}

PENDING_STATUSES = {"open", "pending_approval", "processing", "in_progress", "pending", "approved", "executing"}


def _status_label(status: str) -> str:
    return STATUS_LABEL.get(status or "", status or "-")


def norm_ticket(t: dict) -> dict:
    return {
        "id": t.get("id"),
        "kind": "ticket",
        "kind_label": KIND_LABEL["ticket"],
        "code": t.get("ticket_no") or f"TK-{t.get('id')}",
        "title": t.get("title") or "",
        "status": t.get("status") or "",
        "status_label": _status_label(t.get("status") or ""),
        "project_id": None,
        "actor": t.get("creator_name") or "",
        "assignee": t.get("assignee_name") or "",
        "created_at": t.get("created_at") or "",
        "link": f"/tickets?id={t.get('id')}",
    }


def norm_approval(a: Approval) -> dict:
    action = (a.action or "").strip()
    return {
        "id": a.id,
        "kind": "approval",
        "kind_label": KIND_LABEL["approval"],
        "code": f"AP-{a.id}",
        "title": action or (a.biz_type or "审批单"),
        "status": a.status or "",
        "status_label": _status_label(a.status or ""),
        "project_id": a.project_id,
        "actor": a.requested_by or "",
        "assignee": "",
        "created_at": str(a.created_at) if a.created_at else "",
        "link": f"/approvals?tab=center&id={a.id}",
    }


def norm_db_approval(r: DbApprovalRequest) -> dict:
    return {
        "id": r.id,
        "kind": "db_approval",
        "kind_label": KIND_LABEL["db_approval"],
        "code": f"DB-{r.id}",
        "title": f"{r.kind} @ {r.conn_name or r.conn_id}",
        "status": r.status or "",
        "status_label": _status_label("executed_db" if r.status == "executed" else (r.status or "")),
        "project_id": None,
        "actor": r.requested_by or "",
        "assignee": "",
        "created_at": str(r.requested_at) if r.requested_at else "",
        "link": f"/resources/databases?approval={r.id}",
    }


async def list_requests(user, *, kind: str = "", status: str = "", project_id: int | None = None,
                        keyword: str = "", page: int = 1, page_size: int = 20,
                        per_source: int = 200) -> dict:
    from app.services import ticket_service
    from app.services.scope_service import visible_scope

    scope = await visible_scope(user)
    items: list[dict] = []

    if kind in ("", "ticket"):
        try:
            data = await ticket_service.list_tickets({}, 1, per_source, user)
            items.extend(norm_ticket(t) for t in (data.get("items") or []))
        except Exception as e:  # noqa: BLE001
            logger.warning("聚合工单失败: %s", e)

    if kind in ("", "approval"):
        try:
            async with async_session() as session:
                q = select(Approval).where(Approval.kind != "manual_assist")
                if not scope.is_admin:
                    conds = []
                    if scope.project_ids:
                        conds.append(Approval.project_id.in_(sorted(scope.project_ids)))
                    conds.append(Approval.requested_by == (getattr(user, "username", "") or ""))
                    q = q.where(or_(*conds))
                q = q.order_by(Approval.id.desc()).limit(per_source)
                items.extend(norm_approval(a) for a in (await session.execute(q)).scalars())
        except Exception as e:  # noqa: BLE001
            logger.warning("聚合审批单失败: %s", e)

    if kind in ("", "db_approval"):
        try:
            async with async_session() as session:
                q = select(DbApprovalRequest)
                if not scope.is_admin:
                    if not scope.db_ids:
                        q = q.where(DbApprovalRequest.id == -1)
                    else:
                        q = q.where(DbApprovalRequest.conn_id.in_(sorted(scope.db_ids)))
                q = q.order_by(DbApprovalRequest.id.desc()).limit(per_source)
                items.extend(norm_db_approval(r) for r in (await session.execute(q)).scalars())
        except Exception as e:  # noqa: BLE001
            logger.warning("聚合数据库审核单失败: %s", e)

    # 过滤
    if status:
        items = [x for x in items if x["status"] == status]
    if project_id is not None:
        items = [x for x in items if x.get("project_id") == int(project_id)]
    kw = (keyword or "").strip().lower()
    if kw:
        items = [x for x in items if kw in (x["title"] or "").lower() or kw in (x["code"] or "").lower()]

    # 排序 + 分页
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    total = len(items)
    page = max(1, int(page or 1))
    page_size = min(max(1, int(page_size or 20)), 200)
    start = (page - 1) * page_size
    page_items = items[start:start + page_size]

    counts = {
        "all": total,
        "ticket": sum(1 for x in items if x["kind"] == "ticket"),
        "approval": sum(1 for x in items if x["kind"] == "approval"),
        "db_approval": sum(1 for x in items if x["kind"] == "db_approval"),
        "pending": sum(1 for x in items if x["status"] in PENDING_STATUSES),
    }
    return {"items": page_items, "total": total, "counts": counts}
