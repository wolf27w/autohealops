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

from app.core.config import settings
from app.core.database import async_session
from app.middleware.permission import require_any_user, require_operator
from app.models import (
    DiagnosisSession,
    ProjectClusterNS,
    UserClusterPermission,
    UserProjectPermission,
)
from app.services import run_service as svc
from app.services.agent_protocol import AgentBudgetExceeded, AgentCall, snapshot as budget_snapshot, validate_call
from app.services.user_permission_service import check_cluster_permission, get_project_role

router = APIRouter(prefix="/api/v1/runs")


def _ok(data=None, message: str = "success"):
    return {"code": 200, "message": message, "data": data}


def _err(code: int, message: str):
    return {"code": code, "message": message, "data": None}


async def _deny_run_access(user, run: dict, write: bool = False):
    """Run 级鉴权（C-1 越权修复）：admin 全量；创建人本人放行；其余按目标集群/项目校验。

    write=True 时要求 operate 级别（集群 operate / 项目 operate|manager）；
    读只需 read（集群 read / 项目任意角色）。

    为什么需要：`/runs/{id}/session` 会把 Run 的 cluster_id/namespace/pod 带进诊断会话，
    而会话侧 exec_in_pod 只校验会话归属。若不在这里拦住，任何登录用户都能对
    **别人集群**的 Pod 建会话并执行命令。
    """
    if getattr(user, "role", None) == "admin":
        return None
    if run.get("created_by") and run["created_by"] == user.id:
        return None
    required = "operate" if write else "read"
    target = run.get("target") or {}
    if not isinstance(target, dict):
        target = {}
    try:
        cluster_id = int(target.get("cluster_id") or 0)
    except (TypeError, ValueError):
        cluster_id = 0
    if cluster_id:
        ns = str(target.get("namespace") or "")
        # 只读 + 未指定 namespace 时，有该集群任意 ns 授权即可（与 resources._deny_cluster 一致）
        if await check_cluster_permission(user, cluster_id, ns, required, allow_any_namespace=not ns):
            return None
        return _err(403, "无权访问该 Run：缺少目标集群权限")
    pid = run.get("project_id")
    if pid:
        try:
            role = await get_project_role(user, int(pid))
        except (TypeError, ValueError):
            role = None
        if role and (not write or role in ("operate", "manager")):
            return None
    return _err(403, "无权访问该 Run")


async def _check_run_access(run_id: int, user, write: bool = False):
    """统一 Run 可见性校验：返回 (run, err)。

    err 非空时调用方直接 `return err`（404 不存在 / 403 无权），不会抛 500。
    口径与 list_runs 一致：项目授权 ∪ 自己创建；admin 全量。
    """
    run = await svc.get_run(run_id, include_steps=False)
    if run is None:
        return None, _err(404, "Run 不存在")
    if denied := await _deny_run_access(user, run, write=write):
        return None, denied
    return run, None


async def _visible_project_ids(user) -> list[int]:
    """非 admin 的可见项目：直接项目授权 ∪ 有集群授权的集群所关联的项目。"""
    async with async_session() as session:
        pids = set((await session.execute(
            select(UserProjectPermission.project_id)
            .where(UserProjectPermission.user_id == user.id).distinct()
        )).scalars().all())
        cluster_ids = (await session.execute(
            select(UserClusterPermission.cluster_id)
            .where(UserClusterPermission.user_id == user.id).distinct()
        )).scalars().all()
        if cluster_ids:
            pids |= set((await session.execute(
                select(ProjectClusterNS.project_id)
                .where(ProjectClusterNS.cluster_id.in_(cluster_ids)).distinct()
            )).scalars().all())
    return sorted(pids)


@router.get("")
async def list_runs(status: str = "", source: str = "", resource_type: str = "",
                    project_id: int | None = None, include_archived: bool = False,
                    page: int = 1, page_size: int = 20, user=Depends(require_any_user)):
    # 列表可见范围（C-2 越权修复）：非 admin 只看「有权限的项目内的 Run + 自己创建的 Run」
    visible_ids: list[int] | None = None
    visible_uid: int | None = None
    if getattr(user, "role", None) != "admin":
        visible_ids = await _visible_project_ids(user)
        visible_uid = user.id
    data = await svc.list_runs(
        status=status or None, source=source or None,
        resource_type=resource_type or None, project_id=project_id,
        include_archived=include_archived,
        page=page, page_size=page_size,
        visible_project_ids=visible_ids, visible_user_id=visible_uid,
    )
    return _ok(data)


@router.post("")
async def create_run(payload: dict, user=Depends(require_any_user)):
    if getattr(user, "role", None) != "admin":
        from app.services.user_permission_service import get_project_role
        pid = payload.get("project_id")
        if not pid:
            return _err(403, "仅超级管理员或项目管理员可发起诊断（缺少 project_id）")
        try:
            role = await get_project_role(user, int(pid))
        except (TypeError, ValueError):
            return _err(400, "project_id 必须为整数")
        if role != "manager":
            return _err(403, "仅该项目管理员或超级管理员可发起诊断")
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


@router.post("/migrate-sessions")
async def migrate_sessions(payload: dict | None = None, user=Depends(require_any_user)):
    """R7：把历史「应用诊断助手」会话迁移为归档 Run（admin，可重复执行）。"""
    if getattr(user, "role", "") != "admin":
        return _err(403, "需要管理员权限")
    from app.services.session_migration_service import migrate_sessions_to_runs

    body = payload or {}
    try:
        limit = max(1, min(int(body.get("limit") or 1000), 5000))
    except (TypeError, ValueError):
        limit = 1000
    result = await migrate_sessions_to_runs(limit=limit, dry_run=bool(body.get("dry_run")))
    return _ok(result, "迁移完成")


@router.get("/{run_id}/capabilities")
async def get_capabilities(run_id: int, user=Depends(require_any_user)):
    """P6：当前 Run 资源类型允许的能力清单。"""
    run, err = await _check_run_access(run_id, user)
    if err:
        return err
    from app.services import capability_router_service as router
    data = await router.for_run(run_id)
    if data is None:
        return _err(404, "Run 不存在")
    return _ok(data)


@router.post("/{run_id}/capabilities/check")
async def check_capability(run_id: int, payload: dict, user=Depends(require_operator)):
    """P6：校验某能力是否允许（不允许返回 403）。"""
    run, err = await _check_run_access(run_id, user)
    if err:
        return err
    from app.services import capability_router_service as router
    data = await router.for_run(run_id)
    if data is None:
        return _err(404, "Run 不存在")
    cap = str(payload.get("capability") or "").strip()
    decision = router.check(data["resource_type"], cap)
    if not decision.allowed:
        return _err(403, decision.reason)
    return _ok({"allowed": True, "capability": cap, "resource_type": data["resource_type"]})


@router.post("/{run_id}/agents/{agent}/collect")
async def agent_collect(run_id: int, agent: str, payload: dict | None = None,
                        user=Depends(require_operator)):
    """D3：执行一次 App/DB Agent 取证（只读工具），结果写 trace + findings。"""
    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
    if agent not in ("app", "db"):
        return _err(400, "agent 仅支持 app / db")
    from app.services import agent_runner_service

    body = payload or {}
    tools = None
    if isinstance(body.get("tools"), list) and body["tools"]:
        tools = []
        for item in body["tools"]:
            if isinstance(item, str):
                tools.append((item, {}))
            elif isinstance(item, dict) and item.get("name"):
                tools.append((str(item["name"]), item.get("args") if isinstance(item.get("args"), dict) else {}))
    try:
        data = await agent_runner_service.run_agent(run_id, agent, tools)
    except KeyError:
        return _err(404, "Run 不存在")
    return _ok(data)


@router.get("/{run_id}/report")
async def get_report(run_id: int, user=Depends(require_any_user)):
    """D4：深度诊断报告（根因/证据/时间线/缺口/回滚建议）。"""
    run, err = await _check_run_access(run_id, user)
    if err:
        return err
    from app.services.diagnosis_report_service import build_report
    data = await build_report(run_id)
    if data is None:
        return _err(404, "Run 不存在")
    return _ok(data)


@router.get("/{run_id}/trace")
async def get_trace(run_id: int, user=Depends(require_any_user)):
    """P5：全链路调用树（parent_step_id）+ 参数/返回/耗时/Token 汇总。"""
    run, err = await _check_run_access(run_id, user)
    if err:
        return err
    data = await svc.get_trace(run_id)
    if data is None:
        return _err(404, "Run 不存在")
    return _ok(data)


@router.get("/{run_id}/context")
async def get_context(run_id: int, user=Depends(require_any_user)):
    """P3：Agent 共享 IncidentContext（只读）。"""
    run, err = await _check_run_access(run_id, user)
    if err:
        return err
    from app.services.incident_context_service import get_context as _ctx

    data = await _ctx(run_id)
    if data is None:
        return _err(404, "Run 不存在")
    return _ok(data)


@router.post("/{run_id}/converge")
async def converge(run_id: int, payload: dict | None = None, user=Depends(require_operator)):
    """P4：Lead 收敛判定（默认只评估；apply=true 时充分则写结论、不足则记录缺口）。"""
    from app.services.convergence_service import converge as _converge

    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err

    body = payload or {}
    try:
        threshold = float(body.get("threshold") or 80)
    except (TypeError, ValueError):
        threshold = 80.0
    data = await _converge(run_id, threshold=max(0.0, min(threshold, 100.0)), apply=bool(body.get("apply")))
    if data is None:
        return _err(404, "Run 不存在")
    return _ok(data)


@router.get("/{run_id}")
async def get_run(run_id: int, user=Depends(require_any_user)):
    run = await svc.get_run(run_id)
    if run is None:
        return _err(404, "Run 不存在")
    if denied := await _deny_run_access(user, run):
        return denied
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
    if denied := await _deny_run_access(user, run):
        return denied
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
    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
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
            parent_step_id=payload.get("parent_step_id"),
            params=payload.get("params") if isinstance(payload.get("params"), dict) else None,
        )
    except KeyError:
        return _err(404, "Run 不存在")
    except AgentBudgetExceeded as e:
        return _err(429, f"预算超限（{e.limit}）：{e.reason}")
    except ValueError as e:
        return _err(400, str(e))
    return _ok(step)


@router.post("/{run_id}/agent-calls")
async def agent_call(run_id: int, payload: dict, user=Depends(require_operator)):
    """P1/P2：Agent 互调统一入口（记录步骤 + 预算校验）。

    body: {from_agent, to_agent, intent, payload?, depth?, call_no?, timeout_s?, retries?}
    """
    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
    call = AgentCall(
        run_id=run_id,
        from_agent=str(payload.get("from_agent") or ""),
        to_agent=str(payload.get("to_agent") or ""),
        intent=str(payload.get("intent") or ""),
        payload=payload.get("payload") if isinstance(payload.get("payload"), dict) else {},
        depth=int(payload.get("depth") or 0),
        call_no=int(payload.get("call_no") or 1),
        timeout_s=payload.get("timeout_s"),
        retries=payload.get("retries"),
    )
    err = validate_call(call)
    if err:
        return _err(400, err)
    try:
        step = await svc.append_step(
            run_id=run_id, agent=call.from_agent, action=call.intent,
            status="running", call_no=call.call_no, depth=call.depth, tool=call.to_agent,
            parent_step_id=payload.get("parent_step_id"),
            params=call.payload if call.payload else None,
        )
    except KeyError:
        return _err(404, "Run 不存在")
    except AgentBudgetExceeded as e:
        return _err(429, f"预算超限（{e.limit}）：{e.reason}")
    except ValueError as e:
        return _err(400, str(e))
    return _ok({"step": step, "budget": await budget_snapshot(run_id), "protocol": {
        "timeout_s": call.timeout_s or getattr(settings, "AGENT_CALL_TIMEOUT_SECONDS", 60),
        "retries": call.retries if call.retries is not None else getattr(settings, "AGENT_CALL_RETRIES", 1),
    }})


@router.patch("/{run_id}/steps/{step_id}")
async def finish_step(run_id: int, step_id: int, payload: dict, user=Depends(require_operator)):
    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
    try:
        step = await svc.finish_step(
            step_id, run_id=run_id, status=payload.get("status", "done"),
            result_summary=payload.get("result_summary"),
            tokens=payload.get("tokens"),
            result=payload.get("result") if isinstance(payload.get("result"), dict) else None,
        )
    except AgentBudgetExceeded as e:
        return _err(429, f"预算超限（{e.limit}）：{e.reason}")
    except ValueError as e:
        return _err(400, str(e))
    if step is None:
        return _err(404, "步骤不存在")
    return _ok(step)


@router.post("/{run_id}/resolve")
async def resolve_run(run_id: int, payload: dict, user=Depends(require_operator)):
    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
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
    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
    run = await svc.fail_run(run_id, reason=(payload.get("reason") or "处理失败").strip())
    if run is None:
        return _err(404, "Run 不存在")
    return _ok(run)


@router.post("/{run_id}/rerun")
async def rerun(run_id: int, user=Depends(require_operator)):
    """R6：重跑取证 —— 以原 Run 的目标/上下文克隆一条新的待处理 Run。"""
    origin, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
    payload = {
        "title": (origin.get("title") or "")[:110] + "（重跑）",
        "source": "manual",
        "resource_type": origin.get("resource_type") or "k8s",
        "object_name": origin.get("object_name") or "",
        "target": origin.get("target") or {},
        "alert_id": origin.get("alert_id"),
        "project_id": origin.get("project_id"),
    }
    try:
        run = await svc.create_run(payload, created_by=user.id)
    except ValueError as e:
        return _err(400, str(e))
    return _ok(run, "已创建重跑任务")


@router.post("/{run_id}/rebuild")
async def rebuild(run_id: int, payload: dict, user=Depends(require_operator)):
    """R6：发起重建 —— 生成 k8s_change 审批单（写操作必须走审批）。"""
    from app.services import approval_engine_service as engine

    run, err = await _check_run_access(run_id, user, write=True)
    if err:
        return err
    if run.get("resource_type") != "k8s":
        return _err(400, "仅 K8s 类型 Run 支持发起重建")

    target = dict(run.get("target") or {})
    if not target.get("cluster_id") or not target.get("namespace"):
        return _err(400, "Run 缺少集群/命名空间信息，无法重建")
    action = str(payload.get("action") or "rolling_restart").strip()
    if action not in ("rolling_restart", "delete_pod"):
        return _err(400, "action 仅支持 rolling_restart / delete_pod")
    name = str(target.get("name") or "").strip()
    if not name:
        return _err(400, "Run 缺少目标对象名，无法重建")

    req = {
        "cluster_id": int(target["cluster_id"]),
        "namespace": str(target["namespace"]),
        "name": name,
        "kind": str(target.get("kind") or ("pod" if action == "delete_pod" else "deployment")),
    }
    result = await engine.create_generic(
        biz_type="k8s_change", biz_id=run_id, project_id=run.get("project_id"),
        target=req, action=action, params={}, risk="medium", user=user,
        comment=f"Run #{run_id} 发起重建",
    )
    if not result.get("ok"):
        return _err(int(result.get("code") or 400), result.get("message") or "创建审批失败")
    return _ok({"approval_id": result.get("id"), "existed": bool(result.get("existed"))}, "已提交审批")
