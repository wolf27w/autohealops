# -*- coding: utf-8 -*-
"""统一待办只读接口（A2 第一步）"""
from fastapi import APIRouter, Depends

from app.middleware.permission import require_any_user
from app.services.request_view import list_requests

router = APIRouter(prefix="/api/v1/requests")


@router.get("")
async def list_all_requests(kind: str = "", status: str = "", project_id: int | None = None,
                            keyword: str = "", page: int = 1, page_size: int = 20,
                            user=Depends(require_any_user)):
    """统一待办视图：工单 / 审批单 / 数据库审核单（只读聚合）"""
    data = await list_requests(user, kind=kind, status=status, project_id=project_id,
                               keyword=keyword, page=page, page_size=page_size)
    return {"code": 200, "message": "success", "data": data}
