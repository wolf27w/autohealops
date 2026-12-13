# -*- coding: utf-8 -*-
"""数据库同步任务（R17，MySQL → MySQL 单向）

口径（老板 2026-12-13 默认）：
- 只做 MySQL 系 → MySQL 系，单向 source → target；
- 同名主键冲突以源库为准（upsert / source wins）；
- 表清单显式配置，不自动同步整库。
"""
from datetime import datetime

from sqlalchemy import DateTime, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class DBSyncTask(Base):
    __tablename__ = "db_sync_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    source_conn_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    target_conn_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    # JSON 数组：["db.table", ...]；空 = 不同步
    tables: Mapped[str] = mapped_column(Text, default="[]")
    # idle / running / success / failed
    status: Mapped[str] = mapped_column(String(16), default="idle", server_default="idle", index=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # JSON：{table: {read, written, skipped, error}}
    last_result: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
