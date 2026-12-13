# -*- coding: utf-8 -*-
"""审批流程 API"""
import json

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select

from app.core.database import async_session
from app.middleware.permission import require_admin, require_any_user, require_operator
from app.models import Alert, Approval, RepairPlan, User
from app.services import approval_engine_service, approval_service, system_setting_service
from app.services.decision_engine import evaluate_plan

router = APIRouter(prefix="/api/v1/approvals")


async def _can_view_approval(user, a: Approval, vis_pids: list[int] | None, alert: Alert | None = None) -> bool:
    """校验用户是否可查看该审批单：admin 全量；非 admin 限所属项目 / 本人发起 / 本人审批 / 可见告警。"""
    if getattr(user, "role", None) == "admin":
        return True
    username = getattr(user, "username", "") or ""
    if a.requested_by and a.requested_by == username:
        return True
    try:
        approvers = json.loads(a.approvers or "[]")
        if isinstance(approvers, list) and username in approvers:
            return True
    except (TypeError, ValueError):
        pass
    if a.project_id is not None:
        return vis_pids is None or int(a.project_id) in vis_pids
    if alert is not None:
        from app.services.user_permission_service import can_access_alert
        return await can_access_alert(user, alert, required="read")
    return False


async def _can_decide_approval(user, a: Approval) -> bool:
    """当前用户是否可审批该单（仅作前端按钮显隐提示，最终以 /decide 为准）。

    复用审批引擎的判定：admin 全放行；其余须「未处理 + 非本人申请 +
    approvers 包含该用户 + 当前节点 receiver 命中」，直接调用
    approval_service._check_approver_permission，不另写规则。
    """
    if getattr(user, "role", None) == "admin":
        return True
    username = getattr(user, "username", "") or ""
    if not username or a.status != "pending":
        return False
    if a.requested_by and a.requested_by == username:
        return False
    try:
        approvers = json.loads(a.approvers or "[]")
    except (TypeError, ValueError):
        approvers = []
    if not isinstance(approvers, list) or username not in approvers:
        return False  # 与 _check_approver_permission 同口径，先挡掉避免无谓日志
    try:
        is_mgr = await approval_service._is_admin_or_project_manager(user, a.project_id)
        return approval_service._check_approver_permission(a, username, is_admin=is_mgr) is None
    except Exception:  # noqa: BLE001
        return False


def _approval_target(a: Approval):
    """读取 target_json：兼容 {target,params} 包装与裸 target。"""
    try:
        data = json.loads(a.target_json or "{}")
    except (TypeError, ValueError):
        return None
    if isinstance(data, dict) and isinstance(data.get("target"), dict):
        return data["target"]
    return data or None


@router.post("")
async def create_approval(payload: dict, idempotency_key: str = Header("", alias="Idempotency-Key"),
                         user=Depends(require_any_user)):
    """创建审批。

    - 传 `biz_type`（且无 plan_id）：走统一审批引擎（A2）
    - 其余：保持旧行为，按 plan_id 评估决策级别（告警修复审批）
    - 支持 Idempotency-Key：同 key 重复创建直接返回首次结果
    """
    from app.services import idempotency_service
    key = idempotency_service.normalize_key(idempotency_key)
    if key:
        got = await idempotency_service.begin("approval", key)
        if got["state"] == "replay":
            return {"code": 200, "message": "success", "data": got["response"]}
        if got["state"] == "in_progress":
            return {"code": 409, "message": "相同请求正在处理中", "data": None}
    if payload.get("biz_type") and not payload.get("plan_id"):
        result = await approval_engine_service.create_generic(
            biz_type=payload.get("biz_type"),
            biz_id=payload.get("biz_id"),
            project_id=payload.get("project_id"),
            target=payload.get("target") or {},
            action=payload.get("action") or "",
            params=payload.get("params") or {},
            risk=payload.get("risk") or "medium",
            user=user,
            comment=payload.get("comment") or "",
        )
        if not result.get("ok"):
            if key:
                await idempotency_service.fail("approval", key)
            return {"code": result.get("code", 400),
                    "message": result.get("message", "创建失败"), "data": None}
        if key:
            await idempotency_service.complete("approval", key, result)
        return {"code": 200, "message": "success", "data": result}
    plan_id = payload.get("plan_id", 0)
    decision = await evaluate_plan(plan_id)
    level_map = {"auto": 0, "auto_with_log": 1, "auto_with_confirm": 2,
                 "approval_1": 3, "approval_1_with_escalation": 4, "approval_2": 5}
    level = level_map.get(decision["decision"], 0)
    if level < 3:
        if key:
            await idempotency_service.fail("approval", key)
        return {"code": 400, "message": f"该计划无需审批（决策级别：{decision['decision']}）", "data": None}
    approval_id = await approval_service.create_approval(plan_id, level, user)
    data = {"approval_id": approval_id}
    if key:
        await idempotency_service.complete("approval", key, data)
    return {"code": 200, "message": "success", "data": data}


@router.get("")
async def list_approvals(status: str | None = None, biz_type: str | None = None,
                         project_id: int | None = None,
                         page: int = 1, page_size: int = 20, user=Depends(require_any_user)):
    """审批列表：同一 pod（资源名+命名空间）去重（保留最新一张）+ 分页

    status 可选值：pending / approved / rejected / cancelled / ...；
    特殊值 handled = 所有非 pending（已处理，保留兼容返回，前端不再使用）。

    口径（D4/H7）：审批列表只展示「风险审批」类单据；manual_assist（人工协助）已改为
    生成工单，不再作为审批单展示（存量数据由 scripts/migrate_manual_assist.py 迁移归档）。
    """
    if page < 1:
        page = 1
    if page_size < 1:
        page_size = 20
    if page_size > 1000:
        page_size = 1000  # 上限放宽：待审批列表前端做服务端分页，不再静默截断成 20
    async with async_session() as session:
        query = select(Approval).order_by(Approval.id.desc())
        # D4/H7：人工协助单不再作为审批展示（统一排除，保证统计数字口径一致）
        query = query.where(Approval.kind != "manual_assist")
        if biz_type:
            query = query.where(Approval.biz_type == biz_type)
        if project_id:
            query = query.where(Approval.project_id == project_id)
        if status == "handled":
            query = query.where(Approval.status != "pending")
        elif status:
            query = query.where(Approval.status == status)
        approvals = list((await session.execute(query)).scalars())
        # 关联告警信息（审核列表展示：故障类型/资源/namespace/严重度）
        alert_ids = [a.alert_id for a in approvals if a.alert_id]
        alert_map = {}
        if alert_ids:
            aresult = await session.execute(select(Alert).where(Alert.id.in_(alert_ids)))
            alert_map = {x.id: x for x in aresult.scalars()}

    # 非 admin 按项目/本人/可见告警收敛可见范围，防横向越权
    vis_pids = None
    if getattr(user, "role", None) != "admin":
        from app.services.scope_service import project_ids_of, visible_scope
        vis_pids = project_ids_of(await visible_scope(user))
        if project_id is not None and (vis_pids is not None and int(project_id) not in vis_pids):
            return {"code": 200, "message": "success", "data": {"items": [], "total": 0, "page": page, "page_size": page_size}}

    # 同一 pod（命名空间 + 资源名）去重，保留最新一张（id desc 首个即最新）
    seen: set = set()
    deduped: list[Approval] = []
    for a in approvals:
        al = alert_map.get(a.alert_id)
        if not await _can_view_approval(user, a, vis_pids, al):
            continue
        ns = al.namespace if al else ""
        res = al.resource_name if al else ""
        key = (ns, res) if (ns or res) else ("alert", a.alert_id or a.id)
        if key in seen:
            continue
        seen.add(key)
        deduped.append(a)

    total = len(deduped)
    start = (page - 1) * page_size
    page_items = deduped[start:start + page_size]
    decide_flags = {a.id: await _can_decide_approval(user, a) for a in page_items}
    items = [
        {"id": a.id, "plan_id": a.plan_id, "alert_id": a.alert_id, "kind": a.kind,
         "biz_type": a.biz_type, "biz_id": a.biz_id, "project_id": a.project_id,
         "action": a.action, "risk": a.risk, "requested_by": a.requested_by,
         "required_level": a.required_level, "status": a.status,
         "approved_by": a.approved_by, "execute_mode": a.execute_mode,
         "scheduled_at": str(a.scheduled_at) if a.scheduled_at else "",
         "created_at": str(a.created_at), "decided_at": a.decided_at,
         "alert_fault_type": alert_map[a.alert_id].fault_type if a.alert_id in alert_map else "",
         "alert_resource": alert_map[a.alert_id].resource_name if a.alert_id in alert_map else "",
         "alert_namespace": alert_map[a.alert_id].namespace if a.alert_id in alert_map else "",
         "alert_severity": alert_map[a.alert_id].severity if a.alert_id in alert_map else "",
         "can_decide": decide_flags.get(a.id, False)}
        for a in page_items
    ]
    return {"code": 200, "message": "success", "data": {"items": items, "total": total, "page": page, "page_size": page_size}}


DEFAULT_COMMENT_TEMPLATES = ["同意，风险可控", "已确认影响范围，批准", "与业务确认后批准", "信息不足，暂不批准", "风险过高，拒绝"]


@router.get("/comment-templates")
async def get_comment_templates(user=Depends(require_any_user)):
    """审批意见模板（存系统设置，空则返回默认）"""
    raw = await system_setting_service.get_setting("approval_comment_templates", "")
    try:
        arr = json.loads(raw) if raw else []
    except (json.JSONDecodeError, TypeError):
        arr = []
    return {"code": 200, "message": "success", "data": arr or DEFAULT_COMMENT_TEMPLATES}


@router.put("/comment-templates")
async def update_comment_templates(payload: dict, user=Depends(require_admin)):
    """保存审批意见模板（admin）"""
    arr = payload.get("templates") or []
    if not isinstance(arr, list):
        return {"code": 400, "message": "templates 必须是数组", "data": None}
    await system_setting_service.update_settings({
        "approval_comment_templates": json.dumps([str(x)[:100] for x in arr], ensure_ascii=False)
    })
    return {"code": 200, "message": "success", "data": None}


@router.post("/batch-decide")
async def batch_decide(payload: dict, user=Depends(require_any_user)):
    """批量审批：ids + action(approve|reject) + comment"""
    ids = payload.get("ids") or []
    action = payload.get("action", "")
    if not ids:
        return {"code": 400, "message": "ids 不能为空", "data": None}
    if action not in ("approve", "reject"):
        return {"code": 400, "message": "action 必须是 approve 或 reject", "data": None}
    try:
        id_list = [int(i) for i in ids]
    except (TypeError, ValueError):
        return {"code": 400, "message": "ids 必须是数字数组", "data": None}
    r = await approval_service.batch_decide(id_list, action, user.id, payload.get("comment", ""))
    return {"code": 200, "message": "success", "data": r}


@router.post("/{approval_id}/add-approver")
async def add_approver(approval_id: int, payload: dict, user=Depends(require_any_user)):
    """加签：追加审批人"""
    username = (payload.get("username") or "").strip()
    if not username:
        return {"code": 400, "message": "username 不能为空", "data": None}
    r = await approval_service.add_approver(approval_id, username, user.username, user.role == "admin")
    return {"code": 200 if r.get("ok") else 400, "message": "success" if r.get("ok") else r.get("reason", "失败"), "data": r}


@router.post("/{approval_id}/transfer")
async def transfer(approval_id: int, payload: dict, user=Depends(require_any_user)):
    """转办：把审批转给指定用户"""
    to_username = (payload.get("to_username") or "").strip()
    if not to_username:
        return {"code": 400, "message": "to_username 不能为空", "data": None}
    r = await approval_service.transfer(approval_id, to_username, user.username, user.role == "admin")
    return {"code": 200 if r.get("ok") else 400, "message": "success" if r.get("ok") else r.get("reason", "失败"), "data": r}



@router.get("/summary")
async def approval_summary(
    project_id: int | None = None,
    year: int | None = None,
    user=Depends(require_any_user),
):
    """工单与审批统一聚合统计（按自然年，排除已取消审批单，后端权威口径）。"""
    from app.models import Ticket
    from app.services import ticket_service

    pending_app = {"pending", "approved", "executing", "failed"}
    done_app = {"executed"}
    pending_tkt = {"open", "processing", "pending", "in_progress", "pending_approval"}
    done_tkt = {"resolved", "closed"}

    is_admin = getattr(user, "role", None) == "admin"
    username = getattr(user, "username", "") or ""
    vis_pids = None
    if not is_admin:
        from app.services.scope_service import project_ids_of, visible_scope
        vis_pids = project_ids_of(await visible_scope(user))
        if project_id is not None and vis_pids is not None and int(project_id) not in vis_pids:
            return {
                "code": 200,
                "message": "success",
                "data": {
                    "total": 0, "pending": 0, "done": 0, "rejected": 0,
                    "approval_count": 0, "ticket_count": 0, "year": year,
                },
            }

    async with async_session() as session:
        aq = select(Approval).where(
            Approval.kind != "manual_assist",
            Approval.status != "cancelled",
        ).order_by(Approval.id.desc())
        if project_id is not None:
            aq = aq.where(Approval.project_id == project_id)
        all_apps = list((await session.execute(aq)).scalars())
        alert_ids = [a.alert_id for a in all_apps if a.alert_id]
        alert_map = {}
        if alert_ids:
            alert_map = {
                x.id: x
                for x in (await session.execute(select(Alert).where(Alert.id.in_(alert_ids)))).scalars()
            }

        # 与列表口径一致：同一 pod 去重 + 可见性过滤 + 按年过滤
        seen: set = set()
        vis_apps: list[Approval] = []
        for a in all_apps:
            al = alert_map.get(a.alert_id)
            if not await _can_view_approval(user, a, vis_pids, al):
                continue
            ns = al.namespace if al else ""
            res = al.resource_name if al else ""
            key = (ns, res) if (ns or res) else ("alert", a.alert_id or a.id)
            if key in seen:
                continue
            seen.add(key)
            if year and not str(a.created_at or "").startswith(str(year)):
                continue
            vis_apps.append(a)

        # 工单统计（非 admin 仅统计本人创建/指派）
        tq = select(Ticket)
        scope_cond = await ticket_service._scope_conditions(user)
        if scope_cond is not None:
            tq = tq.where(scope_cond)
        all_tkts = list((await session.execute(tq)).scalars())
        vis_tkts: list[Ticket] = []
        for t in all_tkts:
            if not is_admin:
                if t.created_by != user.id and t.assignee_id != user.id:
                    continue
            if year and not str(t.created_at or "").startswith(str(year)):
                continue
            vis_tkts.append(t)

    app_pending = sum(1 for a in vis_apps if a.status in pending_app)
    app_done = sum(1 for a in vis_apps if a.status in done_app)
    app_rejected = sum(1 for a in vis_apps if a.status == "rejected")
    tkt_pending = sum(1 for t in vis_tkts if t.status in pending_tkt)
    tkt_done = sum(1 for t in vis_tkts if t.status in done_tkt)
    tkt_rejected = sum(1 for t in vis_tkts if t.status == "rejected")

    return {
        "code": 200,
        "message": "success",
        "data": {
            "total": len(vis_apps) + len(vis_tkts),
            "pending": app_pending + tkt_pending,
            "done": app_done + tkt_done,
            "rejected": app_rejected + tkt_rejected,
            "approval_count": len(vis_apps),
            "ticket_count": len(vis_tkts),
            "year": year,
        },
    }


@router.get("/{approval_id}")
async def get_approval(approval_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        a = await session.get(Approval, approval_id)
        plan = await session.get(RepairPlan, a.plan_id) if (a and a.plan_id) else None
        alert = await session.get(Alert, a.alert_id) if (a and a.alert_id) else None
    if not a:
        return {"code": 404, "message": "审批不存在", "data": None}
    if getattr(user, "role", None) != "admin":
        from app.services.scope_service import project_ids_of, visible_scope
        vis_pids = project_ids_of(await visible_scope(user))
        if not await _can_view_approval(user, a, vis_pids, alert):
            return {"code": 403, "message": "无权查看该审批单", "data": None}
    return {"code": 200, "message": "success", "data": {
        "approval": {"id": a.id, "plan_id": a.plan_id, "alert_id": a.alert_id, "kind": a.kind,
                     "biz_type": a.biz_type, "biz_id": a.biz_id, "project_id": a.project_id,
                     "action": a.action, "risk": a.risk, "requested_by": a.requested_by,
                     "target": _approval_target(a), "result": a.result,
                     "executed_at": str(a.executed_at) if a.executed_at else "",
                     "required_level": a.required_level, "status": a.status,
                     "approved_by": a.approved_by, "comments": a.comments,
                     "can_decide": await _can_decide_approval(user, a)},
        "plan_summary": plan.plan_json[:200] if plan else "",
        "risk_level": plan.risk_level if plan else "",
        "alert": {"fault_type": alert.fault_type, "resource_name": alert.resource_name,
                  "namespace": alert.namespace, "severity": alert.severity, "message": alert.message} if alert else None,
    }}


@router.post("/{approval_id}/decide")
async def decide(approval_id: int, payload: dict, user=Depends(require_any_user)):
    """平台内审批（action=approve|reject；approve 可指定 execute_mode=immediate|scheduled + scheduled_at）"""
    action = payload.get("action", "")
    comment = payload.get("comment", "")
    if action not in ("approve", "reject"):
        return {"code": 400, "message": "action 必须是 approve 或 reject", "data": None}
    status = await approval_engine_service.decide(
        approval_id, user.id, action, comment,
        payload.get("execute_mode", "immediate"), payload.get("scheduled_at", ""),
    )
    if status == "not_found":
        return {"code": 404, "message": "审批不存在", "data": None}
    if status == "forbidden_self":
        return {"code": 403, "message": "申请人不能审批自己的单据", "data": {"status": status}}
    # 非本单审批人：approval_service 校验不通过时返回 forbidden（不再静默记票）
    if status == "forbidden":
        return {"code": 403, "message": "你不是该审批单的审批人，无权处理", "data": {"status": status}}
    return {"code": 200, "message": "success", "data": {"status": status}}


@router.post("/{approval_id}/cancel")
async def cancel_approval(approval_id: int, payload: dict, user=Depends(require_any_user)):
    """取消审批（申请人或 admin；仅 pending/approved 未执行）。"""
    status = await approval_engine_service.cancel(
        approval_id, user.id, (payload or {}).get("reason", ""),
    )
    if status == "not_found":
        return {"code": 404, "message": "审批不存在", "data": None}
    if status == "forbidden":
        return {"code": 403, "message": "只有申请人或管理员可取消", "data": None}
    return {"code": 200, "message": "success", "data": {"status": status}}


@router.post("/{approval_id}/execute")
async def execute_approval(approval_id: int, user=Depends(require_any_user)):
    """手动触发已通过审批的执行（执行器幂等，重复调用不会二次执行）。"""
    async with async_session() as session:
        a = await session.get(Approval, approval_id)
    if not a:
        return {"code": 404, "message": "审批不存在", "data": None}
    is_mgr = await approval_service._is_admin_or_project_manager(user, a.project_id)
    if not is_mgr and a.requested_by != user.username:
        return {"code": 403, "message": "仅申请人、项目管理员或超级管理员可触发执行", "data": None}
    status = await approval_engine_service.execute_approval(approval_id)
    return {"code": 200, "message": "success", "data": {"status": status}}
