# -*- coding: utf-8 -*-
"""事务性 Outbox（A4-3）：业务写入与事件同事务落库，后台消费者重试派发。

- 发送方：`await outbox_service.enqueue("notify.ticket", {...}, session=session)`，
  与业务同 session commit，避免"业务成功、消息丢失"。
- 消费方：main.py 每 5s 调 `dispatch_due()`；按 topic 找注册的 handler。
- 失败重试：指数退避（5s * 2^retries，封顶 300s），超过 max_retries 标 failed。
- 没注册 handler 的 topic 不消耗重试次数（保持 pending，等部署方接线）。
"""
import asyncio
import inspect
import json
import logging
from datetime import datetime, timedelta

from sqlalchemy import or_, select

from app.core.database import async_session
from app.models import OutboxEvent

logger = logging.getLogger(__name__)

HANDLERS: dict[str, object] = {}
MAX_RETRIES = 8
BASE_BACKOFF_SECONDS = 5
MAX_BACKOFF_SECONDS = 300


def register(topic: str, handler) -> None:
    """注册 topic 处理器（async 或 sync 可调用）。"""
    HANDLERS[topic] = handler


def serializer(payload) -> str:
    if isinstance(payload, str):
        return payload
    return json.dumps(payload, ensure_ascii=False, default=str)


def backoff_seconds(retries: int) -> int:
    """第 retries 次失败后的等待秒数：5,10,20,...,封顶 300。"""
    if retries <= 0:
        return BASE_BACKOFF_SECONDS
    return min(MAX_BACKOFF_SECONDS, BASE_BACKOFF_SECONDS * (2 ** min(retries, 10)))


async def enqueue(topic: str, payload, session=None) -> int:
    """写入 outbox。传入业务 session 时随业务一起提交；否则自行提交。"""
    event = OutboxEvent(topic=topic, payload=serializer(payload), status="pending", retries=0)
    if session is not None:
        session.add(event)
        await session.flush()
        return event.id
    async with async_session() as own:
        own.add(event)
        await own.commit()
        await own.refresh(event)
        return event.id


async def dispatch_due(limit: int = 50) -> dict:
    """处理到期事件；返回 {sent, retried, failed, skipped}。"""
    now = datetime.utcnow()
    async with async_session() as session:
        events = list((await session.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.status == "pending",
                or_(OutboxEvent.next_retry_at.is_(None), OutboxEvent.next_retry_at <= now),
            )
            .order_by(OutboxEvent.id)
            .limit(limit)
        )).scalars())

    stats = {"sent": 0, "retried": 0, "failed": 0, "skipped": 0}
    for event in events:
        handler = HANDLERS.get(event.topic)
        if handler is None:
            stats["skipped"] += 1
            continue
        try:
            arg = event.payload
            try:
                parsed = json.loads(arg)
                if isinstance(parsed, (dict, list)):
                    arg = parsed
            except (TypeError, ValueError):
                pass
            result = handler(arg)
            if inspect.isawaitable(result):
                await result
        except Exception as e:  # noqa: BLE001
            await _mark_failed(event.id, event.retries, e)
            stats["failed" if event.retries + 1 >= MAX_RETRIES else "retried"] += 1
            continue
        await _mark_sent(event.id)
        stats["sent"] += 1
    return stats


async def _mark_sent(event_id: int) -> None:
    async with async_session() as session:
        event = await session.get(OutboxEvent, event_id)
        if not event:
            return
        event.status = "done"
        event.last_error = None
        await session.commit()


async def _mark_failed(event_id: int, retries: int, error: Exception) -> None:
    next_retries = retries + 1
    async with async_session() as session:
        event = await session.get(OutboxEvent, event_id)
        if not event:
            return
        event.retries = next_retries
        event.last_error = str(error)[:2000]
        if next_retries >= MAX_RETRIES:
            event.status = "failed"
            event.next_retry_at = None
        else:
            event.status = "pending"
            event.next_retry_at = datetime.utcnow() + timedelta(seconds=backoff_seconds(next_retries))
        await session.commit()
    logger.warning("outbox 事件 %s 派发失败（第 %d 次）：%s", event_id, next_retries, error)


async def loop_forever(interval_seconds: int = 5) -> None:
    """独立后台循环（main.py 也可用 _interval_worker 托管）。"""
    while True:
        try:
            await dispatch_due()
        except Exception as e:  # noqa: BLE001
            logger.warning("outbox 派发循环异常: %s", e)
        await asyncio.sleep(interval_seconds)
