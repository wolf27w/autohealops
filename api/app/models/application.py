# -*- coding: utf-8 -*-
"""应用登记模型（C1）：统一登记 K8s / Docker / Swarm / JAR 四种运行时。

target_json 结构见 docs/PHASE1-IMPLEMENTATION-SPEC.md 5.2：
- k8s    : {cluster_id, namespace, kind, name}
- docker : {endpoint_id, container_name}
- swarm  : {endpoint_id, service_name}
- jar    : {host_id, unit_name | jar_path}

平台只做登记与权限归属；真正的启停/健康探测在 Phase 2 的 runtime adapter 里实现。
"""
from datetime import datetime

from sqlalchemy import DateTime, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class Application(Base):
    """应用（跨 runtime 统一模型）"""

    __tablename__ = "applications"
    __table_args__ = (
        UniqueConstraint("project_id", "name", "runtime_type", name="uq_app_project_name_runtime"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    environment: Mapped[str] = mapped_column(String(32), default="", server_default="")
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    # k8s / docker / swarm / jar
    runtime_type: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    target_json: Mapped[str] = mapped_column(Text, nullable=False)
    health_check_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    log_path: Mapped[str] = mapped_column(String(500), default="", server_default="")
    config_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # unknown / ok / unreachable
    status: Mapped[str] = mapped_column(String(16), default="unknown", server_default="unknown", index=True)
    created_by: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now()
    )
