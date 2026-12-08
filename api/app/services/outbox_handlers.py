# -*- coding: utf-8 -*-
"""Outbox 业务 topic 处理器（A4-3，2026-12-08）。

首个真实 topic：`approval.finished`（审批执行成功/失败）→ 站内消息通知发起人。
- 只做「执行结果通知」，与工单通知不重叠（工单创建/状态已有 _notify_ticket）
- 找不到用户时跳过，不消耗重试（handler 正常返回）
"""
from sqlalchemy import select

from app.core.database import async_session
from app.core.logging import get_logger
from app.models import User
from app.services import notification_service, outbox_service

logger = get_logger("api-server.outbox_handlers")

_STATUS_LABEL = {"executed": "已执行", "failed": "执行失败"}


async def handle_approval_finished(payload: dict) -> None:
    approval_id = payload.get("approval_id")
    status = str(payload.get("status") or "")
    requested_by = str(payload.get("requested_by") or "").strip()
    if not approval_id or not requested_by:
        return
    async with async_session() as session:
        user = (await session.execute(
            select(User).where(User.username == requested_by).limit(1)
        )).scalar_one_or_none()
    if user is None:
        logger.info("approval.finished 找不到发起人 %s，跳过通知", requested_by)
        return
    label = _STATUS_LABEL.get(status, status or "-")
    result = str(payload.get("result") or "")[:500]
    await notification_service.write_in_app_message(
        user.id,
        f"审批 #{approval_id} {label}",
        f"审批单 #{approval_id}（{payload.get('biz_type') or '-'}）{label}。\n{result}",
        kind="approval",
        link="/approvals?tab=center",
    )


def register_all() -> None:
    outbox_service.register("approval.finished", handle_approval_finished)


register_all()
