# -*- coding: utf-8 -*-
"""AI 用量与诊断配额接口（2026-12-12）"""
from fastapi import APIRouter, Depends

from app.middleware.permission import require_any_user
from app.services import ai_usage_report

router = APIRouter(prefix="/api/v1/ai-usage")


@router.get("/summary")
async def usage_summary(days: int = 7, user=Depends(require_any_user)):
    return {"code": 200, "message": "success", "data": await ai_usage_report.summary(user, days)}


@router.get("/logs")
async def usage_logs(page: int = 1, page_size: int = 20, kind: str = "",
                     user=Depends(require_any_user)):
    return {"code": 200, "message": "success",
            "data": await ai_usage_report.list_logs(user, page, page_size, kind)}
