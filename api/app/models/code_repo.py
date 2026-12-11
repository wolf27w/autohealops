# -*- coding: utf-8 -*-
"""代码仓库与安全扫描/插件升级任务模型"""
from datetime import datetime

from sqlalchemy import DateTime, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class CodeRepository(Base):
    """项目关联的代码仓库配置"""

    __tablename__ = "code_repositories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    repo_url: Mapped[str] = mapped_column(String(500), nullable=False)
    default_branch: Mapped[str] = mapped_column(
        String(100), default="main", server_default="main"
    )
    # 认证方式：token / ssh / basic
    auth_type: Mapped[str] = mapped_column(
        String(20), default="token", server_default="token"
    )
    encrypted_credential: Mapped[str] = mapped_column(
        Text, nullable=True, default=""
    )
    last_scan_status: Mapped[str] = mapped_column(
        String(32), default="never", server_default="never"
    )
    last_scan_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class SecurityScanTask(Base):
    """安全扫描与依赖插件升级验证任务"""

    __tablename__ = "security_scan_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    repo_id: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    project_id: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    # 任务类型：sast / sca / plugin_upgrade
    task_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    target_plugin: Mapped[str] = mapped_column(
        String(200), default="", server_default=""
    )
    target_version: Mapped[str] = mapped_column(
        String(64), default="", server_default=""
    )
    work_branch: Mapped[str] = mapped_column(
        String(128), default="", server_default=""
    )
    status: Mapped[str] = mapped_column(
        String(32), default="pending", server_default="pending", index=True
    )
    sbom_json: Mapped[str] = mapped_column(Text, nullable=True, default="")
    report_json: Mapped[str] = mapped_column(Text, nullable=True, default="")
    pr_url: Mapped[str] = mapped_column(String(500), default="", server_default="")
    created_by: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
