# -*- coding: utf-8 -*-
"""故障处理 Run 服务（2026-12-07）。

职责：
- 创建 Run（告警自动 / 手动描述），校验来源与资源类型
- 查询 Run 列表 / 详情（含 agent_steps）
- 追加 / 结束 Agent 步骤（trace）
- 收敛（resolved）与失败（failed）

结论写 diagnosis_runs；证据细节由 Agent 写入 findings（复用 D2 证据总线）。
"""
import json
import re
from datetime import datetime

from sqlalchemy import desc, func, select

from app.core.database import async_session
from app.models import AgentStep, DiagnosisRun
from app.models.diagnosis_run import RUN_STATUSES, RUN_TYPES, STEP_STATUSES


def _loads(raw):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None


def run_to_dict(r: DiagnosisRun, include_steps: bool = False) -> dict:
    data = {
        "id": r.id,
        "title": r.title,
        "source": r.source,
        "resource_type": r.resource_type,
        "object_name": r.object_name or "",
        "target": _loads(r.target_json),
        "status": r.status,
        "outcome": getattr(r, "outcome", "in_progress") or "in_progress",
        "outcome_reason": getattr(r, "outcome_reason", "") or "",
        "progress": r.progress or 0,
        "confidence": float(r.confidence or 0),
        "conclusion": r.conclusion,
        "result": _loads(r.result_json),
        "cause": _loads(r.cause_json),
        "action": _loads(r.action_json),
        "alert_id": r.alert_id,
        "dedup_key": getattr(r, "dedup_key", None),
        "ticket_id": r.ticket_id,
        "project_id": r.project_id,
        "created_by": r.created_by,
        "started_at": str(r.started_at) if r.started_at else None,
        "resolved_at": str(r.resolved_at) if r.resolved_at else None,
        "created_at": str(r.created_at) if r.created_at else None,
        "updated_at": str(r.updated_at) if r.updated_at else None,
    }
    if include_steps:
        data["steps"] = []
    return data


def step_to_dict(s: AgentStep) -> dict:
    duration_ms = None
    if s.started_at and s.finished_at:
        try:
            duration_ms = int((s.finished_at - s.started_at).total_seconds() * 1000)
        except TypeError:
            duration_ms = None
    return {
        "id": s.id,
        "run_id": s.run_id,
        "parent_step_id": getattr(s, "parent_step_id", None),
        "seq": s.seq,
        "agent": s.agent,
        "call_no": s.call_no,
        "depth": s.depth,
        "status": s.status,
        "action": s.action,
        "tool": s.tool,
        "params": _loads(getattr(s, "params_json", None)),
        "result": _loads(getattr(s, "result_json", None)),
        "tokens": int(getattr(s, "tokens", 0) or 0),
        "duration_ms": duration_ms,
        "result_summary": s.result_summary,
        "started_at": str(s.started_at) if s.started_at else None,
        "finished_at": str(s.finished_at) if s.finished_at else None,
    }


def validate_create(payload: dict) -> str | None:
    """返回错误信息；合法返回 None。纯函数，便于离线单测。"""
    if not payload.get("title", "").strip():
        return "title 不能为空"
    if payload.get("source", "manual") not in ("alert", "manual", "proactive", "inspection"):
        return "source 仅支持 alert / manual / proactive / inspection"
    rt = payload.get("resource_type", "k8s")
    if rt not in RUN_TYPES:
        return f"resource_type 仅支持 {', '.join(RUN_TYPES)}"
    return None


# ===== R3：描述问题 → 资源类型自动识别 + 对象解析（纯函数） =====
_TYPE_KEYWORDS = (
    ("db", ("数据库", "mysql", "redis", "postgres", "mongo", "oracle", "慢查询", "死锁", "sql")),
    ("node", ("节点", "主机", "虚拟机", "宿主机", "node", "kubelet", "磁盘", "内存不足", "cpu 高")),
    ("docker", ("docker", "容器", "swarm", "compose")),
    ("jar", ("jar", "java", "jvm", "spring", "进程")),
)
_NS_NAME_RE = re.compile(r"\b([a-z0-9][-a-z0-9]{0,62})/([a-z0-9][-a-z0-9.]{0,252})\b")


def detect_resource_type(text: str, default: str = "k8s") -> str:
    """根据问题描述推断资源类型（先命中先得；未命中回落 default）。纯函数。"""
    s = (text or "").lower()
    for rt, words in _TYPE_KEYWORDS:
        if any(w in s for w in words):
            return rt
    return default


def parse_object_ref(text: str) -> dict | None:
    """从描述中解析 k8s 对象引用 namespace/name。纯函数；解析不到返回 None。"""
    m = _NS_NAME_RE.search((text or "").lower())
    if not m:
        return None
    return {"namespace": m.group(1), "name": m.group(2)}


def normalize_payload(payload: dict) -> dict:
    """R3：补 title（取描述首行）、resource_type=auto 时自动识别、description 写入 target。纯函数。"""
    p = dict(payload or {})
    desc = str(p.get("description") or "").strip()
    if not str(p.get("title") or "").strip() and desc:
        p["title"] = desc.splitlines()[0][:120]
    rt = str(p.get("resource_type") or "auto").strip().lower()
    if rt == "auto":
        p["resource_type"] = detect_resource_type(desc or str(p.get("title") or ""))
    if desc:
        target = dict(p.get("target") or {})
        target.setdefault("description", desc)
        if not target.get("namespace") or not target.get("name"):
            ref = parse_object_ref(desc)
            if ref:
                target.setdefault("namespace", ref["namespace"])
                target.setdefault("name", ref["name"])
                p["resource_type"] = p.get("resource_type") or "k8s"
        p["target"] = target
        if not str(p.get("object_name") or "").strip():
            ns, name = target.get("namespace"), target.get("name")
            if ns and name:
                p["object_name"] = f"{ns}/{name}"
    return p


def _dumps(obj) -> str | None:
    if obj is None:
        return None
    return json.dumps(obj, ensure_ascii=False)


async def create_run(payload: dict, created_by: int = 0) -> dict:
    payload = normalize_payload(payload)
    err = validate_create(payload)
    if err:
        raise ValueError(err)
    async with async_session() as session:
        r = DiagnosisRun(
            title=payload["title"].strip(),
            source=payload.get("source", "manual"),
            resource_type=payload.get("resource_type", "k8s"),
            object_name=(payload.get("object_name") or "").strip(),
            target_json=_dumps(payload.get("target")),
            alert_id=payload.get("alert_id"),
            ticket_id=payload.get("ticket_id"),
            project_id=payload.get("project_id"),
            created_by=created_by,
        )
        session.add(r)
        await session.commit()
        await session.refresh(r)
        return run_to_dict(r)


async def get_run(run_id: int, include_steps: bool = True) -> dict | None:
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            return None
        data = run_to_dict(r)
        if include_steps:
            steps = (await session.execute(
                select(AgentStep).where(AgentStep.run_id == run_id).order_by(AgentStep.id)
            )).scalars().all()
            data["steps"] = [step_to_dict(s) for s in steps]
        return data


async def list_runs(status: str | None = None, source: str | None = None,
                    resource_type: str | None = None, project_id: int | None = None,
                    include_archived: bool = False,
                    page: int = 1, page_size: int = 20,
                    visible_project_ids: list[int] | None = None,
                    visible_user_id: int | None = None) -> dict:
    """分页查 Run。

    visible_project_ids / visible_user_id 为 None 时行为不变（全量）；
    传入时只返回「项目在可见集合内 或 由该用户创建」的 Run（列表越权过滤）。
    """
    page = max(1, page)
    page_size = max(1, min(page_size, 100))
    async with async_session() as session:
        stmt = select(DiagnosisRun)
        if status:
            stmt = stmt.where(DiagnosisRun.status == status)
        if source:
            stmt = stmt.where(DiagnosisRun.source == source)
        if resource_type:
            stmt = stmt.where(DiagnosisRun.resource_type == resource_type)
        if project_id is not None:
            stmt = stmt.where(DiagnosisRun.project_id == project_id)
        if visible_user_id is not None:
            from sqlalchemy import or_
            cond = DiagnosisRun.created_by == visible_user_id
            if visible_project_ids:
                cond = or_(DiagnosisRun.project_id.in_(visible_project_ids), cond)
            stmt = stmt.where(cond)
        if not include_archived:
            # R7 迁移进来的历史诊断会话（target 带 session_id、已归档）默认不展示，
            # 避免把旧的「巡检」会话当成新故障刷屏；需要看历史时显式打开。
            from sqlalchemy import and_, not_
            stmt = stmt.where(not_(and_(
                DiagnosisRun.status == "resolved",
                DiagnosisRun.target_json.like('%"session_id"%'),
            )))
        total = (await session.execute(
            select(func.count()).select_from(stmt.subquery())
        )).scalar() or 0
        rows = (await session.execute(
            stmt.order_by(desc(DiagnosisRun.id)).offset((page - 1) * page_size).limit(page_size)
        )).scalars().all()
        return {
            "items": [run_to_dict(r) for r in rows],
            "total": int(total),
            "page": page,
            "page_size": page_size,
        }


async def append_step(run_id: int, agent: str, action: str, status: str = "running",
                      call_no: int = 1, depth: int = 0, tool: str | None = None,
                      parent_step_id: int | None = None, params: dict | None = None) -> dict:
    if status not in STEP_STATUSES:
        raise ValueError(f"status 仅支持 {', '.join(STEP_STATUSES)}")
    # P2 护栏：深度 + 调用次数（超限抛 AgentBudgetExceeded，由 API 转 429 并降级）
    from app.services.agent_protocol import consume_call
    await consume_call(run_id, depth=depth)
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            raise KeyError("run 不存在")
        seq = (await session.execute(
            select(func.coalesce(func.max(AgentStep.seq), 0)).where(AgentStep.run_id == run_id)
        )).scalar() or 0
        s = AgentStep(
            run_id=run_id, seq=int(seq) + 1, agent=agent, action=action,
            status=status, call_no=call_no, depth=depth, tool=tool,
            parent_step_id=parent_step_id,
            params_json=_dumps(params) if params is not None else None,
        )
        session.add(s)
        if r.status in ("pending",):
            r.status = "running"
        if r.started_at is None:
            r.started_at = datetime.now()
        await session.commit()
        await session.refresh(s)
        return step_to_dict(s)


async def finish_step(step_id: int, status: str = "done", result_summary: str | None = None,
                      tokens: int | None = None, result: dict | None = None,
                      run_id: int | None = None) -> dict | None:
    if status not in STEP_STATUSES:
        raise ValueError(f"status 仅支持 {', '.join(STEP_STATUSES)}")
    from app.services.agent_protocol import consume_tokens
    async with async_session() as session:
        s = await session.get(AgentStep, step_id)
        if s is None or (run_id is not None and s.run_id != run_id):
            return None
        if tokens:
            try:
                await consume_tokens(s.run_id, int(tokens))
            except Exception as e:  # noqa: BLE001
                s.status = "blocked"
                s.result_summary = f"Token 预算超限：{e}"
                s.finished_at = datetime.now()
                await session.commit()
                raise
        s.status = status
        if result_summary is not None:
            s.result_summary = result_summary
        if result is not None:
            s.result_json = _dumps(result)
        if tokens is not None:
            s.tokens = int(tokens or 0)
        s.finished_at = datetime.now()
        await session.commit()
        return step_to_dict(s)


async def resolve_run(run_id: int, confidence: float, conclusion: str,
                      result: dict | None = None, cause: dict | None = None,
                      action: dict | None = None) -> dict | None:
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            return None
        r.status = "resolved"
        r.progress = 100
        r.confidence = confidence
        r.conclusion = conclusion
        r.result_json = _dumps(result)
        r.cause_json = _dumps(cause)
        r.action_json = _dumps(action)
        r.resolved_at = datetime.now()
        await session.commit()
        await session.refresh(r)
        return run_to_dict(r)


async def fail_run(run_id: int, reason: str) -> dict | None:
    async with async_session() as session:
        r = await session.get(DiagnosisRun, run_id)
        if r is None:
            return None
        r.status = "failed"
        r.conclusion = reason
        await session.commit()
        await session.refresh(r)
        return run_to_dict(r)


async def get_trace(run_id: int) -> dict | None:
    """P5：返回 Run 的调用树（parent_step_id）+ 汇总（调用数/Token/总耗时）。"""
    data = await get_run(run_id, include_steps=True)
    if data is None:
        return None
    steps = data.pop("steps", [])
    roots = build_trace_tree(steps)
    total_ms = sum(s.get("duration_ms") or 0 for s in steps)
    total_tokens = sum(int(s.get("tokens") or 0) for s in steps)
    return {
        "run_id": run_id,
        "status": data.get("status"),
        "summary": {
            "steps": len(steps),
            "tokens": total_tokens,
            "duration_ms": total_ms,
        },
        "tree": roots,
    }


def build_trace_tree(steps: list[dict]) -> list[dict]:
    """P5：按 parent_step_id 组装调用树（纯函数，便于离线单测）。"""
    by_id = {s["id"]: {**s, "children": []} for s in steps}
    roots: list[dict] = []
    for s in steps:
        node = by_id[s["id"]]
        parent = by_id.get(s.get("parent_step_id"))
        if parent is not None:
            parent["children"].append(node)
        else:
            roots.append(node)

    def _sort(nodes):
        nodes.sort(key=lambda x: x.get("seq") or 0)
        for n in nodes:
            _sort(n["children"])

    _sort(roots)
    return roots
