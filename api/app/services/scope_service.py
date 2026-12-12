# -*- coding: utf-8 -*-
"""角色契约：当前用户的项目范围与能力（三视角基础）

- user_projects(user)：用户可见项目列表 [{id, name, role}]，role ∈ read/operate/manager
  admin 隐式拥有全部项目，role 统一为 manager
- has_project(user)：是否至少属于一个项目（admin 有项目时为 True）

注意：这里只做「读契约」，不替代既有资源级鉴权
（`user_permission_service.check_cluster_permission` 等仍以自身逻辑为准）。
"""
from sqlalchemy import select

from app.core.database import async_session
from app.models import Project, UserProjectPermission

# 项目成员三级权限（历史数据里可能有 manage，归一到 manager）
_ROLE_ALIAS = {"manage": "manager"}


def _normalize_role(value: str | None) -> str:
    role = (value or "read").strip().lower()
    return _ROLE_ALIAS.get(role, role if role in ("read", "operate", "manager") else "read")


def _role_of(user) -> str:
    return (getattr(user, "role", "") or "").strip().lower()


async def user_projects(user) -> list[dict]:
    """返回用户的项目列表：[{"id": int, "name": str, "role": "read|operate|manager"}]"""
    async with async_session() as session:
        if _role_of(user) == "admin":
            result = await session.execute(select(Project).order_by(Project.id.asc()))
            return [
                {"id": p.id, "name": p.name, "role": "manager"}
                for p in result.scalars()
            ]

        result = await session.execute(
            select(UserProjectPermission.project_id, UserProjectPermission.permission, Project.name)
            .join(Project, Project.id == UserProjectPermission.project_id)
            .where(UserProjectPermission.user_id == user.id)
            .order_by(Project.id.asc())
        )
        rows = result.all()

    # 同一项目多条授权时取最高权限（manager > operate > read）
    weight = {"read": 1, "operate": 2, "manager": 3}
    best: dict[int, dict] = {}
    for project_id, permission, name in rows:
        role = _normalize_role(permission)
        current = best.get(project_id)
        if current is None or weight[role] > weight[current["role"]]:
            best[project_id] = {"id": project_id, "name": name, "role": role}
    return [best[pid] for pid in sorted(best)]


async def has_project(user) -> bool:
    """是否至少属于一个项目（admin 取决于平台是否存在项目）"""
    return bool(await user_projects(user))
