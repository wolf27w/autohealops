# -*- coding: utf-8 -*-
"""用户与权限矩阵（聚合视图，2026-12-13）

一次查询拿全「用户 → 项目角色 / 直接集群授权数 / 直接库授权数」，
供平台「用户与权限矩阵」页展示。仅 admin 可访问。
"""
from fastapi import APIRouter, Depends
from sqlalchemy import func, select

from app.core.database import async_session
from app.middleware.permission import require_admin
from app.models import (
    Project,
    User,
    UserClusterPermission,
    UserDBConnection,
    UserProjectPermission,
)

router = APIRouter(prefix="/api/v1")


@router.get("/access-matrix")
async def access_matrix(user=Depends(require_admin)):
    async with async_session() as session:
        # 1) 全部用户（按用户名排序）
        rows = await session.execute(select(User).order_by(User.username))
        users = list(rows.scalars())

        # 2) 项目授权一次查全（user_id -> [{id,name,role}]）
        proj_rows = await session.execute(
            select(
                UserProjectPermission.user_id,
                UserProjectPermission.permission,
                Project.id,
                Project.name,
            )
            .join(Project, Project.id == UserProjectPermission.project_id)
            .order_by(Project.name)
        )
        projects_map: dict[int, list[dict]] = {}
        for user_id, permission, project_id, project_name in proj_rows:
            projects_map.setdefault(user_id, []).append(
                {"id": project_id, "name": project_name, "role": permission}
            )

        # 3) 直接集群授权数（group by user_id）
        cluster_rows = await session.execute(
            select(UserClusterPermission.user_id, func.count(UserClusterPermission.id))
            .group_by(UserClusterPermission.user_id)
        )
        cluster_map = {uid: int(cnt) for uid, cnt in cluster_rows}

        # 4) 直接库授权数（group by user_id）
        db_rows = await session.execute(
            select(UserDBConnection.user_id, func.count(UserDBConnection.id))
            .group_by(UserDBConnection.user_id)
        )
        db_map = {uid: int(cnt) for uid, cnt in db_rows}

    data = [
        {
            "id": u.id,
            "username": u.username,
            "role": u.role,
            "email": u.email or "",
            "is_active": bool(u.is_active),
            "projects": projects_map.get(u.id, []),
            "direct_cluster_count": cluster_map.get(u.id, 0),
            "direct_db_count": db_map.get(u.id, 0),
        }
        for u in users
    ]
    return {"code": 200, "message": "success", "data": {"users": data}}
