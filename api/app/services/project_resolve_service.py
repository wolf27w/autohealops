# -*- coding: utf-8 -*-
"""资源 → 项目唯一归属解析与兜底路由服务

按资源标识（集群+命名空间 / 主机 / 数据库连接 / 应用）反查唯一主归属项目；
多项目绑定同一资源时按绑定记录 id ASC 取最早绑定项作为唯一主归属；
未命中归属时返回 None，由调用方兜底归平台全局运维。
"""
from sqlalchemy import select

from app.core.database import async_session
from app.models.project import (
    Project,
    ProjectAppEnv,
    ProjectClusterNS,
    ProjectDBConnection,
    ProjectHost,
    UserProjectPermission,
)
from app.models.user import User


async def resolve_project_id(
    *,
    cluster_id: int | None = None,
    namespace: str | None = None,
    host_id: int | None = None,
    db_conn_id: int | None = None,
    app_id: int | None = None,
) -> int | None:
    """按传入的资源标识依次反查唯一主归属项目 ID。

    多项目绑定同一资源时按绑定表 id ASC 取最早绑定项作为唯一主归属；
    查不到返回 None（由调用方兜底归平台全局运维）。
    """
    ns = (namespace or "").strip()
    if not (
        (cluster_id is not None and ns)
        or host_id is not None
        or db_conn_id is not None
        or app_id is not None
    ):
        return None

    async with async_session() as session:
        if cluster_id is not None and ns:
            pid = await session.scalar(
                select(ProjectClusterNS.project_id)
                .where(
                    ProjectClusterNS.cluster_id == cluster_id,
                    ProjectClusterNS.namespace == ns,
                )
                .order_by(ProjectClusterNS.id.asc())
                .limit(1)
            )
            if pid is not None:
                return int(pid)

        if host_id is not None:
            pid = await session.scalar(
                select(ProjectHost.project_id)
                .where(ProjectHost.host_id == host_id)
                .order_by(ProjectHost.id.asc())
                .limit(1)
            )
            if pid is not None:
                return int(pid)

        if db_conn_id is not None:
            pid = await session.scalar(
                select(ProjectDBConnection.project_id)
                .where(ProjectDBConnection.db_connection_id == db_conn_id)
                .order_by(ProjectDBConnection.id.asc())
                .limit(1)
            )
            if pid is not None:
                return int(pid)

        if app_id is not None:
            pid = await session.scalar(
                select(ProjectAppEnv.project_id)
                .where(ProjectAppEnv.application_id == app_id)
                .order_by(ProjectAppEnv.id.asc())
                .limit(1)
            )
            if pid is not None:
                return int(pid)

    return None


async def resolve_project_notify_target(project_id: int | None) -> dict:
    """解析项目的通知配置、审批流程与项目管理员列表；缺失时标记兜底全局路由。"""
    if project_id is None:
        return {
            "project_id": None,
            "notify_config_id": None,
            "approval_flow_id": None,
            "managers": [],
            "fallback_global": True,
        }

    async with async_session() as session:
        project = await session.scalar(
            select(Project).where(Project.id == project_id)
        )
        if project is None:
            return {
                "project_id": project_id,
                "notify_config_id": None,
                "approval_flow_id": None,
                "managers": [],
                "fallback_global": True,
            }

        rows = await session.execute(
            select(User.username)
            .join(UserProjectPermission, UserProjectPermission.user_id == User.id)
            .where(
                UserProjectPermission.project_id == project.id,
                UserProjectPermission.permission == "manager",
                User.is_active.is_(True),
            )
            .order_by(UserProjectPermission.id.asc())
        )
        managers: list[str] = []
        seen: set[str] = set()
        for username in rows.scalars():
            if username and username not in seen:
                seen.add(username)
                managers.append(username)

        return {
            "project_id": project.id,
            "notify_config_id": project.notify_config_id,
            "approval_flow_id": project.approval_flow_id,
            "managers": managers,
            "fallback_global": project.notify_config_id is None,
        }
