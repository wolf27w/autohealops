# -*- coding: utf-8 -*-
"""故障处理 Run API（2026-12-07）。

- GET    /api/v1/runs            列表（状态/来源/类型过滤）
- POST   /api/v1/runs            手动创建（描述问题，可带类型与对象）
- GET    /api/v1/runs/{id}       详情（含 agent_steps trace）
- POST   /api/v1/runs/{id}/steps 追加 Agent 步骤（trace）
- PATCH  /api/v1/runs/{id}/steps/{step_id}  结束步骤
- POST   /api/v1/runs/{id}/resolve  收敛（写结论/结果/原因/处置）
- POST   /api/v1/runs/{id}/fail     失败
"""
from fastapi import APIRouter, Depends
from sqlalchemy import select

from app.core.database import async_session
from app.middleware.permission import require_any_user, require_operator
from app.models import DiagnosisSession
from app.services import run_service as svc

router = APIRouter(prefix="/api/v1/runs")


def _ok(data=None, message: str = "success"):
    return {"code": 200, "message": message, "data": data}


def _err(code: int, message: str):
    return {"code": code, "message": message, "data": None}


@router.get("")
async def list_runs(status: str = "", source: str = "", resource_type: str = "",
                    project_id: int | None = None, page: int = 1, page_size: int = 20,
                    user=Depends(require_any_user)):
    data = await svc.list_runs(
        status=status or None, source=source or None,
        resource_type=resource_type or None, project_id=project_id,
        page=page, page_size=page_size,
    )
    return _ok(data)


@router.post("")
async def create_run(payload: dict, user=Depends(require_any_user)):
    # R3：允许只传 description（resource_type=auto 时自动识别），统一归一化后再校验
    payload = svc.normalize_payload(payload)
    err = svc.validate_create(payload)
    if err:
        return _err(400, err)
    try:
        run = await svc.create_run(payload, created_by=user.id)
    except ValueError as e:
        return _err(400, str(e))
    return _ok(run, "Run 已创建")


@router.get("/{run_id}")
async def get_run(run_id: int, user=Depends(require_any_user)):
    run = await svc.get_run(run_id)
    if run is None:
        return _err(404, "Run 不存在")
    # R5：附带当前用户在该 Run 上的追问会话（没有则为 None）
    async with async_session() as session:
        sess = (await session.execute(
            select(DiagnosisSession)
            .where(DiagnosisSession.run_id == run_id, DiagnosisSession.user_id == user.id)
            .order_by(DiagnosisSession.id.desc())
            .limit(1)
        )).scalar_one_or_none()
    run["session_id"] = sess.id if sess else None
    return _ok(run)


_RUN_CATEGORY = {"k8s": "app", "docker": "app", "jar": "app", "db": "db", "node": "node"}


@router.post("/{run_id}/session")
async def open_run_session(run_id: int, user=Depends(require_any_user)):
    """R5：打开（或复用）该 Run 的追问会话。

    会话绑定 run_id，复用现有诊断助手多轮对话能力；前端随后走
    /api/v1/agent/sessions/{id}/messages 收发消息。
    """
    run = await svc.get_run(run_id, include_steps=False)
    if run is None:
        return _err(404, "Run 不存在")
    async with async_session() as session:
        existing = (await session.execute(
            select(DiagnosisSession)
            .where(DiagnosisSession.run_id == run_id, DiagnosisSession.user_id == user.id)
            .order_by(DiagnosisSession.id.desc())
            .limit(1)
        )).scalar_one_or_none()
        if existing is not None:
            return _ok({"session_id": existing.id, "reused": True})

        target = run.get("target") or {}
        try:
            cluster_id = int(target.get("cluster_id") or 0)
        except (TypeError, ValueError):
            cluster_id = 0
        sess = DiagnosisSession(
            user_id=user.id,
            cluster_id=cluster_id,
            namespace=str(target.get("namespace") or ""),
            pod_name=str(target.get("name") or run.get("object_name") or ""),
            service=str(target.get("deployment") or target.get("name") or ""),
            container=str(target.get("container") or ""),
            title=f"Run #{run_id} 追问：{run.get('title') or ''}"[:200],
            status="active",
            category=_RUN_CATEGORY.get(str(run.get("resource_type") or ""), "app"),
            alert_id=run.get("alert_id"),
            run_id=run_id,
            source="agent",
        )
        session.add(sess)
        await session.commit()
        await session.refresh(sess)
        return _ok({"session_id": sess.id, "reused": False})


@router.post("/{run_id}/steps")
async def append_step(run_id: int, payload: dict, user=Depends(require_operator)):
    agent = (payload.get("agent") or "").strip()
    action = (payload.get("action") or "").strip()
    if not agent or not action:
        return _err(400, "agent / action 不能为空")
    try:
        step = await svc.append_step(
            run_id=run_id, agent=agent, action=action,
            status=payload.get("status", "running"),
            call_no=int(payload.get("call_no") or 1),
            depth=int(payload.get("depth") or 0),
            tool=payload.get("tool"),
        )
    except KeyError:
        return _err(404, "Run 不存在")
    except ValueError as e:
        return _err(400, str(e))
    return _ok(step)


@router.patch("/{run_id}/steps/{step_id}")
async def finish_step(run_id: int, step_id: int, payload: dict, user=Depends(require_operator)):
    try:
        step = await svc.finish_step(
            step_id, status=payload.get("status", "done"),
            result_summary=payload.get("result_summary"),
        )
    except ValueError as e:
        return _err(400, str(e))
    if step is None:
        return _err(404, "步骤不存在")
    return _ok(step)


@router.post("/{run_id}/resolve")
async def resolve_run(run_id: int, payload: dict, user=Depends(require_operator)):
    if not payload.get("conclusion"):
        return _err(400, "conclusion 不能为空")
    try:
        confidence = float(payload.get("confidence") or 0)
    except (TypeError, ValueError):
        return _err(400, "confidence 必须是数字")
    run = await svc.resolve_run(
        run_id, confidence=confidence, conclusion=payload["conclusion"],
        result=payload.get("result"), cause=payload.get("cause"), action=payload.get("action"),
    )
    if run is None:
        return _err(404, "Run 不存在")
    return _ok(run)


@router.post("/{run_id}/fail")
async def fail_run(run_id: int, payload: dict, user=Depends(require_operator)):
    run = await svc.fail_run(run_id, reason=(payload.get("reason") or "处理失败").strip())
    if run is None:
        return _err(404, "Run 不存在")
    return _ok(run)
