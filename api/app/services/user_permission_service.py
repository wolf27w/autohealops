# -*- coding: utf-8 -*-
"""资源级授权服务：集群+namespace 授权、数据库连接授权、告警订阅

admin 隐式全量；operator/viewer/developer 按授权表判断。
"""
from sqlalchemy import select

from app.core.database import async_session
from app.models import (
    AlertSubscription,
    Application,
    ProjectAppEnv,
    ProjectClusterNS,
    ProjectDBConnection,
    ProjectHost,
    User,
    UserClusterPermission,
    UserDBConnection,
    UserProjectPermission,
)

# 权限级别权重：operate 覆盖 read，manage/manager 覆盖 operate
# manager = 项目管理员（项目成员三级之一），权重等同 manage，覆盖 operate/read
_PERM_WEIGHT = {"read": 1, "operate": 2, "manage": 3, "manager": 3}


async def check_cluster_permission(user, cluster_id: int, namespace: str = "", required: str = "read",
                                   allow_any_namespace: bool = False) -> bool:
    """检查用户对集群/namespace 的权限（admin 全量通过）；直接授权 ∪ 项目授权取最高

    required: read | operate
    - namespace 非空：校验该 namespace（授权条目 namespace 为空=全集群匹配）
    - namespace 为空：表示**集群级**操作，只认集群级授权（namespace 为空的条目）；
      默认不再"任意一个 namespace 有权限就放行"（K8S-02 越权修复）。
      allow_any_namespace=True 仅限明确需要跨 ns 聚合且由调用方自行按范围过滤的场景。
    """
    if user.role == "admin":
        return True
    required_w = _PERM_WEIGHT.get(required, 1)
    async with async_session() as session:
        result = await session.execute(
            select(UserClusterPermission).where(
                UserClusterPermission.user_id == user.id,
                UserClusterPermission.cluster_id == cluster_id,
            )
        )
        perms = list(result.scalars())
    for p in perms:
        if namespace:
            # 指定 namespace 时，跳过不匹配的授权条目（空=全集群匹配）
            if p.namespace and p.namespace != namespace:
                continue
        else:
            # 集群级操作：只认集群级授权（namespace 为空），除非显式允许任意 ns
            if p.namespace and not allow_any_namespace:
                continue
        if _PERM_WEIGHT.get(p.permission, 0) >= required_w:
            return True
    # 项目授权：用户被授权的项目里，关联了该集群（+namespace）即算有权限
    async with async_session() as session:
        query = (
            select(UserProjectPermission.permission)
            .join(ProjectClusterNS, ProjectClusterNS.project_id == UserProjectPermission.project_id)
            .where(
                UserProjectPermission.user_id == user.id,
                ProjectClusterNS.cluster_id == cluster_id,
            )
        )
        if namespace:
            query = query.where(ProjectClusterNS.namespace == namespace)
        elif not allow_any_namespace:
            # 集群级操作：项目授权条目都是具体 namespace，不能作为集群级授权
            query = query.where(ProjectClusterNS.namespace == "")
        result = await session.execute(query)
        proj_perms = [row[0] for row in result.all()]
    for p in proj_perms:
        if _PERM_WEIGHT.get(p, 0) >= required_w:
            return True
    return False


async def check_db_permission(user, db_connection_id: int, required: str = "read") -> bool:
    """检查用户对数据库连接的权限（admin 全量）；直接授权 ∪ 项目授权取最高"""
    if user.role == "admin":
        return True
    required_w = _PERM_WEIGHT.get(required, 1)
    async with async_session() as session:
        result = await session.execute(
            select(UserDBConnection).where(
                UserDBConnection.user_id == user.id,
                UserDBConnection.db_connection_id == db_connection_id,
            )
        )
        perm = result.scalar_one_or_none()
    if perm and _PERM_WEIGHT.get(perm.permission, 0) >= required_w:
        return True
    # 项目授权：用户被授权的项目里，关联了该数据库实例即算有权限
    async with async_session() as session:
        result = await session.execute(
            select(UserProjectPermission.permission)
            .join(ProjectDBConnection, ProjectDBConnection.project_id == UserProjectPermission.project_id)
            .where(
                UserProjectPermission.user_id == user.id,
                ProjectDBConnection.db_connection_id == db_connection_id,
            )
        )
        proj_perms = [row[0] for row in result.all()]
    for p in proj_perms:
        if _PERM_WEIGHT.get(p, 0) >= required_w:
            return True
    return False


# ============ A3：统一 PDP（Phase 1） ============

RESOURCE_TYPES = ("cluster_ns", "host", "db", "app")
ACTIONS = ("read", "operate", "manage")


async def visible_project_ids(user) -> list[int] | None:
    """用户可见项目；admin 返回 None（全部）。"""
    if user.role == "admin":
        return None
    async with async_session() as session:
        result = await session.execute(
            select(UserProjectPermission.project_id)
            .where(UserProjectPermission.user_id == user.id)
            .distinct()
        )
        return [row[0] for row in result.all()]


async def visible_host_ids(user) -> list[int] | None:
    """用户可见主机 = 被授权项目绑定的主机；admin 全部。未绑定主机仅 admin 可见。"""
    if user.role == "admin":
        return None
    async with async_session() as session:
        result = await session.execute(
            select(ProjectHost.host_id)
            .join(UserProjectPermission, UserProjectPermission.project_id == ProjectHost.project_id)
            .where(UserProjectPermission.user_id == user.id)
            .distinct()
        )
        return [row[0] for row in result.all()]


async def visible_app_ids(user) -> list[int] | None:
    """用户可见应用 = 被授权项目绑定的应用；admin 全部。"""
    if user.role == "admin":
        return None
    async with async_session() as session:
        result = await session.execute(
            select(ProjectAppEnv.application_id)
            .join(UserProjectPermission, UserProjectPermission.project_id == ProjectAppEnv.project_id)
            .where(UserProjectPermission.user_id == user.id)
            .distinct()
        )
        return [row[0] for row in result.all()]


async def visible_db_ids(user) -> list[int] | None:
    """用户可见数据库 = 直接授权 ∪ 项目绑定；admin 全部。"""
    if user.role == "admin":
        return None
    async with async_session() as session:
        direct = (await session.execute(
            select(UserDBConnection.db_connection_id).where(UserDBConnection.user_id == user.id)
        )).all()
        project = (await session.execute(
            select(ProjectDBConnection.db_connection_id)
            .join(UserProjectPermission, UserProjectPermission.project_id == ProjectDBConnection.project_id)
            .where(UserProjectPermission.user_id == user.id)
        )).all()
    return list({row[0] for row in direct} | {row[0] for row in project})


async def has_project_resource_grant(user, resource_type: str, resource_id: int,
                                   action: str = "read") -> bool:
    """A3：只按项目绑定 + 项目角色判断（供 hosts 旧分组 ACL 做并集回退）。"""
    if user.role == "admin":
        return True
    return await _project_binding_grants(
        user, resource_type, int(resource_id), _PERM_WEIGHT.get(action, 1)
    )


# 兼容旧调用名
async def get_visible_cluster_ids(user) -> list[int] | None:
    return await visible_cluster_ids(user)


async def visible_cluster_ids(user) -> list[int] | None:
    """用户可见集群 = 直接授权 ∪ 项目关联；admin 全部。"""
    if user.role == "admin":
        return None
    async with async_session() as session:
        direct = (await session.execute(
            select(UserClusterPermission.cluster_id).where(UserClusterPermission.user_id == user.id)
        )).all()
        project = (await session.execute(
            select(ProjectClusterNS.cluster_id)
            .join(UserProjectPermission, UserProjectPermission.project_id == ProjectClusterNS.project_id)
            .where(UserProjectPermission.user_id == user.id)
        )).all()
    return list({row[0] for row in direct} | {row[0] for row in project})


async def visible_cluster_namespaces(user) -> dict[int, set[str] | None] | None:
    """返回用户可见的集群与命名空间映射；admin 返回 None（全部可见）。

    返回结构：{cluster_id: None（全集群可见） | set[str]（仅指定 namespace 集合）}。
    """
    if getattr(user, "role", None) == "admin":
        return None
    scope: dict[int, set[str] | None] = {}
    async with async_session() as session:
        direct = (await session.execute(
            select(UserClusterPermission.cluster_id, UserClusterPermission.namespace)
            .where(UserClusterPermission.user_id == user.id)
        )).all()
        project = (await session.execute(
            select(ProjectClusterNS.cluster_id, ProjectClusterNS.namespace)
            .join(UserProjectPermission, UserProjectPermission.project_id == ProjectClusterNS.project_id)
            .where(UserProjectPermission.user_id == user.id)
        )).all()
    for cid, ns in list(direct) + list(project):
        if cid is None:
            continue
        cid = int(cid)
        ns_str = (ns or "").strip()
        if not ns_str:
            scope[cid] = None
        elif cid not in scope:
            scope[cid] = {ns_str}
        elif scope[cid] is not None:
            scope[cid].add(ns_str)
    return scope


async def can_access_alert(user, alert, required: str = "read") -> bool:
    """校验用户对单条告警的访问/操作权限；admin 全量放行。"""
    if getattr(user, "role", None) == "admin":
        return True
    if alert is None:
        return False
    cid = getattr(alert, "cluster_id", None)
    ns = (getattr(alert, "namespace", "") or "").strip()
    if cid:
        return await check_cluster_permission(user, int(cid), ns, required=required)
    res_name = (getattr(alert, "resource_name", "") or "").strip()
    if not res_name:
        return False
    db_ids = await visible_db_ids(user)
    if not db_ids:
        return False
    from app.models import DBConnection
    async with async_session() as session:
        rows = (await session.execute(
            select(DBConnection.id).where(
                DBConnection.id.in_(db_ids),
                DBConnection.name == res_name,
            )
        )).scalars().all()
    for db_id in rows:
        if await check_db_permission(user, int(db_id), required=required):
            return True
    return False


async def get_project_role(user, project_id: int) -> str | None:
    """用户在项目内的角色（read/operate/manager）；非成员返回 None。"""
    async with async_session() as session:
        result = await session.execute(
            select(UserProjectPermission.permission).where(
                UserProjectPermission.user_id == user.id,
                UserProjectPermission.project_id == project_id,
            )
        )
        return result.scalars().first()


async def check_permission(user, project_id: int, resource_type: str, resource_id: int,
                           action: str = "read", namespace: str = "") -> bool:
    """统一 PDP（A3）：admin 全量；直接 ACL ∪ 项目 ACL 取最高。

    - resource_type: cluster_ns / host / db / app
    - cluster_ns 走 check_cluster_permission（含 namespace 粒度；集群级操作只认集群级授权）
    - 资源未绑定任何项目 → 仅 admin（由“找不到项目绑定”自然满足）
    - 项目内权限 = min(项目角色权重, 绑定权限权重)
    """
    if user.role == "admin":
        return True
    if resource_type not in RESOURCE_TYPES:
        return False
    required_w = _PERM_WEIGHT.get(action, 1)

    if resource_type == "cluster_ns":
        return await check_cluster_permission(user, int(resource_id), namespace=namespace, required=action)

    if resource_type == "db":
        if await check_db_permission(user, int(resource_id), required=action):
            return True
        return await _project_binding_grants(user, "db", int(resource_id), required_w)

    if project_id:
        role = await get_project_role(user, project_id)
        if role and _PERM_WEIGHT.get(role, 0) >= required_w:
            # 项目角色达标，且资源确实绑定在该项目
            if await _resource_bound_to_project(resource_type, int(resource_id), project_id):
                return True
    return await _project_binding_grants(user, resource_type, int(resource_id), required_w)


async def _resource_bound_to_project(resource_type: str, resource_id: int, project_id: int) -> bool:
    async with async_session() as session:
        if resource_type == "host":
            row = (await session.execute(
                select(ProjectHost.id).where(
                    ProjectHost.project_id == project_id, ProjectHost.host_id == resource_id,
                )
            )).first()
        elif resource_type == "app":
            row = (await session.execute(
                select(ProjectAppEnv.id).where(
                    ProjectAppEnv.project_id == project_id, ProjectAppEnv.application_id == resource_id,
                )
            )).first()
        elif resource_type == "db":
            row = (await session.execute(
                select(ProjectDBConnection.id).where(
                    ProjectDBConnection.project_id == project_id, ProjectDBConnection.db_connection_id == resource_id,
                )
            )).first()
        elif resource_type == "cluster_ns":
            row = (await session.execute(
                select(ProjectClusterNS.id).where(
                    ProjectClusterNS.project_id == project_id, ProjectClusterNS.cluster_id == resource_id,
                )
            )).first()
        else:
            return False
    return row is not None


async def _project_binding_grants(user, resource_type: str, resource_id: int, required_w: int) -> bool:
    """按项目绑定 + 项目角色判断（取最高：min(角色权重, 绑定权限权重)）。"""
    if resource_type not in ("host", "app", "db"):
        return False
    async with async_session() as session:
        if resource_type == "host":
            rows = (await session.execute(
                select(UserProjectPermission.permission, ProjectHost.permission)
                .join(ProjectHost, ProjectHost.project_id == UserProjectPermission.project_id)
                .where(UserProjectPermission.user_id == user.id, ProjectHost.host_id == resource_id)
            )).all()
        elif resource_type == "app":
            rows = (await session.execute(
                select(UserProjectPermission.permission, ProjectAppEnv.permission)
                .join(ProjectAppEnv, ProjectAppEnv.project_id == UserProjectPermission.project_id)
                .where(UserProjectPermission.user_id == user.id, ProjectAppEnv.application_id == resource_id)
            )).all()
        else:
            rows = (await session.execute(
                select(UserProjectPermission.permission)
                .join(ProjectDBConnection, ProjectDBConnection.project_id == UserProjectPermission.project_id)
                .where(UserProjectPermission.user_id == user.id,
                       ProjectDBConnection.db_connection_id == resource_id)
            )).all()
    for row in rows:
        role_w = _PERM_WEIGHT.get(row[0], 0)
        bind_w = _PERM_WEIGHT.get(row[1], role_w) if len(row) > 1 else role_w
        if min(role_w, bind_w) >= required_w:
            return True
    return False


async def resolve_project_managers(cluster_id: int, namespace: str) -> list:
    """查某集群+namespace 的项目管理员（项目成员 manager），高风险双人审批的第二人来源。

    命中条件：用户在某个项目为 manager，且该项目关联了该 cluster_id + namespace。
    返回 User 对象列表（去重）。
    """
    async with async_session() as session:
        result = await session.execute(
            select(User)
            .join(UserProjectPermission, UserProjectPermission.user_id == User.id)
            .join(ProjectClusterNS, ProjectClusterNS.project_id == UserProjectPermission.project_id)
            .where(
                UserProjectPermission.permission == "manager",
                ProjectClusterNS.cluster_id == cluster_id,
                ProjectClusterNS.namespace == namespace,
                User.is_active.is_(True),
            )
            .distinct()
        )
        return list(result.scalars())


async def list_subscriptions(user_id: int) -> list[AlertSubscription]:
    """用户告警订阅列表"""
    async with async_session() as session:
        result = await session.execute(
            select(AlertSubscription).where(AlertSubscription.user_id == user_id).order_by(AlertSubscription.id.desc())
        )
        return list(result.scalars())


async def get_subscribed_users(cluster_id: int, namespace: str, subscribe_type: str) -> list[int]:
    """查某 cluster+namespace 的订阅用户（告警通知用）"""
    async with async_session() as session:
        result = await session.execute(
            select(AlertSubscription.user_id).where(
                AlertSubscription.cluster_id == cluster_id,
                AlertSubscription.namespace == namespace,
                AlertSubscription.enabled.is_(True),
                AlertSubscription.subscribe_type.in_([subscribe_type, "both"]),
            ).distinct()
        )
        return [row[0] for row in result.all()]
