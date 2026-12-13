# -*- coding: utf-8 -*-
"""代码仓库与安全扫描 / 插件升级验证 API"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.database import async_session
from app.core.security import encrypt_aes256_gcm
from app.middleware.permission import require_any_user
from app.models.code_repo import CodeRepository, SecurityScanTask
from app.services import security_agent_service
from app.services.scope_service import project_ids_of, visible_scope

router = APIRouter(prefix="/api/v1/code-security", tags=["代码与安全"])

ALLOWED_AUTH_TYPES = ("token", "ssh", "basic")
ALLOWED_TASK_TYPES = ("sast", "sca", "plugin_upgrade")


class RepoCreatePayload(BaseModel):
    project_id: int
    name: str = Field(..., min_length=1, max_length=128)
    repo_url: str = Field(..., min_length=1, max_length=500)
    default_branch: str = Field(default="main", max_length=100)
    auth_type: str = Field(default="token", max_length=20)
    credential: str = Field(default="")


class TaskCreatePayload(BaseModel):
    repo_id: int
    project_id: int | None = None
    task_type: str = Field(..., min_length=1, max_length=32)
    target_plugin: str = Field(default="", max_length=200)
    target_version: str = Field(default="", max_length=64)
    work_branch: str = Field(default="", max_length=128)
    target_env: str = Field(default="sandbox", max_length=32)
    has_prod_secrets: bool = Field(default=False)
    auto_merge: bool = Field(default=False)


async def _can_manage_project(user, project_id: int | None) -> bool:
    """校验是否为全局超级管理员（项目用户不允许新增/删除代码仓库）"""
    return getattr(user, "role", None) == "admin"


def _repo_dict(repo: CodeRepository) -> dict:
    """序列化代码仓库（严禁返回 encrypted_credential）"""
    return {
        "id": repo.id,
        "project_id": repo.project_id,
        "name": repo.name,
        "repo_url": repo.repo_url,
        "default_branch": repo.default_branch,
        "auth_type": repo.auth_type,
        "has_credential": bool(repo.encrypted_credential),
        "last_scan_status": repo.last_scan_status,
        "last_scan_at": repo.last_scan_at.isoformat() if repo.last_scan_at else None,
        "created_at": repo.created_at.isoformat() if repo.created_at else None,
    }


def _task_dict(task: SecurityScanTask) -> dict:
    """序列化安全扫描/插件升级任务"""
    return {
        "id": task.id,
        "repo_id": task.repo_id,
        "project_id": task.project_id,
        "task_type": task.task_type,
        "target_plugin": task.target_plugin,
        "target_version": task.target_version,
        "work_branch": task.work_branch,
        "status": task.status,
        "sbom_json": task.sbom_json,
        "report_json": task.report_json,
        "pr_url": task.pr_url,
        "created_by": task.created_by,
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "finished_at": task.finished_at.isoformat() if task.finished_at else None,
    }


@router.get("/repos")
async def list_repos(
    project_id: int | None = None,
    user=Depends(require_any_user),
):
    """按可选 project_id 列出代码仓库（绝不返回凭证）"""
    vis_ids = None
    if getattr(user, "role", None) != "admin":
        vis_ids = project_ids_of(await visible_scope(user))
        if not vis_ids:
            return {"code": 200, "message": "success", "data": []}
    async with async_session() as session:
        q = select(CodeRepository)
        if vis_ids is not None:
            q = q.where(CodeRepository.project_id.in_(vis_ids))
        if project_id is not None:
            q = q.where(CodeRepository.project_id == project_id)
        result = await session.execute(q.order_by(CodeRepository.id.desc()))
        repos = result.scalars().all()
    return {
        "code": 200,
        "message": "success",
        "data": [_repo_dict(r) for r in repos],
    }


@router.post("/repos")
async def create_repo(
    payload: RepoCreatePayload,
    user=Depends(require_any_user),
):
    """新增代码仓库（仅 admin 或该项目 manager；凭证 AES-256-GCM 加密存储）"""
    if not await _can_manage_project(user, payload.project_id):
        raise HTTPException(status_code=403, detail="权限不足，仅超级管理员可新增代码仓库")

    auth_type = (payload.auth_type or "token").strip().lower()
    if auth_type not in ALLOWED_AUTH_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的认证方式 '{payload.auth_type}'，仅支持 {', '.join(ALLOWED_AUTH_TYPES)}",
        )

    name = payload.name.strip()
    repo_url = payload.repo_url.strip()
    if not name or not repo_url:
        raise HTTPException(status_code=400, detail="仓库名称和仓库地址不能为空")

    encrypted_cred = encrypt_aes256_gcm(payload.credential) if payload.credential else ""

    async with async_session() as session:
        repo = CodeRepository(
            project_id=payload.project_id,
            name=name,
            repo_url=repo_url,
            default_branch=(payload.default_branch or "main").strip() or "main",
            auth_type=auth_type,
            encrypted_credential=encrypted_cred,
        )
        session.add(repo)
        await session.commit()
        await session.refresh(repo)

    return {
        "code": 200,
        "message": "success",
        "data": _repo_dict(repo),
    }


@router.delete("/repos/{repo_id}")
async def delete_repo(
    repo_id: int,
    user=Depends(require_any_user),
):
    """删除代码仓库（仅 admin 或该项目 manager）"""
    async with async_session() as session:
        repo = await session.get(CodeRepository, repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail="代码仓库不存在")
        if not await _can_manage_project(user, repo.project_id):
            raise HTTPException(status_code=403, detail="权限不足，仅超级管理员可删除代码仓库")
        await session.delete(repo)
        await session.commit()

    return {
        "code": 200,
        "message": "success",
        "data": {"id": repo_id},
    }


@router.get("/tasks")
async def list_tasks(
    project_id: int | None = None,
    repo_id: int | None = None,
    user=Depends(require_any_user),
):
    """按可选 project_id / repo_id 列出安全扫描与插件升级任务"""
    vis_ids = None
    if getattr(user, "role", None) != "admin":
        vis_ids = project_ids_of(await visible_scope(user))
        if not vis_ids:
            return {"code": 200, "message": "success", "data": []}
    async with async_session() as session:
        q = select(SecurityScanTask)
        if vis_ids is not None:
            q = q.where(SecurityScanTask.project_id.in_(vis_ids))
        if project_id is not None:
            q = q.where(SecurityScanTask.project_id == project_id)
        if repo_id is not None:
            q = q.where(SecurityScanTask.repo_id == repo_id)
        result = await session.execute(q.order_by(SecurityScanTask.id.desc()))
        tasks = result.scalars().all()
    return {
        "code": 200,
        "message": "success",
        "data": [_task_dict(t) for t in tasks],
    }


@router.post("/tasks")
async def create_task(
    payload: TaskCreatePayload,
    user=Depends(require_any_user),
):
    """创建 sast / sca / plugin_upgrade 任务；plugin_upgrade 强制护栏校验"""
    task_type = (payload.task_type or "").strip().lower()
    if task_type not in ALLOWED_TASK_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的任务类型 '{payload.task_type}'，仅支持 {', '.join(ALLOWED_TASK_TYPES)}",
        )

    if task_type == "plugin_upgrade":
        ok, violations = security_agent_service.validate_upgrade_guardrails(
            work_branch=payload.work_branch,
            target_env=payload.target_env,
            has_prod_secrets=payload.has_prod_secrets,
            auto_merge=payload.auto_merge,
        )
        if not ok:
            raise HTTPException(
                status_code=400,
                detail={
                    "message": "插件升级护栏校验未通过",
                    "violations": violations,
                },
            )

    async with async_session() as session:
        repo = await session.get(CodeRepository, payload.repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail="代码仓库不存在")
        if getattr(user, "role", None) != "admin":
            vis_ids = project_ids_of(await visible_scope(user)) or []
            if repo.project_id not in vis_ids:
                raise HTTPException(status_code=403, detail="无权对该项目仓库发起任务")

        project_id = payload.project_id if payload.project_id is not None else repo.project_id
        if project_id != repo.project_id:
            raise HTTPException(status_code=400, detail="project_id 与代码仓库所属项目不一致")

        task = SecurityScanTask(
            repo_id=repo.id,
            project_id=project_id,
            task_type=task_type,
            target_plugin=payload.target_plugin.strip(),
            target_version=payload.target_version.strip(),
            work_branch=payload.work_branch.strip(),
            status="pending",
            created_by=getattr(user, "id", 0) or 0,
        )
        session.add(task)
        await session.commit()
        await session.refresh(task)

    return {
        "code": 200,
        "message": "success",
        "data": _task_dict(task),
    }
