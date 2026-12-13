# -*- coding: utf-8 -*-
"""虚拟机应用（R41 vm-app）：VM 上运行的服务/进程纳管

口径（老板 2026-12-13 默认）：
- 资产两级：Host（已纳管主机/VM）→ VmApp（VM 上的应用/服务）；
- 首批只做只读探测：进程、systemd、日志、磁盘；
- 处置动作后续接入审批，不在本模型直接存命令。
"""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class VmApp(Base):
    __tablename__ = "vm_apps"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    host_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    # systemd 服务名（如 nginx / myapp.service）；空 = 非 systemd 托管
    service_unit: Mapped[str] = mapped_column(String(100), default="")
    deploy_dir: Mapped[str] = mapped_column(String(300), default="")
    # JSON 数组：允许读取的日志路径（探针只允许读这些路径）
    log_paths: Mapped[str] = mapped_column(Text, default="[]")
    # JSON 数组：端口号
    ports: Mapped[str] = mapped_column(Text, default="[]")
    description: Mapped[str] = mapped_column(String(300), default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    created_by: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
