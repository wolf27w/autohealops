# -*- coding: utf-8 -*-
"""C3 跨域时间线 API。"""
from fastapi import APIRouter, Depends

from app.middleware.permission import require_any_user
from app.services import timeline_service

router = APIRouter(prefix="/api/v1/timeline")


@router.get("")
async def timeline(object_type: str, object_id: int, trace_id: str = "",
                   limit: int = 200, user=Depends(require_any_user)):
    """对象级时间线：alert/ticket/approval/application/host/db/cluster。"""
    data = await timeline_service.build_timeline(object_type, object_id, user,
                                                 trace_id=trace_id, limit=min(max(1, limit), 500))
    if data is None:
        return {"code": 404, "message": "对象不存在或无权访问", "data": None}
    return {"code": 200, "message": "success", "data": data}
