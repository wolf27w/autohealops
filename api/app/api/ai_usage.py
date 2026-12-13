# -*- coding: utf-8 -*-
"""AI 用量与诊断配额接口（2026-12-12）"""
from fastapi import APIRouter, Depends
from sqlalchemy import select

from app.core.database import async_session
from app.middleware.permission import require_any_user
from app.models import UserProjectPermission
from app.services import ai_usage_report

router = APIRouter(prefix="/api/v1/ai-usage")


async def _project_forbidden(user, project_id: int | None) -> bool:
    """跨项目可见性收敛（2026-12-13）：非 admin 传 project_id 时必须属于该项目。

    admin 全量放行；未传 project_id 时保持原口径（非 admin 只看自己）。
    """
    if not project_id or getattr(user, "role", None) == "admin":
        return False
    async with async_session() as session:
        row = (await session.execute(
            select(UserProjectPermission.id).where(
                UserProjectPermission.user_id == user.id,
                UserProjectPermission.project_id == int(project_id),
            ).limit(1)
        )).first()
    return row is None


@router.get("/summary")
async def usage_summary(days: int = 7, project_id: int | None = None,
                        user=Depends(require_any_user)):
    if await _project_forbidden(user, project_id):
        return {"code": 403, "message": "无权限访问该项目", "data": None}
    return {"code": 200, "message": "success",
            "data": await ai_usage_report.summary(user, days, project_id=project_id)}


@router.get("/logs")
async def usage_logs(page: int = 1, page_size: int = 20, kind: str = "",
                     project_id: int | None = None,
                     user=Depends(require_any_user)):
    if await _project_forbidden(user, project_id):
        return {"code": 403, "message": "无权限访问该项目", "data": None}
    return {"code": 200, "message": "success",
            "data": await ai_usage_report.list_logs(user, page, page_size, kind)}
