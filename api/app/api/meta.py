# -*- coding: utf-8 -*-
"""元数据接口：状态机定义（A3）

前端按这里返回的定义渲染状态/按钮，避免前后端两份手写不一致。
"""
from fastapi import APIRouter, Depends

from app.middleware.permission import require_any_user
from app.services.state_machines import MACHINES, get_machine

router = APIRouter(prefix="/api/v1/meta")


@router.get("/state-machines")
async def list_state_machines(user=Depends(require_any_user)):
    return {"code": 200, "message": "success",
            "data": [m.describe() for m in MACHINES.values()]}


@router.get("/state-machine/{name}")
async def get_state_machine(name: str, user=Depends(require_any_user)):
    m = get_machine(name)
    if m is None:
        return {"code": 404, "message": "状态机不存在", "data": None}
    return {"code": 200, "message": "success", "data": m.describe()}
