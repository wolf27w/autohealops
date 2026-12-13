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


# ============ 可见性单一入口（A1，2026-12-12） ============
# 规则：列表/统计/详情过滤统一用 visible_scope() + scope_*_conds()；
#       动作鉴权统一用 can()。路由里不再手写 role 判断与 or_() 条件。

from dataclasses import dataclass  # noqa: E402

from app.services import user_permission_service as _perm  # noqa: E402


@dataclass(frozen=True)
class Scope:
    """用户可见范围。字段为 None 表示「不限制」（仅 admin）。"""

    is_admin: bool
    cluster_ids: set[int] | None
    ns_by_cluster: dict[int, set[str] | None] | None
    db_ids: set[int] | None
    project_ids: set[int] | None


async def visible_scope(user) -> Scope:
    """一次查齐用户的可见范围（集群/命名空间/数据库/项目）。"""
    if _role_of(user) == "admin":
        return Scope(True, None, None, None, None)
    cids = await _perm.visible_cluster_ids(user)
    ns_map = await _perm.visible_cluster_namespaces(user)
    dbids = await _perm.visible_db_ids(user)
    pids = await _perm.visible_project_ids(user)
    return Scope(
        False,
        set(cids or []),
        ns_map,
        set(dbids or []),
        set(pids or []),
    )


def cluster_ids_of(scope: Scope) -> list[int] | None:
    """集群 id 列表（None = 不限制，仅 admin）。"""
    return None if scope.cluster_ids is None else sorted(scope.cluster_ids)


def project_ids_of(scope: Scope) -> list[int] | None:
    """项目 id 列表（None = 不限制，仅 admin）。"""
    return None if scope.project_ids is None else sorted(scope.project_ids)


def db_ids_of(scope: Scope) -> list[int] | None:
    """数据库连接 id 列表（None = 不限制，仅 admin）。"""
    return None if scope.db_ids is None else sorted(scope.db_ids)


def ns_map_of(scope: Scope) -> dict[int, set[str] | None] | None:
    """集群 → 可见 namespace 映射（None = 不限制，仅 admin）。"""
    return scope.ns_by_cluster


def scope_cluster_conds(scope: Scope, column) -> list:
    """集群列过滤条件（空列表 = 不限制）。"""
    if scope.cluster_ids is None:
        return []
    if not scope.cluster_ids:
        return [column.in_([-1])]
    return [column.in_(sorted(scope.cluster_ids))]


def scope_alert_conds(scope: Scope, alert_model) -> list:
    """告警表过滤条件（按 cluster_id；空集合 → 永不匹配）。"""
    if scope.cluster_ids is None:
        return []
    if not scope.cluster_ids:
        return [alert_model.id == -1]
    return [alert_model.cluster_id.in_(sorted(scope.cluster_ids))]


def scope_db_conds(scope: Scope, column) -> list:
    """数据库连接列过滤条件（空列表 = 不限制）。"""
    if scope.db_ids is None:
        return []
    if not scope.db_ids:
        return [column.in_([-1])]
    return [column.in_(sorted(scope.db_ids))]


def allowed_namespaces(scope: Scope, cluster_id: int) -> set[str] | None:
    """该集群下允许的 namespace；None = 不限制，空集 = 完全不可见。"""
    if scope.is_admin or scope.ns_by_cluster is None:
        return None
    if int(cluster_id) not in scope.ns_by_cluster:
        return set()
    return scope.ns_by_cluster[int(cluster_id)]


async def can(user, action: str = "read", *, cluster_id: int | None = None,
              namespace: str = "", db_connection_id: int | None = None) -> bool:
    """动作鉴权统一入口（包装既有 check_*，语义不变）。"""
    if cluster_id is not None:
        return await _perm.check_cluster_permission(user, int(cluster_id), namespace or "", action)
    if db_connection_id is not None:
        return await _perm.check_db_permission(user, int(db_connection_id), action)
    return _role_of(user) == "admin"


async def alert_visible_conds(user) -> list | None:
    """非 admin 的 Alert 可见条件（集群+namespace / DB 名匹配）；admin 返回 None。

    统一口径：告警表没有 project_id，只能按「可见集群+ns」和「可见库名」判定。
    """
    from sqlalchemy import and_, select

    from app.models import Alert, DBConnection

    sc = await visible_scope(user)
    if sc.is_admin:
        return None
    conds: list = []
    for cid, ns_set in (sc.ns_by_cluster or {}).items():
        if ns_set is None:
            conds.append(Alert.cluster_id == cid)
        elif ns_set:
            conds.append(and_(Alert.cluster_id == cid, Alert.namespace.in_(sorted(ns_set))))
    if sc.db_ids:
        async with async_session() as session:
            names = list((await session.execute(
                select(DBConnection.name).where(DBConnection.id.in_(sorted(sc.db_ids)))
            )).scalars())
        if names:
            conds.append(and_(Alert.cluster_id.is_(None), Alert.resource_name.in_(names)))
    return conds
