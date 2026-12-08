# -*- coding: utf-8 -*-
"""Evidence Bus：诊断证据（Finding）（D2）。

每个 Agent 的每一步取证写成一行 Finding，按 incident_id / trace_id 聚合，
供 D4 深度诊断报告引用（result_ref 指向原始结果，保留期默认 30 天）。
"""
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Integer, Numeric, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Finding(Base):
    __tablename__ = "findings"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    trace_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    # app / db / host / log / code / security
    agent: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    # k8s / prometheus / mysql / ssh / log / static
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    target_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    query_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    result_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    result_ref: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # P3：证据去重键（同一故障同一取证不重复入库）
    dedup_key: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    confidence: Mapped[float] = mapped_column(Numeric(4, 3), default=0, server_default="0")
    hypothesis: Mapped[str | None] = mapped_column(Text, nullable=True)
    next_queries_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # low / medium / high / critical
    risk: Mapped[str] = mapped_column(String(16), default="low", server_default="low")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
