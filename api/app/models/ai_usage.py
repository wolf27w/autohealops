# -*- coding: utf-8 -*-
"""AI 用量流水（2026-12-12）

目的：把「谁、在哪个项目、因为什么、花了多少」记清楚，支撑三层配额与成本归集。
原来只有 ai-service 的全局日成本快照（DAILY_COST_LIMIT），查不到具体消耗者。
"""
from datetime import datetime

from sqlalchemy import DateTime, Float, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class AIUsageLog(Base):
    """一次 AI 调用/诊断的用量记录"""

    __tablename__ = "ai_usage_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    project_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    alert_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    task_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    # manual=人工触发（创建诊断/手动重诊）/ auto=告警自动诊断
    kind: Mapped[str] = mapped_column(String(10), default="manual", index=True)
    scene: Mapped[str] = mapped_column(String(40), default="")  # diagnose / react / plan ...
    model: Mapped[str] = mapped_column(String(80), default="")
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    cost: Mapped[float] = mapped_column(Float, default=0.0)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), index=True)
