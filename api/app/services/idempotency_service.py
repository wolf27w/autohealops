# -*- coding: utf-8 -*-
"""幂等键服务（A4-2）：scope + key 唯一，pending 处理中 / done 可重放 / failed 可重试。

用法：
    got = await idempotency_service.begin("ticket", key, ttl_seconds=86400)
    if got["state"] == "replay":
        return got["response"]
    if got["state"] == "in_progress":
        return 409
    ...业务处理...
    await idempotency_service.complete("ticket", key, response)
"""
import json
from datetime import datetime, timedelta

from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError

from app.core.database import async_session
from app.models import IdempotencyKey

MAX_KEY_LEN = 128


def normalize_key(key) -> str | None:
    """规范化幂等键：去空白、限长；空值返回 None（表示不启用幂等）。"""
    if key is None:
        return None
    key = str(key).strip()
    if not key:
        return None
    return key[:MAX_KEY_LEN]


def classify(row, now: datetime) -> str:
    """纯函数：判断已存在的幂等记录状态。new/in_progress/replay/claimable"""
    if row is None:
        return "new"
    if row.status == "done":
        return "replay"
    if row.status == "pending" and (row.expires_at is None or row.expires_at > now):
        return "in_progress"
    # failed 或已过期 → 允许重新占用
    return "claimable"


async def get(scope: str, key: str):
    async with async_session() as session:
        return (await session.execute(
            select(IdempotencyKey).where(
                IdempotencyKey.scope == scope, IdempotencyKey.idem_key == key,
            )
        )).scalar_one_or_none()


async def begin(scope: str, key: str, ttl_seconds: int = 86400) -> dict:
    """占用幂等键。

    返回 {"state": new|claimable|in_progress|replay, "response": ...}
    new/claimable = 调用方继续处理；in_progress = 并发重复请求；replay = 直接返回旧响应。
    """
    now = datetime.utcnow()
    expires = now + timedelta(seconds=ttl_seconds)
    async with async_session() as session:
        row = (await session.execute(
            select(IdempotencyKey).where(
                IdempotencyKey.scope == scope, IdempotencyKey.idem_key == key,
            )
        )).scalar_one_or_none()
        state = classify(row, now)
        if state == "replay":
            return {"state": "replay", "response": _loads(row.response_json)}
        if state == "in_progress":
            return {"state": "in_progress", "response": None}
        if state == "claimable":
            # 条件更新抢占，防并发同时占用
            result = await session.execute(
                update(IdempotencyKey)
                .where(
                    IdempotencyKey.id == row.id,
                    IdempotencyKey.status != "done",
                    or_(IdempotencyKey.status == "failed",
                        IdempotencyKey.expires_at.is_(None),
                        IdempotencyKey.expires_at <= now),
                )
                .values(status="pending", response_json=None, expires_at=expires)
            )
            await session.commit()
            if result.rowcount == 0:
                return {"state": "in_progress", "response": None}
            return {"state": "claimable", "response": None}
        # new
        session.add(IdempotencyKey(
            scope=scope, idem_key=key, status="pending", expires_at=expires,
        ))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            return {"state": "in_progress", "response": None}
        return {"state": "new", "response": None}


async def complete(scope: str, key: str, response) -> None:
    async with async_session() as session:
        await session.execute(
            update(IdempotencyKey)
            .where(IdempotencyKey.scope == scope, IdempotencyKey.idem_key == key)
            .values(status="done", response_json=json.dumps(response, ensure_ascii=False, default=str))
        )
        await session.commit()


async def fail(scope: str, key: str) -> None:
    """标记失败：允许后续重试（classify 返回 claimable）。"""
    async with async_session() as session:
        await session.execute(
            update(IdempotencyKey)
            .where(IdempotencyKey.scope == scope, IdempotencyKey.idem_key == key)
            .values(status="failed", expires_at=datetime.utcnow())
        )
        await session.commit()


def _loads(raw):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return raw
