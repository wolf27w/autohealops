# -*- coding: utf-8 -*-
"""项目管理 API：项目 CRUD + 资源关联（集群 namespace/数据库实例）+ 用户授权

一个项目聚合一个业务应用在多环境（不同集群）的指定 namespace 和数据库实例，
授权给用户后，用户自动获得项目内全部资源的访问与诊断权限。
"""
from fastapi import APIRouter, Depends
from sqlalchemy import select

from app.core.database import async_session
from app.middleware.permission import require_admin, require_any_user
from app.models import (
    Application,
    Cluster,
    DBConnection,
    Host,
    Project,
    ProjectAppEnv,
    ProjectClusterNS,
    ProjectDBConnection,
    ProjectHost,
    User,
    UserProjectPermission,
)

router = APIRouter(prefix="/api/v1")


def _project_dict(
    p: Project,
    cluster_ns_count: int = 0,
    db_count: int = 0,
    user_count: int = 0,
    host_count: int = 0,
    my_role: str | None = None,
) -> dict:
    d = {
        "id": p.id, "name": p.name, "description": p.description,
        "notify_config_id": p.notify_config_id,
        "approval_flow_id": p.approval_flow_id,
        "cluster_ns_count": cluster_ns_count, "db_count": db_count, "user_count": user_count,
        "host_count": host_count,
        "created_at": str(p.created_at),
    }
    if my_role is not None:
        d["my_role"] = my_role
    return d


async def _project_stats(project_id: int) -> tuple[int, int, int]:
    async with async_session() as session:
        cn = (await session.execute(
            select(ProjectClusterNS.id).where(ProjectClusterNS.project_id == project_id)
        )).all()
        db = (await session.execute(
            select(ProjectDBConnection.id).where(ProjectDBConnection.project_id == project_id)
        )).all()
        us = (await session.execute(
            select(UserProjectPermission.id).where(UserProjectPermission.project_id == project_id)
        )).all()
    return len(cn), len(db), len(us)


async def _can_manage_project(user, project_id: int) -> bool:
    """项目资源绑定：admin 或项目 manager（A3-3）。"""
    if user.role == "admin":
        return True
    async with async_session() as session:
        perm = (await session.execute(
            select(UserProjectPermission.permission).where(
                UserProjectPermission.project_id == project_id,
                UserProjectPermission.user_id == user.id,
            )
        )).scalars().first()
    return perm == "manager"


async def _audit_project(trace_id: str, snapshot: dict, detail: str) -> None:
    import json
    from app.services.audit_service import create_audit_record
    await create_audit_record(
        trace_id,
        trigger_snapshot=json.dumps(snapshot, ensure_ascii=False),
        execution_detail=detail,
    )


# ============ 项目 CRUD ============

@router.get("/projects")
async def list_projects(user=Depends(require_any_user)):
    """项目列表：admin 全量；普通用户只看自己被授权的项目（附带 my_role 与 host_count）"""
    role_map: dict[int, str] = {}
    host_counts: dict[int, int] = {}
    async with async_session() as session:
        if user.role == "admin":
            result = await session.execute(select(Project).order_by(Project.id.desc()))
            projects = list(result.scalars())
            for p in projects:
                role_map[p.id] = "manager"
        else:
            rows = (await session.execute(
                select(Project, UserProjectPermission.permission)
                .join(UserProjectPermission, UserProjectPermission.project_id == Project.id)
                .where(UserProjectPermission.user_id == user.id)
                .order_by(Project.id.desc())
            )).all()
            projects = []
            seen_pids: set[int] = set()
            for p, perm in rows:
                if p.id in seen_pids:
                    continue
                seen_pids.add(p.id)
                projects.append(p)
                role_map[p.id] = perm or "read"
        if projects:
            pids = [p.id for p in projects]
            h_rows = (await session.execute(
                select(ProjectHost.project_id).where(ProjectHost.project_id.in_(pids))
            )).all()
            for (pid,) in h_rows:
                host_counts[int(pid)] = host_counts.get(int(pid), 0) + 1
    data = []
    for p in projects:
        cn, db, us = await _project_stats(p.id)
        data.append(_project_dict(p, cn, db, us, host_count=host_counts.get(p.id, 0), my_role=role_map.get(p.id)))
    return {"code": 200, "message": "success", "data": data}


@router.post("/projects")
async def create_project(payload: dict, user=Depends(require_admin)):
    name = payload.get("name", "").strip()
    if not name:
        return {"code": 400, "message": "项目名称必填", "data": None}
    async with async_session() as session:
        exists = (await session.execute(select(Project).where(Project.name == name))).scalar_one_or_none()
        if exists:
            return {"code": 400, "message": "项目已存在", "data": None}
        p = Project(name=name, description=payload.get("description", ""), created_by=user.id,
                    notify_config_id=payload.get("notify_config_id"),
                    approval_flow_id=payload.get("approval_flow_id"))
        session.add(p)
        await session.commit()
        await session.refresh(p)
        return {"code": 200, "message": "success", "data": _project_dict(p)}


@router.put("/projects/{project_id}")
async def update_project(project_id: int, payload: dict, user=Depends(require_admin)):
    async with async_session() as session:
        p = await session.get(Project, project_id)
        if not p:
            return {"code": 404, "message": "项目不存在", "data": None}
        if payload.get("name"):
            p.name = payload["name"].strip()
        if "description" in payload:
            p.description = payload["description"]
        if "notify_config_id" in payload:
            p.notify_config_id = payload["notify_config_id"] or None
        if "approval_flow_id" in payload:
            p.approval_flow_id = payload["approval_flow_id"] or None
        await session.commit()
        await session.refresh(p)
    return {"code": 200, "message": "success", "data": _project_dict(p)}


@router.delete("/projects/{project_id}")
async def delete_project(project_id: int, user=Depends(require_admin)):
    """删除项目（连带删除资源关联与授权）"""
    async with async_session() as session:
        p = await session.get(Project, project_id)
        if not p:
            return {"code": 404, "message": "项目不存在", "data": None}
        await session.execute(__import__("sqlalchemy").delete(ProjectClusterNS).where(ProjectClusterNS.project_id == project_id))
        await session.execute(__import__("sqlalchemy").delete(ProjectDBConnection).where(ProjectDBConnection.project_id == project_id))
        await session.execute(__import__("sqlalchemy").delete(ProjectHost).where(ProjectHost.project_id == project_id))
        await session.execute(__import__("sqlalchemy").delete(ProjectAppEnv).where(ProjectAppEnv.project_id == project_id))
        await session.execute(__import__("sqlalchemy").delete(Application).where(Application.project_id == project_id))
        await session.execute(__import__("sqlalchemy").delete(UserProjectPermission).where(UserProjectPermission.project_id == project_id))
        await session.delete(p)
        await session.commit()
    return {"code": 200, "message": "success", "data": None}


# ============ 项目关联：集群+namespace ============

@router.get("/projects/{project_id}/cluster-ns")
async def list_project_cluster_ns(project_id: int, user=Depends(require_any_user)):
    if not await _can_read_project(user, project_id):
        return {"code": 403, "message": "无权访问该项目", "data": None}
    async with async_session() as session:
        result = await session.execute(
            select(ProjectClusterNS).where(ProjectClusterNS.project_id == project_id).order_by(ProjectClusterNS.id)
        )
        items = list(result.scalars())
        cresult = await session.execute(select(Cluster))
        cluster_names = {c.id: c.name for c in cresult.scalars()}
    return {"code": 200, "message": "success", "data": [
        {"id": i.id, "cluster_id": i.cluster_id, "cluster_name": cluster_names.get(i.cluster_id, ""), "namespace": i.namespace}
        for i in items
    ]}


@router.post("/projects/{project_id}/cluster-ns")
async def add_project_cluster_ns(project_id: int, payload: dict, user=Depends(require_admin)):
    cluster_id = payload.get("cluster_id")
    namespace = payload.get("namespace", "").strip()
    if not cluster_id or not namespace:
        return {"code": 400, "message": "cluster_id 和 namespace 必填", "data": None}
    async with async_session() as session:
        exists = (await session.execute(
            select(ProjectClusterNS).where(
                ProjectClusterNS.project_id == project_id,
                ProjectClusterNS.cluster_id == cluster_id,
                ProjectClusterNS.namespace == namespace,
            )
        )).scalar_one_or_none()
        if exists:
            return {"code": 400, "message": "该集群 namespace 已关联", "data": None}
        item = ProjectClusterNS(project_id=project_id, cluster_id=cluster_id, namespace=namespace)
        session.add(item)
        await session.commit()
        await session.refresh(item)
    # 云原生 RBAC：项目资源变更 → reconcile 该集群 RoleBinding
    import asyncio
    from app.services import rbac_service
    asyncio.create_task(rbac_service.reconcile_cluster(cluster_id))
    return {"code": 200, "message": "success", "data": {"id": item.id}}


@router.delete("/projects/{project_id}/cluster-ns/{item_id}")
async def delete_project_cluster_ns(project_id: int, item_id: int, user=Depends(require_admin)):
    async with async_session() as session:
        item = await session.get(ProjectClusterNS, item_id)
        if not item or item.project_id != project_id:
            return {"code": 404, "message": "关联不存在", "data": None}
        cluster_id = item.cluster_id
        await session.delete(item)
        await session.commit()
    import asyncio
    from app.services import rbac_service
    asyncio.create_task(rbac_service.reconcile_cluster(cluster_id))
    return {"code": 200, "message": "success", "data": None}


# ============ 项目关联：数据库实例 ============

@router.get("/projects/{project_id}/db")
async def list_project_db(project_id: int, user=Depends(require_any_user)):
    if not await _can_read_project(user, project_id):
        return {"code": 403, "message": "无权访问该项目", "data": None}
    async with async_session() as session:
        result = await session.execute(
            select(ProjectDBConnection).where(ProjectDBConnection.project_id == project_id).order_by(ProjectDBConnection.id)
        )
        items = list(result.scalars())
        dresult = await session.execute(select(DBConnection))
        db_names = {c.id: c.name for c in dresult.scalars()}
    return {"code": 200, "message": "success", "data": [
        {"id": i.id, "db_connection_id": i.db_connection_id, "db_name": db_names.get(i.db_connection_id, "")}
        for i in items
    ]}


@router.post("/projects/{project_id}/db")
async def add_project_db(project_id: int, payload: dict, user=Depends(require_admin)):
    db_connection_id = payload.get("db_connection_id")
    if not db_connection_id:
        return {"code": 400, "message": "db_connection_id 必填", "data": None}
    async with async_session() as session:
        exists = (await session.execute(
            select(ProjectDBConnection).where(
                ProjectDBConnection.project_id == project_id,
                ProjectDBConnection.db_connection_id == db_connection_id,
            )
        )).scalar_one_or_none()
        if exists:
            return {"code": 400, "message": "该数据库实例已关联", "data": None}
        item = ProjectDBConnection(project_id=project_id, db_connection_id=db_connection_id)
        session.add(item)
        await session.commit()
        await session.refresh(item)
    return {"code": 200, "message": "success", "data": {"id": item.id}}


@router.delete("/projects/{project_id}/db/{item_id}")
async def delete_project_db(project_id: int, item_id: int, user=Depends(require_admin)):
    async with async_session() as session:
        item = await session.get(ProjectDBConnection, item_id)
        if not item or item.project_id != project_id:
            return {"code": 404, "message": "关联不存在", "data": None}
        await session.delete(item)
        await session.commit()
    return {"code": 200, "message": "success", "data": None}


# ============ 用户授权 ============

@router.get("/projects/{project_id}/users")
async def list_project_users(project_id: int, user=Depends(require_any_user)):
    if not await _can_read_project(user, project_id):
        return {"code": 403, "message": "无权访问该项目", "data": None}
    async with async_session() as session:
        result = await session.execute(
            select(UserProjectPermission).where(UserProjectPermission.project_id == project_id).order_by(UserProjectPermission.id)
        )
        perms = list(result.scalars())
        uresult = await session.execute(select(User))
        user_map = {u.id: u for u in uresult.scalars()}
    return {"code": 200, "message": "success", "data": [
        {"id": p.id, "user_id": p.user_id,
         "username": user_map.get(p.user_id).username if user_map.get(p.user_id) else "",
         "permission": p.permission} for p in perms
    ]}


@router.post("/projects/{project_id}/users")
async def add_project_user(project_id: int, payload: dict, user=Depends(require_any_user)):
    """授权项目成员：admin 或项目 manager。

    项目管理员（非全局 admin）额外限制：
    - 只能授予 read / operate，不能授 manager；
    - 不能修改已存在的 manager 授权（含自己的）。
    """
    if not await _can_manage_project(user, project_id):
        return {"code": 403, "message": "仅项目管理员可管理项目成员", "data": None}
    user_id = payload.get("user_id")
    permission = payload.get("permission", "read")
    if not user_id or permission not in ("read", "operate", "manager"):
        return {"code": 400, "message": "参数错误（permission 需为 read/operate/manager）", "data": None}
    is_admin = user.role == "admin"
    if not is_admin and permission == "manager":
        return {"code": 403, "message": "项目管理员只能授予 read/operate 权限", "data": None}
    async with async_session() as session:
        exists = (await session.execute(
            select(UserProjectPermission).where(
                UserProjectPermission.project_id == project_id,
                UserProjectPermission.user_id == user_id,
            )
        )).scalar_one_or_none()
        if exists:
            if not is_admin and exists.permission == "manager":
                return {"code": 403, "message": "不能修改项目管理员（manager）的授权", "data": None}
            exists.permission = permission
        else:
            session.add(UserProjectPermission(project_id=project_id, user_id=user_id, permission=permission))
        await session.commit()
    # 云原生 RBAC：成员变更 → reconcile 项目关联的所有集群
    import asyncio
    from app.services import rbac_service
    asyncio.create_task(rbac_service.reconcile_project_clusters(project_id))
    return {"code": 200, "message": "success", "data": None}


@router.post("/projects/{project_id}/users/batch")
async def add_project_users_batch(project_id: int, payload: dict, user=Depends(require_admin)):
    """批量授权：一次把多个用户授权到项目（幂等：已授权则更新权限）"""
    user_ids = payload.get("user_ids")
    permission = payload.get("permission", "read")
    if not isinstance(user_ids, list) or not user_ids:
        return {"code": 400, "message": "user_ids 必填（数组）", "data": None}
    if permission not in ("read", "operate", "manager"):
        return {"code": 400, "message": "参数错误（permission 需为 read/operate/manager）", "data": None}
    # 去重 + 过滤非法值
    ids = []
    for uid in user_ids:
        try:
            uid = int(uid)
        except (TypeError, ValueError):
            continue
        if uid not in ids:
            ids.append(uid)
    if not ids:
        return {"code": 400, "message": "user_ids 无效", "data": None}
    added = updated = 0
    async with async_session() as session:
        for uid in ids:
            exists = (await session.execute(
                select(UserProjectPermission).where(
                    UserProjectPermission.project_id == project_id,
                    UserProjectPermission.user_id == uid,
                )
            )).scalar_one_or_none()
            if exists:
                if exists.permission != permission:
                    exists.permission = permission
                    updated += 1
            else:
                session.add(UserProjectPermission(project_id=project_id, user_id=uid, permission=permission))
                added += 1
        await session.commit()
    # 云原生 RBAC：成员变更 → reconcile 项目关联的所有集群
    import asyncio
    from app.services import rbac_service
    asyncio.create_task(rbac_service.reconcile_project_clusters(project_id))
    return {"code": 200, "message": "success", "data": {"added": added, "updated": updated}}


@router.delete("/projects/{project_id}/users/{perm_id}")
async def delete_project_user(project_id: int, perm_id: int, user=Depends(require_any_user)):
    """移除项目成员：admin 或项目 manager。

    项目管理员（非全局 admin）不能移除 manager 角色成员，也不能移除自己。
    """
    if not await _can_manage_project(user, project_id):
        return {"code": 403, "message": "仅项目管理员可管理项目成员", "data": None}
    async with async_session() as session:
        p = await session.get(UserProjectPermission, perm_id)
        if not p or p.project_id != project_id:
            return {"code": 404, "message": "授权不存在", "data": None}
        if user.role != "admin":
            if p.permission == "manager":
                return {"code": 403, "message": "不能移除项目管理员（manager）成员", "data": None}
            if p.user_id == user.id:
                return {"code": 403, "message": "不能移除自己的项目授权", "data": None}
        await session.delete(p)
        await session.commit()
    import asyncio
    from app.services import rbac_service
    asyncio.create_task(rbac_service.reconcile_project_clusters(project_id))
    return {"code": 200, "message": "success", "data": None}


# ============ 用户视角：项目授权列表（权限管理页用） ============

@router.get("/permissions/{user_id}/projects")
async def list_user_projects(user_id: int, user=Depends(require_admin)):
    async with async_session() as session:
        result = await session.execute(
            select(UserProjectPermission).where(UserProjectPermission.user_id == user_id).order_by(UserProjectPermission.id)
        )
        perms = list(result.scalars())
        presult = await session.execute(select(Project))
        project_map = {p.id: p for p in presult.scalars()}
    return {"code": 200, "message": "success", "data": [
        {"id": p.id, "project_id": p.project_id,
         "project_name": project_map.get(p.project_id).name if project_map.get(p.project_id) else "",
         "permission": p.permission} for p in perms
    ]}


# ============ A3：项目资源绑定（主机 / 应用） ============

async def _can_read_project(user, project_id: int) -> bool:
    if user.role == "admin":
        return True
    async with async_session() as session:
        row = (await session.execute(
            select(UserProjectPermission.id).where(
                UserProjectPermission.project_id == project_id,
                UserProjectPermission.user_id == user.id,
            )
        )).first()
    return row is not None


@router.get("/projects/{project_id}/hosts")
async def list_project_hosts(project_id: int, user=Depends(require_any_user)):
    if not await _can_read_project(user, project_id):
        return {"code": 403, "message": "无权访问该项目", "data": None}
    async with async_session() as session:
        items = list((await session.execute(
            select(ProjectHost).where(ProjectHost.project_id == project_id).order_by(ProjectHost.id)
        )).scalars())
        host_map = {h.id: h for h in (await session.execute(select(Host))).scalars()}
    return {"code": 200, "message": "success", "data": [
        {"id": i.id, "host_id": i.host_id,
         "host_name": host_map[i.host_id].name if i.host_id in host_map else "",
         "address": host_map[i.host_id].address if i.host_id in host_map else "",
         "permission": i.permission}
        for i in items
    ]}


@router.post("/projects/{project_id}/hosts")
async def add_project_hosts(project_id: int, payload: dict, user=Depends(require_admin)):
    """绑定主机到项目（批量、幂等）：admin 或项目 manager。"""
    if not await _can_manage_project(user, project_id):
        return {"code": 403, "message": "仅项目管理员可绑定资源", "data": None}
    host_ids = payload.get("host_ids")
    permission = payload.get("permission", "read")
    if not isinstance(host_ids, list) or not host_ids:
        return {"code": 400, "message": "host_ids 必填（数组）", "data": None}
    if permission not in ("read", "operate", "manage"):
        return {"code": 400, "message": "permission 需为 read/operate/manage", "data": None}
    ids = []
    for hid in host_ids:
        try:
            hid = int(hid)
        except (TypeError, ValueError):
            continue
        if hid not in ids:
            ids.append(hid)
    if not ids:
        return {"code": 400, "message": "host_ids 无效", "data": None}

    added = updated = skipped = 0
    async with async_session() as session:
        existing_hosts = {h.id for h in (await session.execute(
            select(Host).where(Host.id.in_(ids))
        )).scalars()}
        for hid in ids:
            if hid not in existing_hosts:
                skipped += 1
                continue
            row = (await session.execute(
                select(ProjectHost).where(
                    ProjectHost.project_id == project_id, ProjectHost.host_id == hid,
                )
            )).scalar_one_or_none()
            if row:
                if row.permission != permission:
                    row.permission = permission
                    updated += 1
            else:
                session.add(ProjectHost(project_id=project_id, host_id=hid, permission=permission))
                added += 1
        await session.commit()

    from app.core.security import generate_trace_id
    await _audit_project(
        generate_trace_id(),
        {"action": "project.bind_host", "project_id": project_id, "host_ids": ids, "permission": permission},
        f"绑定主机到项目：新增 {added}，更新 {updated}，跳过 {skipped}",
    )
    return {"code": 200, "message": "success",
            "data": {"added": added, "updated": updated, "skipped": skipped}}


@router.delete("/projects/{project_id}/hosts/{host_id}")
async def delete_project_host(project_id: int, host_id: int, user=Depends(require_admin)):
    if not await _can_manage_project(user, project_id):
        return {"code": 403, "message": "仅项目管理员可解绑资源", "data": None}
    async with async_session() as session:
        row = (await session.execute(
            select(ProjectHost).where(
                ProjectHost.project_id == project_id, ProjectHost.host_id == host_id,
            )
        )).scalar_one_or_none()
        if not row:
            return {"code": 404, "message": "绑定不存在", "data": None}
        await session.delete(row)
        await session.commit()
    from app.core.security import generate_trace_id
    await _audit_project(
        generate_trace_id(),
        {"action": "project.unbind_host", "project_id": project_id, "host_id": host_id},
        "解绑项目主机",
    )
    return {"code": 200, "message": "success", "data": None}


@router.get("/projects/{project_id}/apps")
async def list_project_apps(project_id: int, user=Depends(require_any_user)):
    if not await _can_read_project(user, project_id):
        return {"code": 403, "message": "无权访问该项目", "data": None}
    async with async_session() as session:
        items = list((await session.execute(
            select(ProjectAppEnv).where(ProjectAppEnv.project_id == project_id).order_by(ProjectAppEnv.id)
        )).scalars())
        app_map = {a.id: a for a in (await session.execute(select(Application))).scalars()}
    return {"code": 200, "message": "success", "data": [
        {"id": i.id, "application_id": i.application_id,
         "app_name": app_map[i.application_id].name if i.application_id in app_map else "",
         "runtime_type": app_map[i.application_id].runtime_type if i.application_id in app_map else "",
         "environment": i.environment, "permission": i.permission}
        for i in items
    ]}


@router.post("/projects/{project_id}/apps")
async def add_project_apps(project_id: int, payload: dict, user=Depends(require_admin)):
    """绑定应用+环境到项目（批量、幂等）：admin 或项目 manager。"""
    if not await _can_manage_project(user, project_id):
        return {"code": 403, "message": "仅项目管理员可绑定资源", "data": None}
    app_ids = payload.get("application_ids")
    environment = (payload.get("environment") or "").strip()
    permission = payload.get("permission", "read")
    if not isinstance(app_ids, list) or not app_ids:
        return {"code": 400, "message": "application_ids 必填（数组）", "data": None}
    if permission not in ("read", "operate", "manage"):
        return {"code": 400, "message": "permission 需为 read/operate/manage", "data": None}
    ids = []
    for aid in app_ids:
        try:
            aid = int(aid)
        except (TypeError, ValueError):
            continue
        if aid not in ids:
            ids.append(aid)
    if not ids:
        return {"code": 400, "message": "application_ids 无效", "data": None}

    added = updated = skipped = 0
    async with async_session() as session:
        existing_apps = {a.id for a in (await session.execute(
            select(Application).where(Application.id.in_(ids))
        )).scalars()}
        for aid in ids:
            if aid not in existing_apps:
                skipped += 1
                continue
            row = (await session.execute(
                select(ProjectAppEnv).where(
                    ProjectAppEnv.project_id == project_id,
                    ProjectAppEnv.application_id == aid,
                    ProjectAppEnv.environment == environment,
                )
            )).scalar_one_or_none()
            if row:
                if row.permission != permission:
                    row.permission = permission
                    updated += 1
            else:
                session.add(ProjectAppEnv(project_id=project_id, application_id=aid,
                                          environment=environment, permission=permission))
                added += 1
        await session.commit()

    from app.core.security import generate_trace_id
    await _audit_project(
        generate_trace_id(),
        {"action": "project.bind_app", "project_id": project_id, "application_ids": ids,
         "environment": environment, "permission": permission},
        f"绑定应用到项目：新增 {added}，更新 {updated}，跳过 {skipped}",
    )
    return {"code": 200, "message": "success",
            "data": {"added": added, "updated": updated, "skipped": skipped}}


@router.delete("/projects/{project_id}/apps/{app_id}")
async def delete_project_app(project_id: int, app_id: int, environment: str = "",
                             user=Depends(require_any_user)):
    """解绑应用；environment 为空 = 该项目下该应用全部环境。"""
    if not await _can_manage_project(user, project_id):
        return {"code": 403, "message": "仅项目管理员可解绑资源", "data": None}
    async with async_session() as session:
        query = select(ProjectAppEnv).where(
            ProjectAppEnv.project_id == project_id, ProjectAppEnv.application_id == app_id,
        )
        if environment:
            query = query.where(ProjectAppEnv.environment == environment)
        rows = list((await session.execute(query)).scalars())
        if not rows:
            return {"code": 404, "message": "绑定不存在", "data": None}
        for row in rows:
            await session.delete(row)
        await session.commit()
    from app.core.security import generate_trace_id
    await _audit_project(
        generate_trace_id(),
        {"action": "project.unbind_app", "project_id": project_id, "application_id": app_id,
         "environment": environment},
        f"解绑项目应用（{len(rows)} 条）",
    )
    return {"code": 200, "message": "success", "data": {"deleted": len(rows)}}


@router.get("/projects/{project_id}/resources")
async def project_resources(project_id: int, user=Depends(require_any_user)):
    """项目资源聚合：集群 namespace / 数据库 / 主机 / 应用。"""
    if not await _can_read_project(user, project_id):
        return {"code": 403, "message": "无权访问该项目", "data": None}
    async with async_session() as session:
        cns = list((await session.execute(
            select(ProjectClusterNS).where(ProjectClusterNS.project_id == project_id)
        )).scalars())
        dbs = list((await session.execute(
            select(ProjectDBConnection).where(ProjectDBConnection.project_id == project_id)
        )).scalars())
        hosts = list((await session.execute(
            select(ProjectHost).where(ProjectHost.project_id == project_id)
        )).scalars())
        apps = list((await session.execute(
            select(ProjectAppEnv).where(ProjectAppEnv.project_id == project_id)
        )).scalars())
        cluster_map = {c.id: c.name for c in (await session.execute(select(Cluster))).scalars()}
        db_map = {d.id: d.name for d in (await session.execute(select(DBConnection))).scalars()}
        host_map = {h.id: h.name for h in (await session.execute(select(Host))).scalars()}
        app_map = {a.id: a for a in (await session.execute(select(Application))).scalars()}
    return {"code": 200, "message": "success", "data": {
        "cluster_ns": [
            {"id": i.id, "cluster_id": i.cluster_id,
             "cluster_name": cluster_map.get(i.cluster_id, ""), "namespace": i.namespace}
            for i in cns
        ],
        "db": [{"id": i.id, "db_connection_id": i.db_connection_id,
                "db_name": db_map.get(i.db_connection_id, "")} for i in dbs],
        "hosts": [{"id": i.id, "host_id": i.host_id, "host_name": host_map.get(i.host_id, ""),
                   "permission": i.permission} for i in hosts],
        "apps": [{"id": i.id, "application_id": i.application_id,
                  "app_name": app_map[i.application_id].name if i.application_id in app_map else "",
                  "environment": i.environment, "permission": i.permission} for i in apps],
        "counts": {"cluster_ns": len(cns), "db": len(dbs), "hosts": len(hosts), "apps": len(apps)},
    }}
