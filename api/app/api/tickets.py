# -*- coding: utf-8 -*-
"""工单 API（N1 平台内部工单）"""
import hmac

from fastapi import APIRouter, Depends, Header

from app.core.config import settings
from app.core.database import async_session
from app.middleware.permission import require_admin, require_any_user, require_operator
from app.models import Alert, Approval, Ticket
from app.services import approval_engine_service, ticket_service

router = APIRouter(prefix="/api/v1/tickets")


async def _can_read_approval(user, approval: Approval) -> bool:
    """审批单可见性（转单场景，口径与审批列表一致）：

    - admin 全放行；
    - 有 project_id：须在该项目内有 read 及以上角色（非成员即无权）；
    - 无 project_id：仅申请人本人或 admin（否则无法判断归属，fail-closed）。
    """
    if getattr(user, "role", None) == "admin":
        return True
    username = getattr(user, "username", "") or ""
    if approval.project_id is not None:
        from app.services.user_permission_service import get_project_role
        return (await get_project_role(user, int(approval.project_id))) is not None
    return bool(username) and approval.requested_by == username


@router.get("")
async def list_tickets(status: str | None = None, priority: str | None = None,
                       source: str | None = None, cluster_id: int | None = None,
                       env_tag: str | None = None,
                       keyword: str | None = None,
                       created_after: str | None = None, created_before: str | None = None,
                       unassigned: int | None = None,
                       page: int = 1, page_size: int = 20, user=Depends(require_any_user)):
    """工单列表：分页 + 状态/优先级/来源/集群筛选 + 关键词搜索 + 创建时间范围 + 可见范围收敛"""
    filters = {
        "status": status,
        "priority": priority,
        "source": source,
        "cluster_id": cluster_id,
        "env_tag": env_tag,
        "keyword": keyword,
        "created_after": created_after,
        "created_before": created_before,
        "unassigned": unassigned,
    }
    data = await ticket_service.list_tickets(filters, page, page_size, user)
    return {"code": 200, "message": "success", "data": data}


@router.get("/stats")
async def get_ticket_stats(year: int | None = None, user=Depends(require_any_user)):
    """工单统计（按自然年，默认今年）：该年工单按状态分布"""
    data = await ticket_service.ticket_stats(user, year)
    return {"code": 200, "message": "success", "data": data}


@router.post("")
async def create_ticket(payload: dict, idempotency_key: str = Header("", alias="Idempotency-Key"),
                       user=Depends(require_any_user)):
    """手动建单（支持 Idempotency-Key：重复请求返回首次结果）"""
    from app.services import idempotency_service
    key = idempotency_service.normalize_key(idempotency_key)
    if key:
        got = await idempotency_service.begin("ticket", key)
        if got["state"] == "replay":
            return {"code": 200, "message": "success", "data": got["response"]}
        if got["state"] == "in_progress":
            return {"code": 409, "message": "相同请求正在处理中", "data": None}
    try:
        r = await ticket_service.create_ticket(payload, user)
        if not r.get("ok"):
            if key:
                await idempotency_service.fail("ticket", key)
            return {"code": 400, "message": r.get("reason", "建单失败"), "data": None}
        t = r["ticket"]
        data = {"id": t.id, "ticket_no": t.ticket_no, "status": t.status}
        if key:
            await idempotency_service.complete("ticket", key, data)
        return {"code": 200, "message": "success", "data": data}
    except Exception:
        if key:
            await idempotency_service.fail("ticket", key)
        raise


@router.post("/from-alert/{alert_id}")
async def create_from_alert(alert_id: int, user=Depends(require_any_user)):
    """告警转工单（不改动告警状态）"""
    from app.services.user_permission_service import can_access_alert
    async with async_session() as session:
        alert = await session.get(Alert, alert_id)
    if not alert:
        return {"code": 404, "message": "告警不存在", "data": None}
    if not await can_access_alert(user, alert, required="read"):
        return {"code": 403, "message": "无权访问该告警，不能转单", "data": None}
    r = await ticket_service.create_from_alert(alert_id, user)
    if not r.get("ok"):
        return {"code": 400, "message": r.get("reason", "转单失败"), "data": None}
    t = r["ticket"]
    return {"code": 200, "message": "success",
            "data": {"id": t.id, "ticket_no": t.ticket_no, "status": t.status, "existed": bool(r.get("existed"))}}


@router.post("/from-approval/{approval_id}")
async def create_from_approval(approval_id: int, user=Depends(require_any_user)):
    """审批转工单（不改动审批状态）"""
    async with async_session() as session:
        approval = await session.get(Approval, approval_id)
    if not approval:
        return {"code": 404, "message": "审批单不存在", "data": None}
    if not await _can_read_approval(user, approval):
        return {"code": 403, "message": "无权访问该审批单，不能转单", "data": None}
    r = await ticket_service.create_from_approval(approval_id, user)
    if not r.get("ok"):
        return {"code": 400, "message": r.get("reason", "转单失败"), "data": None}
    t = r["ticket"]
    return {"code": 200, "message": "success",
            "data": {"id": t.id, "ticket_no": t.ticket_no, "status": t.status, "existed": bool(r.get("existed"))}}


@router.post("/{ticket_id}/request-approval")
async def request_ticket_approval(ticket_id: int, payload: dict, user=Depends(require_any_user)):
    """F2：工单发起审批（biz_type=ticket），并发后工单置 pending_approval。"""
    async with async_session() as session:
        ticket = await session.get(Ticket, ticket_id)
    if not ticket:
        return {"code": 404, "message": "工单不存在", "data": None}
    if not await ticket_service._check_can_operate(ticket, user):
        return {"code": 403, "message": "无权操作该工单", "data": None}
    if ticket.status in ("resolved", "closed", "rejected"):
        return {"code": 400, "message": f"工单状态 {ticket.status} 不允许发起审批", "data": None}
    result = await approval_engine_service.create_generic(
        biz_type="ticket", biz_id=ticket_id,
        project_id=payload.get("project_id"),
        target=payload.get("target") or {"ticket_id": ticket_id},
        action=payload.get("action") or "ticket_approve",
        params={"ticket_id": ticket_id},
        risk=payload.get("risk") or "medium",
        user=user, comment=payload.get("comment") or "",
    )
    if not result.get("ok"):
        return {"code": result.get("code", 400), "message": result.get("message", "发起审批失败"), "data": None}
    async with async_session() as session:
        ticket = await session.get(Ticket, ticket_id)
        ticket.status = "pending_approval"
        await session.commit()
    return {"code": 200, "message": "success", "data": result}


@router.get("/{ticket_id}/approvals")
async def list_ticket_approvals(ticket_id: int, user=Depends(require_any_user)):
    """工单关联的审批单（biz_type=ticket）。"""
    from sqlalchemy import select
    async with async_session() as session:
        ticket = await session.get(Ticket, ticket_id)
        if ticket and not await ticket_service._check_visible(ticket, user):
            return {"code": 403, "message": "无权限访问该工单", "data": None}
        rows = list((await session.execute(
            select(Approval).where(Approval.biz_type == "ticket", Approval.biz_id == ticket_id)
            .order_by(Approval.id.desc())
        )).scalars())
    return {"code": 200, "message": "success", "data": [
        {"id": a.id, "status": a.status, "action": a.action, "risk": a.risk,
         "requested_by": a.requested_by, "created_at": str(a.created_at),
         "decided_at": a.decided_at or "", "result": a.result or ""}
        for a in rows
    ]}


@router.post("/{ticket_id}/approval-callback")
async def ticket_approval_callback(ticket_id: int, payload: dict,
                                   x_internal_token: str | None = Header(None)):
    """内部：审批引擎回调回写工单状态（X-Internal-Token）。"""
    # 只认 INTERNAL_TOKEN，不再回退 JWT 密钥（JWT 泄露不应等于内部服务失守）
    token = settings.INTERNAL_TOKEN
    if not token:
        return {"code": 503, "message": "内部令牌未配置", "data": None}
    if not x_internal_token or not hmac.compare_digest(str(x_internal_token), str(token)):
        return {"code": 401, "message": "未认证", "data": None}
    mapping = {"pending": "pending_approval", "approved": "in_progress",
               "rejected": "rejected", "cancelled": "open"}
    target = mapping.get(payload.get("status", ""))
    if not target:
        return {"code": 400, "message": "status 非法", "data": None}
    async with async_session() as session:
        ticket = await session.get(Ticket, ticket_id)
        if not ticket:
            return {"code": 404, "message": "工单不存在", "data": None}
        ticket.status = target
        await session.commit()
    return {"code": 200, "message": "success", "data": {"status": target}}


@router.get("/{ticket_id}")
async def get_ticket(ticket_id: int, user=Depends(require_any_user)):
    """工单详情（含留言列表）"""
    data = await ticket_service.get_ticket(ticket_id, user)
    if data is None:
        return {"code": 404, "message": "工单不存在", "data": None}
    if data.get("forbidden"):
        return {"code": 403, "message": "无权限访问该工单", "data": None}
    return {"code": 200, "message": "success", "data": data}


@router.patch("/{ticket_id}")
async def update_ticket(ticket_id: int, payload: dict, user=Depends(require_any_user)):
    """更新工单：状态流转 / 优先级 / 标题 / 描述"""
    r = await ticket_service.update_ticket(ticket_id, payload, user)
    if not r.get("ok"):
        code = 403 if r.get("forbidden") else 400
        return {"code": code, "message": r.get("reason", "更新失败"), "data": None}
    t = r["ticket"]
    return {"code": 200, "message": "success", "data": ticket_service._serialize_ticket(t)}


@router.post("/{ticket_id}/assign")
async def assign_ticket(ticket_id: int, payload: dict, user=Depends(require_any_user)):
    """指派处理人（assignee_id 为 0/null 表示取消指派）"""
    assignee_id = payload.get("assignee_id")
    r = await ticket_service.assign_ticket(ticket_id, assignee_id, user)
    if not r.get("ok"):
        code = 403 if r.get("forbidden") else 400
        return {"code": code, "message": r.get("reason", "指派失败"), "data": None}
    t = r["ticket"]
    return {"code": 200, "message": "success", "data": ticket_service._serialize_ticket(t)}


@router.get("/{ticket_id}/comments")
async def list_comments(ticket_id: int, user=Depends(require_any_user)):
    """工单留言/流转记录"""
    data = await ticket_service.get_ticket(ticket_id, user)
    if data is None:
        return {"code": 404, "message": "工单不存在", "data": None}
    if data.get("forbidden"):
        return {"code": 403, "message": "无权限访问该工单", "data": None}
    return {"code": 200, "message": "success", "data": data.get("comments", [])}


@router.post("/{ticket_id}/comments")
async def add_comment(ticket_id: int, payload: dict, user=Depends(require_any_user)):
    """新增留言"""
    r = await ticket_service.add_comment(ticket_id, payload.get("content", ""), user)
    if not r.get("ok"):
        code = 403 if r.get("forbidden") else 400
        return {"code": code, "message": r.get("reason", "留言失败"), "data": None}
    return {"code": 200, "message": "success", "data": ticket_service._serialize_comment(r["comment"])}


@router.delete("/{ticket_id}")
async def delete_ticket(ticket_id: int, user=Depends(require_admin)):
    """删除工单（仅 admin）+ 连带删除留言；不影响关联告警/审批状态"""
    r = await ticket_service.delete_ticket(ticket_id, user)
    if not r.get("ok"):
        return {"code": 403 if "管理员" in r.get("reason", "") else 404, "message": r.get("reason", "删除失败"), "data": None}
    return {"code": 200, "message": "success", "data": {"id": r["id"]}}
