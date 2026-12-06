# -*- coding: utf-8 -*-
"""一致性与幂等（A4）：幂等键 + 事务性 Outbox。

- idempotency_keys：跨请求幂等（scope + key 唯一），存响应体供重放。
- outbox_events：与业务写入同事务落库，后台消费者重试派发，避免"业务成功、消息丢失"。

告警去重不走本模块：复用 alerts.dedup_key（STORED 生成列 + 唯一索引），
见 docs/PHASE1-IMPLEMENTATION-SPEC.md 的 A4 实现偏差记录。
"""
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Index, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class IdempotencyKey(Base):
    """幂等键：pending=处理中 / done=已完成 / failed=失败"""

    __tablename__ = "idempotency_keys"
    __table_args__ = (UniqueConstraint("scope", "idem_key", name="uq_idem"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    scope: Mapped[str] = mapped_column(String(64), nullable=False)
    idem_key: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="pending", server_default="pending")
    response_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True, index=True)


class OutboxEvent(Base):
    """Outbox 事件：后台消费者按 next_retry_at 重试，超过上限标 failed"""

    __tablename__ = "outbox_events"
    __table_args__ = (Index("ix_outbox_status_retry", "status", "next_retry_at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    topic: Mapped[str] = mapped_column(String(64), nullable=False)
    payload: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="pending", server_default="pending")
    retries: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    next_retry_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
