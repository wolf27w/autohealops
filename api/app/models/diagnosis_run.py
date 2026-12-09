# -*- coding: utf-8 -*-
"""故障处理 Run 模型（2026-12-07，替代「应用诊断助手」的主入口）。

一次 Run = 一次故障处理任务：
- 来源：告警自动创建 / 手动描述创建（非告警异常）
- 资源类型：k8s / docker / jar / db / node（决定 Agent 可用工具）
- 状态机：pending → running → resolved / failed
- 由多个 Agent 通过消息互调协作完成；每步取证写一条 AgentStep（trace）

结论落 diagnosis_runs（conclusion/result_json/cause_json/action_json），
证据细节复用 findings 表。
"""
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Integer, Numeric, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# 资源类型 → 能力路由（K8s exec / docker exec / journalctl / JDBC / SSH）
RUN_TYPES = ("k8s", "docker", "jar", "db", "node")
RUN_STATUSES = ("pending", "running", "resolved", "failed")
STEP_STATUSES = ("running", "done", "failed", "blocked")


class DiagnosisRun(Base):
    __tablename__ = "diagnosis_runs"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    # alert / manual
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="manual", server_default="manual")
    # k8s / docker / jar / db / node
    resource_type: Mapped[str] = mapped_column(String(16), nullable=False, default="k8s", server_default="k8s", index=True)
    object_name: Mapped[str] = mapped_column(String(255), default="", server_default="")
    # 结构化对象引用，随类型不同：k8s {cluster_id,namespace,kind,name} / db {db_connection_id} / ...
    target_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending", server_default="pending", index=True)
    # 业务结果（2026-12-09 统一）：in_progress / healed / recovered / awaiting_approval /
    # ticketed / manual_required / diagnosis_failed
    outcome: Mapped[str] = mapped_column(String(24), nullable=False, default="in_progress", server_default="in_progress", index=True)
    outcome_reason: Mapped[str] = mapped_column(Text, default="", server_default="")
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    confidence: Mapped[float] = mapped_column(Numeric(4, 3), nullable=False, default=0, server_default="0")
    conclusion: Mapped[str | None] = mapped_column(Text, nullable=True)
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    cause_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    action_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    alert_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True, index=True)
    # R2：告警去重键（同一活跃故障只保留一条未结束 Run；冗余自 alerts.dedup_key）
    dedup_key: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    ticket_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True, index=True)
    project_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    created_by: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now()
    )


class AgentStep(Base):
    __tablename__ = "agent_steps"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    # P5：调用树父步骤（根步骤为空）
    parent_step_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True, index=True)
    seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # coord / app / metric / log / db / kb / exec / synth ...
    agent: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    call_no: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    depth: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="running", server_default="running", index=True)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    tool: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # P5：调用参数 / 返回 / Token 消耗
    params_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    result_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
