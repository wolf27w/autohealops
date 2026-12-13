# -*- coding: utf-8 -*-
"""AgentEndpoint API（B1）：统一登记 4 种 runtime 的 Agent 接入端点。

- 创建/吊销/轮换：admin 或项目 manager
- 查看：项目成员（未绑定项目仅 admin）
- token 只在创建/轮换响应里明文返回一次，落库仅存 sha256
"""
from fastapi import APIRouter, Depends
from sqlalchemy import func, select

from app.core.database import async_session
from app.middleware.permission import require_any_user
from app.models import AgentEndpoint, Project, UserProjectPermission
from app.services import agent_endpoint_service as svc
from app.services import agent_onboard_service
from app.services.scope_service import project_ids_of, visible_scope

router = APIRouter(prefix="/api/v1/agent-endpoints")


def _ok(data=None, message: str = "success"):
    return {"code": 200, "message": message, "data": data}


def _err(code: int, message: str):
    return {"code": code, "message": message, "data": None}


async def _project_role(user, project_id: int) -> str | None:
    if user.role == "admin":
        return "manager"
    if not project_id:
        return None
    async with async_session() as session:
        return (await session.execute(
            select(UserProjectPermission.permission).where(
                UserProjectPermission.user_id == user.id,
                UserProjectPermission.project_id == project_id,
            )
        )).scalars().first()


async def _can_manage(user, project_id: int | None) -> bool:
    if user.role == "admin":
        return True
    return (await _project_role(user, project_id or 0)) == "manager"


async def _can_view(user, project_id: int | None) -> bool:
    if user.role == "admin":
        return True
    if not project_id:
        return False
    return (await _project_role(user, project_id)) is not None


@router.get("")
async def list_endpoints(runtime_type: str = "", status: str = "", project_id: int | None = None,
                         page: int = 1, page_size: int = 20, user=Depends(require_any_user)):
    page = max(1, page)
    page_size = min(max(1, page_size), 200)
    filters = []
    if runtime_type:
        filters.append(AgentEndpoint.runtime_type == runtime_type)
    if status:
        filters.append(AgentEndpoint.status == status)
    if project_id:
        filters.append(AgentEndpoint.project_id == project_id)

    allowed = project_ids_of(await visible_scope(user))
    if allowed is not None:
        if not allowed:
            return _ok({"items": [], "total": 0, "page": page, "page_size": page_size})
        filters.append(AgentEndpoint.project_id.in_(allowed))

    async with async_session() as session:
        total = (await session.execute(
            select(func.count()).select_from(AgentEndpoint).where(*filters)
        )).scalar_one()
        rows = list((await session.execute(
            select(AgentEndpoint).where(*filters).order_by(AgentEndpoint.id.desc())
            .offset((page - 1) * page_size).limit(page_size)
        )).scalars())
        project_ids = {row.project_id for row in rows if row.project_id}
        project_names = dict((await session.execute(
            select(Project.id, Project.name).where(Project.id.in_(project_ids))
        )).all()) if project_ids else {}
    return _ok({"items": [{**svc.endpoint_to_dict(e), "project_name": project_names.get(e.project_id)} for e in rows],
                "total": total, "page": page, "page_size": page_size})


@router.post("")
async def create_endpoint(payload: dict, user=Depends(require_any_user)):
    name = (payload.get("name") or "").strip()
    runtime_type = (payload.get("runtime_type") or "").strip()
    project_id = payload.get("project_id")
    if not name:
        return _err(400, "name 必填")
    if runtime_type not in svc.RUNTIME_TYPES:
        return _err(422, f"runtime_type 必须是 {'/'.join(svc.RUNTIME_TYPES)}")
    if project_id is not None:
        try:
            project_id = int(project_id)
        except (TypeError, ValueError):
            return _err(400, "project_id 必须是整数")
    if not await _can_manage(user, project_id):
        return _err(403, "需要 admin 或项目管理员权限")

    async with async_session() as session:
        dup = (await session.execute(
            select(AgentEndpoint.id).where(AgentEndpoint.name == name)
        )).first()
    if dup:
        return _err(409, "endpoint 名称已存在")

    target = payload.get("target") if isinstance(payload.get("target"), dict) else None
    labels = payload.get("labels") if isinstance(payload.get("labels"), dict) else None
    ep, token = await svc.create_endpoint(
        name=name, runtime_type=runtime_type, project_id=project_id,
        environment=payload.get("environment", ""), target=target, labels=labels,
    )
    return _ok({"endpoint": svc.endpoint_to_dict(ep), "token_once": token})


@router.get("/{endpoint_id}")
async def get_endpoint(endpoint_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        ep = await session.get(AgentEndpoint, endpoint_id)
    if not ep:
        return _err(404, "endpoint 不存在")
    if not await _can_view(user, ep.project_id):
        return _err(403, "无权访问该 endpoint")
    return _ok(svc.endpoint_to_dict(ep))


@router.delete("/{endpoint_id}")
async def revoke_endpoint(endpoint_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        ep = await session.get(AgentEndpoint, endpoint_id)
    if not ep:
        return _err(404, "endpoint 不存在")
    if not await _can_manage(user, ep.project_id):
        return _err(403, "需要 admin 或项目管理员权限")
    if ep.runtime_type == "k8s":
        return _err(409, "K8s 端点由集群同步，请在 K8s 集群接入管理中吊销凭据")
    await svc.revoke(endpoint_id)
    return _ok(None, "已吊销")


@router.post("/{endpoint_id}/rotate-token")
async def rotate_endpoint_token(endpoint_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        ep = await session.get(AgentEndpoint, endpoint_id)
    if not ep:
        return _err(404, "endpoint 不存在")
    if not await _can_manage(user, ep.project_id):
        return _err(403, "需要 admin 或项目管理员权限")
    if ep.runtime_type == "k8s":
        return _err(409, "K8s 端点由集群同步，请在 K8s 集群接入管理中轮换凭据")
    token = await svc.rotate_token(endpoint_id)
    return _ok({"token_once": token})


@router.get("/{endpoint_id}/install")
async def install_endpoint(endpoint_id: int, rotate: bool = False, user=Depends(require_any_user)):
    """只读安装信息；不轮换凭据。尚未接通的 runtime 明确拒绝生成命令。"""
    async with async_session() as session:
        ep = await session.get(AgentEndpoint, endpoint_id)
    if not ep:
        return _err(404, "endpoint 不存在")
    if not await _can_manage(user, ep.project_id):
        return _err(403, "需要 admin 或项目管理员权限")
    if rotate:
        return _err(409, "安装信息查询不轮换凭据；K8s 请从集群接入管理操作，其他端点请使用 rotate-token")
    token = None
    try:
        data = agent_onboard_service.build_install(ep.runtime_type, token, cluster_id=getattr(ep, "cluster_id", None))
    except ValueError as e:
        return _err(422, str(e))
    if not token:
        data["notes"] = list(data["notes"]) + [
            "token 仅在创建或重新生成时返回一次；K8s 令牌请在集群接入管理中生成，其他类型请调用 rotate-token"]
    return _ok(data)
