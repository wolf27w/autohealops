# -*- coding: utf-8 -*-
"""P4：Lead 收敛判定（证据充分性 ≥80%，不足则标注缺口）（2026-12-08）。

- 按资源类型定义必备证据维度
- 每条 Finding 归入一个维度（关键词分类，纯函数）
- 充分性 = 0.7 * 维度覆盖率 + 0.3 * 平均置信度
- 不足：返回缺失维度与补采建议，并把缺口写成一条 blocked 步骤（不消耗互调预算）
"""
import json

from app.core.database import async_session
from app.models import AgentStep
from app.services import evidence_service, run_service
from app.services.incident_context_service import incident_id_for_run

# 资源类型 → 必备证据维度
REQUIRED_DIMS = {
    "k8s": ("metric", "log", "event", "spec"),
    "docker": ("metric", "log", "stats", "config"),
    "jar": ("jvm", "log", "config"),
    "db": ("metric", "slow_sql", "lock", "config"),
    "node": ("metric", "disk", "network", "log"),
}
DEFAULT_DIMS = ("metric", "log", "config")

# 维度 → 补采建议（给 Agent 的 next_queries 提示）
DIM_HINTS = {
    "metric": "拉取近 15 分钟 CPU/内存/重启次数指标",
    "log": "采集故障时间窗日志并定位异常栈",
    "event": "查询 K8s Event（FailedScheduling/Unhealthy/BackOff）",
    "spec": "读取工作负载 spec（镜像/探针/资源限制/环境变量）",
    "stats": "采集容器 stats（CPU/内存/网络/磁盘 IO）",
    "config": "读取当前配置（env/挂载/启动参数）",
    "jvm": "采集 JVM 指标与线程/堆信息",
    "slow_sql": "拉取慢查询 TopN 与执行计划",
    "lock": "检查 InnoDB 锁等待/死锁",
    "disk": "检查磁盘/inode 使用率与 IO 压力",
    "network": "检查连通性/丢包/连接数",
}

_DIM_KEYWORDS = (
    ("slow_sql", ("slow", "慢查询", "慢 sql", "query_time", "explain")),
    ("lock", ("lock", "锁等待", "死锁", "deadlock", "innodb")),
    ("jvm", ("jvm", "jstack", "heap", "gc ", "线程栈")),
    ("disk", ("disk", "磁盘", "inode", "df ", "iostat")),
    ("network", ("network", "网络", "tcp", "丢包", "连接数", "ping")),
    ("event", ("event", "事件", "failedScheduling", "unhealthy", "backoff")),
    ("log", ("log", "日志", "stack", "异常栈", "stderr")),
    ("stats", ("stats", "容器统计", "docker stats")),
    ("spec", ("spec", "yaml", "deployment", "daemonset", "statefulset", "探针")),
    ("config", ("config", "配置", "env", "环境变量", "启动参数", "挂载")),
    ("metric", ("metric", "指标", "prometheus", "cpu", "memory", "内存", "qps", "latency")),
)


def classify_dimension(finding: dict) -> str:
    """把一条 Finding 归入证据维度。纯函数；无法判断返回 other。"""
    text = " ".join(str(finding.get(k) or "") for k in ("source", "agent", "query", "query_text", "hypothesis", "result_summary", "target")).lower()
    for dim, words in _DIM_KEYWORDS:
        if any(w in text for w in words):
            return dim
    return "other"


def required_dims(resource_type: str) -> tuple:
    return REQUIRED_DIMS.get(str(resource_type or ""), DEFAULT_DIMS)


def assess(findings: list[dict], resource_type: str, threshold: float = 80.0) -> dict:
    """评估证据充分性。纯函数，便于离线单测。"""
    dims = required_dims(resource_type)
    covered: dict[str, float] = {}
    for f in findings:
        d = classify_dimension(f)
        if d in dims:
            conf = float(f.get("confidence") or 0)
            covered[d] = max(covered.get(d, 0.0), conf)
    coverage = len(covered) / len(dims) if dims else 0.0
    avg_conf = (sum(covered.values()) / len(covered)) if covered else 0.0
    score = round((0.7 * coverage + 0.3 * avg_conf) * 100, 1)
    missing = [d for d in dims if d not in covered]
    return {
        "score": score,
        "threshold": threshold,
        "sufficient": score >= threshold,
        "covered": sorted(covered.keys()),
        "missing": missing,
        "coverage": round(coverage * 100, 1),
        "recommendations": [DIM_HINTS.get(d, f"补充 {d} 证据") for d in missing],
    }


async def record_gap(run_id: int, assessment: dict) -> None:
    """把证据缺口写成 blocked 步骤（不消耗互调预算）。"""
    missing = "、".join(assessment.get("missing") or [])
    summary = f"证据充分性 {assessment.get('score')}% < {assessment.get('threshold')}%，缺口：{missing}"
    async with async_session() as session:
        from sqlalchemy import func, select
        seq = (await session.execute(
            select(func.coalesce(func.max(AgentStep.seq), 0)).where(AgentStep.run_id == run_id)
        )).scalar() or 0
        session.add(AgentStep(
            run_id=run_id, seq=int(seq) + 1, agent="lead", action="证据不足，需补充取证",
            status="blocked", call_no=1, depth=0,
            result_summary=json.dumps({
                "assessment": assessment,
                "recommendations": assessment.get("recommendations"),
            }, ensure_ascii=False)[:4000],
        ))
        await session.commit()


async def converge(run_id: int, threshold: float = 80.0, apply: bool = False) -> dict | None:
    """评估并（可选）收敛：充分 → 写结论；不足 → 标注缺口。"""
    run = await run_service.get_run(run_id, include_steps=False)
    if run is None:
        return None
    incident_id = incident_id_for_run(run_id)
    evidence = await evidence_service.list_findings(incident_id=incident_id, page=1, page_size=500)
    assessment = assess(evidence["items"], run.get("resource_type") or "", threshold=threshold)

    applied = False
    if apply:
        if assessment["sufficient"]:
            best = max(evidence["items"], key=lambda f: float(f.get("confidence") or 0), default=None)
            conclusion = (best.get("hypothesis") or best.get("result_summary") or "证据收敛完成") if best else "证据收敛完成"
            await run_service.resolve_run(
                run_id, confidence=float(best.get("confidence") or 0) if best else 0,
                conclusion=str(conclusion)[:4000],
                result={"convergence": assessment, "evidence_total": evidence["total"]},
                cause={"hypothesis": best.get("hypothesis")} if best else None,
            )
            applied = True
        else:
            await record_gap(run_id, assessment)
            applied = True

    return {
        "run_id": run_id,
        "incident_id": incident_id,
        "evidence_total": evidence["total"],
        "assessment": assessment,
        "applied": applied,
    }
