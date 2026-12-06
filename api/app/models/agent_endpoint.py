# -*- coding: utf-8 -*-
"""统一 Agent 接入注册表（B1）：K8s / Docker / Swarm / Host 四种 runtime。

K8s 仍以 clusters 为事实源，本表单向同步（clusters → agent_endpoints）；
Docker/Swarm/Host 的 endpoint 记录本表是唯一来源。
"""
from datetime import datetime

from sqlalchemy import DateTime, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class AgentEndpoint(Base):
    """Agent 接入端点（token 只在创建/轮换时明文返回一次，落库仅存 sha256）"""

    __tablename__ = "agent_endpoints"
    __table_args__ = (UniqueConstraint("name", name="uq_agent_endpoint_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # k8s / docker / swarm / host
    runtime_type: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    project_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    environment: Mapped[str] = mapped_column(String(32), default="", server_default="")
    # pending / connected / disconnected / revoked / expired
    status: Mapped[str] = mapped_column(String(20), default="pending", server_default="pending", index=True)
    token_hash: Mapped[str] = mapped_column(String(128), default="", server_default="")
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    version: Mapped[str] = mapped_column(String(50), default="", server_default="")
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    target_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    labels_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    cluster_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
