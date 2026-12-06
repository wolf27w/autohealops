# -*- coding: utf-8 -*-
"""应用登记 API（C1）：K8s / Docker / Swarm / JAR 统一登记、查询、健康占位。

权限：项目成员按项目角色（read/operate/manager）；admin 全量。
Phase 1 只登记，真实启停/探测留给 Phase 2 runtime adapter。
"""
from fastapi import APIRouter, Depends
from sqlalchemy import func, select

from app.core.database import async_session
from app.middleware.permission import require_any_user
from app.models import Application, Project, ProjectAppEnv, UserProjectPermission
from app.services import application_service
from app.services.user_permission_service import check_permission, visible_app_ids

router = APIRouter(prefix="/api/v1/applications")

_ROLE_WEIGHT = {"read": 1, "operate": 2, "manager": 3, "manage": 3}


async def _project_role(user, project_id: int) -> str | None:
    if user.role == "admin":
        return "manager"
    async with async_session() as session:
        return (await session.execute(
            select(UserProjectPermission.permission).where(
                UserProjectPermission.user_id == user.id,
                UserProjectPermission.project_id == project_id,
            )
        )).scalars().first()


async def _can(user, project_id: int, action: str) -> bool:
    """项目级动作校验（创建时应用尚未绑定，只能按项目角色判断）。"""
    role = await _project_role(user, project_id)
    return bool(role) and _ROLE_WEIGHT.get(role, 0) >= _ROLE_WEIGHT.get(action, 1)


def _ok(data=None, message: str = "success"):
    return {"code": 200, "message": message, "data": data}


def _err(code: int, message: str):
    return {"code": code, "message": message, "data": None}


@router.get("")
async def list_applications(project_id: int | None = None, environment: str = "",
                            runtime_type: str = "", status: str = "",
                            page: int = 1, page_size: int = 20,
                            user=Depends(require_any_user)):
    page = max(1, page)
    page_size = min(max(1, page_size), 200)
    filters = []
    if project_id:
        filters.append(Application.project_id == project_id)
    if environment:
        filters.append(Application.environment == environment)
    if runtime_type:
        filters.append(Application.runtime_type == runtime_type)
    if status:
        filters.append(Application.status == status)

    allowed = await visible_app_ids(user)
    if allowed is not None:
        if not allowed:
            return _ok({"items": [], "total": 0, "page": page, "page_size": page_size})
        filters.append(Application.id.in_(allowed))

    async with async_session() as session:
        total = (await session.execute(
            select(func.count()).select_from(Application).where(*filters)
        )).scalar_one()
        rows = list((await session.execute(
            select(Application).where(*filters)
            .order_by(Application.id.desc())
            .offset((page - 1) * page_size).limit(page_size)
        )).scalars())
        project_names = {p.id: p.name for p in (await session.execute(select(Project))).scalars()}
    return _ok({
        "items": [application_service.application_to_dict(a, project_names.get(a.project_id, "")) for a in rows],
        "total": total, "page": page, "page_size": page_size,
    })


@router.get("/{app_id}")
async def get_application(app_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        app = await session.get(Application, app_id)
        if not app:
            return _err(404, "应用不存在")
        project = await session.get(Project, app.project_id)
    if not await check_permission(user, app.project_id, "app", app.id, "read"):
        return _err(403, "无权访问该应用")
    return _ok(application_service.application_to_dict(app, project.name if project else ""))


@router.post("")
async def create_application(payload: dict, user=Depends(require_any_user)):
    project_id = payload.get("project_id")
    name = (payload.get("name") or "").strip()
    runtime_type = (payload.get("runtime_type") or "").strip()
    target = payload.get("target")
    environment = (payload.get("environment") or "").strip()

    if not project_id:
        return _err(400, "project_id 必填")
    try:
        project_id = int(project_id)
    except (TypeError, ValueError):
        return _err(400, "project_id 必须是整数")
    if not name:
        return _err(400, "name 必填")
    if not await _can(user, project_id, "operate"):
        return _err(403, "需要项目 operate 及以上权限")

    errors = application_service.validate_target(runtime_type, target)
    if errors:
        return _err(422, "；".join(errors))
    target_data = application_service.parse_target(target)
    missing = await application_service.check_target_exists(runtime_type, target_data)
    if missing:
        return _err(422, missing)

    async with async_session() as session:
        project = await session.get(Project, project_id)
        if not project:
            return _err(404, "项目不存在")
        dup = (await session.execute(
            select(Application.id).where(
                Application.project_id == project_id,
                Application.name == name,
                Application.runtime_type == runtime_type,
            )
        )).first()
        if dup:
            return _err(409, "同项目下同名同运行时的应用已存在")
        import json
        app = Application(
            project_id=project_id, environment=environment, name=name, runtime_type=runtime_type,
            target_json=json.dumps(target_data, ensure_ascii=False),
            health_check_json=(json.dumps(payload["health_check"], ensure_ascii=False)
                               if isinstance(payload.get("health_check"), dict) else None),
            log_path=(payload.get("log_path") or "").strip(),
            config_json=(json.dumps(payload["config"], ensure_ascii=False)
                         if isinstance(payload.get("config"), dict) else None),
            status="unknown", created_by=user.id,
        )
        session.add(app)
        await session.flush()
        # 自动绑定到项目（上限 manage，实际权限由项目角色决定），保证创建者立即可见
        session.add(ProjectAppEnv(project_id=project_id, application_id=app.id,
                                  environment=environment, permission="manage"))
        await session.commit()
        await session.refresh(app)
    return _ok(application_service.application_to_dict(app, project.name))


@router.put("/{app_id}")
async def update_application(app_id: int, payload: dict, user=Depends(require_any_user)):
    async with async_session() as session:
        app = await session.get(Application, app_id)
        if not app:
            return _err(404, "应用不存在")
    if not await check_permission(user, app.project_id, "app", app.id, "operate"):
        return _err(403, "无权修改该应用")

    runtime_type = (payload.get("runtime_type") or app.runtime_type).strip()
    name = (payload.get("name") or app.name).strip()
    if payload.get("target") is not None:
        errors = application_service.validate_target(runtime_type, payload.get("target"))
        if errors:
            return _err(422, "；".join(errors))
        target_data = application_service.parse_target(payload["target"])
        missing = await application_service.check_target_exists(runtime_type, target_data)
        if missing:
            return _err(422, missing)
    else:
        target_data = application_service.parse_target(app.target_json)

    import json
    async with async_session() as session:
        app = await session.get(Application, app_id)
        dup = (await session.execute(
            select(Application.id).where(
                Application.project_id == app.project_id,
                Application.name == name,
                Application.runtime_type == runtime_type,
                Application.id != app_id,
            )
        )).first()
        if dup:
            return _err(409, "同项目下同名同运行时的应用已存在")
        app.name = name
        app.runtime_type = runtime_type
        app.target_json = json.dumps(target_data, ensure_ascii=False)
        old_env = app.environment or ""
        if "environment" in payload:
            app.environment = (payload.get("environment") or "").strip()
            new_env = app.environment
            if new_env != old_env:
                # 同步项目绑定的环境（自动绑定时写入的信息），避开唯一键冲突
                bindings = list((await session.execute(
                    select(ProjectAppEnv).where(
                        ProjectAppEnv.application_id == app_id,
                        ProjectAppEnv.environment == old_env,
                    )
                )).scalars())
                for binding in bindings:
                    clash = (await session.execute(
                        select(ProjectAppEnv.id).where(
                            ProjectAppEnv.project_id == binding.project_id,
                            ProjectAppEnv.application_id == app_id,
                            ProjectAppEnv.environment == new_env,
                        )
                    )).first()
                    if not clash:
                        binding.environment = new_env
        if "log_path" in payload:
            app.log_path = (payload.get("log_path") or "").strip()
        if "health_check" in payload:
            app.health_check_json = (json.dumps(payload["health_check"], ensure_ascii=False)
                                     if isinstance(payload.get("health_check"), dict) else None)
        if "config" in payload:
            app.config_json = (json.dumps(payload["config"], ensure_ascii=False)
                               if isinstance(payload.get("config"), dict) else None)
        await session.commit()
        await session.refresh(app)
    return _ok(application_service.application_to_dict(app))


@router.delete("/{app_id}")
async def delete_application(app_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        app = await session.get(Application, app_id)
        if not app:
            return _err(404, "应用不存在")
    if not await check_permission(user, app.project_id, "app", app.id, "manage"):
        return _err(403, "需要项目管理员权限")
    async with async_session() as session:
        app = await session.get(Application, app_id)
        from sqlalchemy import delete as sa_delete
        await session.execute(sa_delete(ProjectAppEnv).where(ProjectAppEnv.application_id == app_id))
        await session.delete(app)
        await session.commit()
    return _ok(None)


async def _health(app) -> dict:
    missing = await application_service.check_target_exists(
        app.runtime_type, application_service.parse_target(app.target_json)
    )
    return {
        "status": "unknown",
        "reason": missing or "Phase 1 仅登记，未接入运行时探测",
        "runtime_type": app.runtime_type,
        "target": application_service.parse_target(app.target_json),
    }


@router.post("/{app_id}/refresh")
async def refresh_application(app_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        app = await session.get(Application, app_id)
        if not app:
            return _err(404, "应用不存在")
    if not await check_permission(user, app.project_id, "app", app.id, "read"):
        return _err(403, "无权访问该应用")
    health = await _health(app)
    async with async_session() as session:
        app = await session.get(Application, app_id)
        app.status = health["status"]
        await session.commit()
    return _ok(health)


@router.get("/{app_id}/health")
async def application_health(app_id: int, user=Depends(require_any_user)):
    async with async_session() as session:
        app = await session.get(Application, app_id)
        if not app:
            return _err(404, "应用不存在")
    if not await check_permission(user, app.project_id, "app", app.id, "read"):
        return _err(403, "无权访问该应用")
    return _ok(await _health(app))
