# -*- coding: utf-8 -*-
"""统一审批引擎（A2-2 / A2-3）：biz_type 泛化创建、decide、取消、执行分发。

设计原则：
- 不改旧审批链路：biz_type=alert_repair 且带 plan_id 的单据仍走 approval_service.approve/reject
  与 execute_approved_plan，行为完全兼容。
- 新业务（db_change/k8s_change/vm_change/ticket/app_release）统一走本引擎。
- params_hash = sha256(canonical(action, target, params))，执行前重算校验。
- 申请人不能审批自己的单（四眼）。
"""
import asyncio
import hashlib
import json
import time

from sqlalchemy import select, update

from app.core.database import async_session
from app.core.security import generate_trace_id
from app.models import Approval, DbApprovalRequest, Ticket, User
from app.services import approval_service, audit_service
from app.services.user_permission_service import check_permission, get_project_role

BIZ_TYPES = ("alert_repair", "db_change", "k8s_change", "vm_change", "ticket", "app_release", "manual_assist")
RISK_LEVELS = ("low", "medium", "high", "critical")


def canonical_payload(action: str, target: dict, params: dict | None = None) -> str:
    return json.dumps(
        {"action": action or "", "target": target or {}, "params": params or {}},
        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    )


def params_hash(action: str, target: dict, params: dict | None = None) -> str:
    return hashlib.sha256(canonical_payload(action, target, params).encode("utf-8")).hexdigest()


def next_state(state: str, event: str) -> str:
    """纯状态机：非法迁移返回原状态。"""
    transitions = {
        ("pending", "approve"): "approved",
        ("pending", "reject"): "rejected",
        ("pending", "cancel"): "cancelled",
        ("approved", "execute_ok"): "executed",
        ("approved", "execute_fail"): "failed",
        ("approved", "cancel"): "cancelled",
    }
    return transitions.get((state, event), state)


def parse_target(raw) -> tuple[dict, dict]:
    """解析 target_json：兼容 {"target":...,"params":...} 与裸 target 两种形态。"""
    try:
        data = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return {}, {}
    if not isinstance(data, dict):
        return {}, {}
    if "target" in data and isinstance(data.get("target"), dict):
        return data["target"], data.get("params") if isinstance(data.get("params"), dict) else {}
    return data, {}


def target_resource(target: dict) -> tuple[str, int, str] | None:
    """从 target 推出 (resource_type, resource_id, namespace)。"""
    if target.get("app_id"):
        return "app", int(target["app_id"]), ""
    if target.get("db_conn_id"):
        return "db", int(target["db_conn_id"]), ""
    if target.get("host_id"):
        return "host", int(target["host_id"]), ""
    if target.get("cluster_id"):
        return "cluster_ns", int(target["cluster_id"]), str(target.get("namespace") or "")
    return None


async def create_generic(biz_type: str, biz_id: int | None, project_id: int | None, target: dict,
                         action: str, params: dict | None, risk: str, user,
                         comment: str = "") -> dict:
    """创建泛化审批单；同 biz_type+biz_id 已有 pending 时直接返回原单（A4 幂等）。"""
    if biz_type not in BIZ_TYPES:
        return {"ok": False, "code": 422, "message": f"biz_type 必须是 {'/'.join(BIZ_TYPES)}"}
    if risk not in RISK_LEVELS:
        return {"ok": False, "code": 422, "message": f"risk 必须是 {'/'.join(RISK_LEVELS)}"}
    if not isinstance(target, dict) or not target:
        return {"ok": False, "code": 422, "message": "target 必填"}
    if not (action or "").strip():
        return {"ok": False, "code": 422, "message": "action 必填"}

    # 权限：项目内 operate；target 无法映射资源时仅 admin
    resource = target_resource(target)
    if resource is None:
        # 工单/人工类审批没有集群/主机/DB 目标：按项目角色校验
        if biz_type == "ticket" and project_id:
            role = await get_project_role(user, project_id)
            if role not in ("operate", "manager"):
                return {"ok": False, "code": 403, "message": "需要项目 operate 及以上权限"}
        elif user.role != "admin":
            return {"ok": False, "code": 422, "message": "target 需包含 app_id/db_conn_id/host_id/cluster_id 之一"}
    else:
        rtype, rid, ns = resource
        if not project_id and user.role != "admin":
            return {"ok": False, "code": 400, "message": "project_id 必填"}
        if not await check_permission(user, project_id or 0, rtype, rid, "operate", namespace=ns):
            return {"ok": False, "code": 403, "message": "无权对该目标发起审批"}

    # 幂等：同业务对象只允许一张 pending
    if biz_id is not None:
        async with async_session() as session:
            existing = (await session.execute(
                select(Approval).where(
                    Approval.biz_type == biz_type,
                    Approval.biz_id == biz_id,
                    Approval.status == "pending",
                ).order_by(Approval.id.desc())
            )).scalars().first()
        if existing:
            return {"ok": True, "id": existing.id, "status": existing.status, "existed": True}

    decision_level = 4 if risk in ("high", "critical") else 3
    required_level = 5 if decision_level >= 4 else 3
    flow = await approval_service._load_default_flow(
        (target or {}).get("cluster_id"), (target or {}).get("namespace")
    )
    flow_nodes, approvers, _duty = await approval_service._expand_flow(flow, decision_level, user)
    digest = params_hash(action, target, params)
    now_str = time.strftime("%Y-%m-%d %H:%M:%S")

    async with async_session() as session:
        approval = Approval(
            plan_id=None,
            alert_id=target.get("alert_id"),
            kind="risk_approval",
            biz_type=biz_type,
            biz_id=biz_id,
            project_id=project_id,
            target_json=json.dumps({"target": target, "params": params or {}}, ensure_ascii=False),
            action=action,
            risk=risk,
            requested_by=user.username,
            status="pending",
            required_level=required_level,
            approvers=json.dumps(approvers, ensure_ascii=False),
            flow_id=flow.id if flow.id else None,
            flow_name=flow.name,
            flow_nodes=json.dumps(flow_nodes, ensure_ascii=False),
            current_node_index=0,
            current_approver_index=0,
            last_notified_at=now_str,
            params_hash=digest,
            comments=comment,
        )
        session.add(approval)
        await session.commit()
        await session.refresh(approval)
        approval_id = approval.id

    await approval_service._notify_current_node(
        approval, f"{biz_type} / {action}", risk,
    )
    await audit_service.create_audit_record(
        generate_trace_id(),
        decision_detail=json.dumps({
            "action": "approval.create", "approval_id": approval_id, "biz_type": biz_type,
            "biz_id": biz_id, "project_id": project_id, "target": target,
            "approval_action": action, "risk": risk, "params_hash": digest,
            "requested_by": user.username,
        }, ensure_ascii=False),
    )
    return {"ok": True, "id": approval_id, "status": "pending", "params_hash": digest,
            "flow": {"id": flow.id if flow.id else None, "name": flow.name, "current_node": 0}}


async def decide(approval_id: int, user_id: int, action: str, comment: str = "",
                 execute_mode: str = "immediate", scheduled_at: str = "") -> str:
    """统一 decide：approve/reject。返回状态字符串（含 forbidden / forbidden_self / 已处理）。"""
    async with async_session() as session:
        approval = await session.get(Approval, approval_id)
    if not approval:
        return "not_found"
    username = getattr(await _get_user(user_id), "username", str(user_id))
    if action not in ("approve", "reject"):
        return "bad_action"
    if approval.status != "pending":
        return "已处理"
    if approval.requested_by and approval.requested_by == username:
        return "forbidden_self"

    # 旧链路（告警修复 + plan）保持原行为
    if approval.biz_type in ("alert_repair", "") and approval.plan_id is not None:
        if action == "approve":
            return await approval_service.approve(
                approval_id, user_id, comment, execute_mode, scheduled_at)
        return await approval_service.reject(approval_id, user_id, comment)

    user_row = await _get_user(user_id)
    deny = approval_service._check_approver_permission(
        approval, username, is_admin=bool(user_row and user_row.role == "admin")
    )
    if deny:
        return deny

    async with async_session() as session:
        result = await session.execute(
            select(Approval).where(Approval.id == approval_id).with_for_update()
        )
        current = result.scalar_one_or_none()
        if not current or current.status != "pending":
            return "已处理"
        if current.requested_by and current.requested_by == username:
            return "forbidden_self"
        if action == "reject":
            current.status = "rejected"
            current.rejected_by = username
            current.comments = comment
            current.decided_at = time.strftime("%Y-%m-%d %H:%M:%S")
            await session.commit()
            await _sync_ticket(current.biz_type, current.biz_id, "rejected")
            await _audit_decide(current, "reject", username, comment)
            return "rejected"

        approved_by = json.loads(current.approved_by or "[]")
        if username in approved_by:
            return "重复审批"
        approved_by.append(username)
        status = await approval_service._resolve_approve_status(current, approved_by)
        current.approved_by = json.dumps(approved_by, ensure_ascii=False)
        current.status = status
        current.comments = comment
        if status == "approved":
            current.decided_at = time.strftime("%Y-%m-%d %H:%M:%S")
        await session.commit()
        await session.refresh(current)

    await _audit_decide(current, "approve", username, comment)
    if status == "approved":
        asyncio.create_task(execute_approval(approval_id))
    return status


async def cancel(approval_id: int, user_id: int, reason: str = "") -> str:
    user_row = await _get_user(user_id)
    username = user_row.username if user_row else str(user_id)
    is_admin = bool(user_row and user_row.role == "admin")
    async with async_session() as session:
        current = (await session.execute(
            select(Approval).where(Approval.id == approval_id).with_for_update()
        )).scalar_one_or_none()
        if not current:
            return "not_found"
        if current.status not in ("pending", "approved"):
            return "已处理"
        if not is_admin and current.requested_by and current.requested_by != username:
            return "forbidden"
        if current.executed_at:
            return "已处理"
        current.status = next_state(current.status, "cancel")
        current.result = (current.result or "") + f"\n取消原因：{reason}" if reason else current.result
        await session.commit()
    await _sync_ticket(current.biz_type, current.biz_id, "open")
    await audit_service.create_audit_record(
        generate_trace_id(),
        decision_detail=json.dumps({"action": "approval.cancel", "approval_id": approval_id,
                                    "by": username, "reason": reason}, ensure_ascii=False),
    )
    return "cancelled"


async def execute_approval(approval_id: int) -> str:
    """执行已通过审批：校验 params_hash → 按 biz_type 分发 → executed/failed（条件更新幂等）。"""
    async with async_session() as session:
        approval = await session.get(Approval, approval_id)
    if not approval:
        return "not_found"
    if approval.status != "approved":
        return "已处理"

    target, params = parse_target(approval.target_json)
    expected = approval.params_hash or params_hash(approval.action, target, params)
    if expected != params_hash(approval.action, target, params):
        await _finish(approval_id, "failed", "参数哈希不一致，拒绝执行")
        return "failed"

    handler = HANDLERS.get(approval.biz_type)
    if handler is None:
        await _finish(approval_id, "failed", f"未注册执行器：{approval.biz_type}")
        return "failed"
    try:
        summary = await handler(approval)
    except Exception as e:  # noqa: BLE001
        await _finish(approval_id, "failed", f"执行失败：{e}")
        return "failed"
    await _finish(approval_id, "executed", summary or "执行完成")
    return "executed"


async def _finish(approval_id: int, status: str, result: str) -> None:
    async with async_session() as session:
        changed = await session.execute(
            update(Approval)
            .where(Approval.id == approval_id, Approval.status == "approved")
            .values(status=status, result=result,
                    executed_at=time.strftime("%Y-%m-%d %H:%M:%S"))
        )
        await session.commit()
        if changed.rowcount == 0:
            return  # 已被其他实例执行/取消
    await audit_service.create_audit_record(
        generate_trace_id(),
        execution_detail=json.dumps({"action": "approval.execute", "approval_id": approval_id,
                                     "status": status, "result": result}, ensure_ascii=False),
    )
    # A4-3：首个真实 outbox topic —— 执行结果通知发起人（失败不影响主流程）
    try:
        from app.services import outbox_service
        async with async_session() as session:
            row = await session.get(Approval, approval_id)
            payload = {
                "approval_id": approval_id,
                "biz_type": getattr(row, "biz_type", "") if row else "",
                "status": status,
                "result": result,
                "requested_by": getattr(row, "requested_by", "") if row else "",
            }
        await outbox_service.enqueue("approval.finished", payload)
    except Exception as e:  # noqa: BLE001
        logger.warning("审批结果 outbox 入队失败 approval=%s: %s", approval_id, e)


async def _audit_decide(approval: Approval, action: str, username: str, comment: str) -> None:
    await audit_service.create_audit_record(
        generate_trace_id(),
        decision_detail=json.dumps({
            "action": f"approval.{action}", "approval_id": approval.id,
            "biz_type": approval.biz_type, "by": username, "comment": comment,
        }, ensure_ascii=False),
    )


async def _get_user(user_id: int):
    async with async_session() as session:
        return await session.get(User, user_id)


async def _sync_ticket(biz_type: str, biz_id: int | None, status: str) -> None:
    """F2：审批结果回写工单状态（approved 由 ticket 执行器推进）。"""
    if biz_type != "ticket" or not biz_id:
        return
    async with async_session() as session:
        ticket = await session.get(Ticket, int(biz_id))
        if ticket:
            ticket.status = status
            await session.commit()


# ============ 执行器注册（A2-3） ============

HANDLERS: dict[str, object] = {}


def register(biz_type: str):
    def _wrap(fn):
        HANDLERS[biz_type] = fn
        return fn
    return _wrap


@register("alert_repair")
async def _run_alert_repair(approval: Approval) -> str:
    if not approval.plan_id:
        return "人工协助单无需执行"
    await approval_service.execute_approved_plan(approval.plan_id)
    return f"已执行修复计划 {approval.plan_id}"


@register("db_change")
async def _run_db_change(approval: Approval) -> str:
    from app.services import db_approval_service
    if not approval.biz_id:
        raise ValueError("biz_id 为空")
    async with async_session() as session:
        req = await session.get(DbApprovalRequest, int(approval.biz_id))
    if not req:
        raise ValueError(f"数据库审核单 {approval.biz_id} 不存在")
    await db_approval_service.execute_request(req)
    return f"数据库审核单 {approval.biz_id} 已执行"


@register("ticket")
async def _run_ticket(approval: Approval) -> str:
    if not approval.biz_id:
        raise ValueError("biz_id 为空")
    async with async_session() as session:
        ticket = await session.get(Ticket, int(approval.biz_id))
        if not ticket:
            raise ValueError(f"工单 {approval.biz_id} 不存在")
        if ticket.status in ("open", "pending", "pending_approval"):
            ticket.status = "in_progress"
        await session.commit()
    return f"工单 {approval.biz_id} 已推进"


@register("manual_assist")
async def _run_manual_assist(approval: Approval) -> str:
    return "人工协助单无需执行"


@register("k8s_change")
async def _run_k8s_change(approval: Approval) -> str:
    from app.services import k8s_change_service
    return await k8s_change_service.execute(approval)


@register("vm_change")
async def _run_vm_change(approval: Approval) -> str:
    from app.services import vm_change_service
    return await vm_change_service.execute(approval)


@register("app_release")
async def _run_app_release(approval: Approval) -> str:
    from app.services import app_release_service
    return await app_release_service.execute(approval)
