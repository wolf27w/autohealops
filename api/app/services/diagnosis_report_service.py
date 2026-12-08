# -*- coding: utf-8 -*-
"""D4：深度诊断报告（2026-12-08）。

把一次 Run 的结论、证据（findings）、调用链（steps）、收敛缺口组装成报告：
- root_cause / confidence：优先 Run 结论，其次最高置信度证据
- evidence：按 Agent 分组，保留摘要与来源
- timeline：AgentStep 顺序
- gaps：复用 P4 收敛评估（缺失证据维度 + 补采建议）
- rollback：按资源类型/对象给出回滚或降级建议
返回结构化 JSON + 可直接展示的 Markdown。
"""
from __future__ import annotations

from app.services import convergence_service, evidence_service, run_service
from app.services.incident_context_service import incident_id_for_run


def rollback_advice(resource_type: str, target: dict, fault_type: str = "") -> list[str]:
    """按资源类型给出回滚/降级建议（只给建议，不执行）。纯函数。"""
    rt = (resource_type or "").lower()
    ns = target.get("namespace") or ""
    name = target.get("name") or target.get("deployment") or target.get("resource_name") or ""
    kind = (target.get("kind") or "deployment").lower()
    if rt == "k8s":
        tips = []
        if kind in ("deployment", "statefulset", "daemonset") and ns and name:
            tips.append(f"回滚上一版本：kubectl rollout undo {kind}/{name} -n {ns}")
            tips.append(f"观察回滚：kubectl rollout status {kind}/{name} -n {ns}")
        elif ns and name:
            tips.append(f"重建实例：kubectl delete pod {name} -n {ns}（由控制器拉起）")
        tips.append("回滚前确认上一版本健康，并保留当前事件/日志作为证据")
        return tips
    if rt == "db":
        return [
            "写操作前先备份目标库/表，并在变更单记录回滚 SQL",
            "执行后只读校验：行数、关键字段、慢查询是否恢复",
            "无执行账号时只出建议，交 DBA 在外部执行",
        ]
    if rt == "docker":
        return ["docker service update --rollback <service>（Swarm）", "单机容器：重新拉起上一镜像 tag"]
    if rt == "jar":
        return ["systemctl restart <unit> 恢复旧进程", "保留上一版本 jar 与启动参数，必要时切回"]
    if rt == "node":
        return ["回滚最近一次系统/内核/配置变更", "重启前先摘流并确认副本冗余"]
    return ["回滚方案需人工确认"]


def _pick_root_cause(run: dict, findings: list[dict]) -> tuple[str, float]:
    if run.get("conclusion"):
        return str(run["conclusion"])[:2000], float(run.get("confidence") or 0)
    best = max(findings, key=lambda f: float(f.get("confidence") or 0), default=None)
    if best:
        text = best.get("hypothesis") or best.get("result_summary") or "证据已收集，待人工确认根因"
        return str(text)[:2000], float(best.get("confidence") or 0)
    return "暂无结论", 0.0


def render_markdown(report: dict) -> str:
    lines = [
        f"# 故障处理报告 · Run #{report['run_id']}",
        "",
        f"- 标题：{report.get('title') or '-'}",
        f"- 资源：{report.get('resource_type') or '-'} / {report.get('object_name') or '-'}",
        f"- 状态：{report.get('status') or '-'}",
        f"- 根因：{report.get('root_cause') or '-'}",
        f"- 置信度：{round(float(report.get('confidence') or 0) * 100)}%",
        "",
        "## 证据",
    ]
    if report.get("evidence"):
        for item in report["evidence"]:
            lines.append(f"- [{item.get('agent') or '-'} / {item.get('source') or '-'}] "
                         f"{(item.get('summary') or '')[:300]}")
    else:
        lines.append("- 暂无证据")
    lines += ["", "## 处理时间线"]
    if report.get("timeline"):
        for step in report["timeline"]:
            lines.append(f"- #{step.get('seq')} [{step.get('agent')}] {step.get('action')} "
                         f"({step.get('status')}, {step.get('duration_ms') or 0}ms)")
    else:
        lines.append("- 暂无步骤")
    lines += ["", "## 证据缺口"]
    gaps = (report.get("gaps") or {}).get("missing") or []
    lines.append("- " + ("、".join(gaps) if gaps else "无"))
    lines += ["", "## 回滚 / 降级建议"]
    for tip in report.get("rollback") or []:
        lines.append(f"- {tip}")
    return "\n".join(lines)


async def build_report(run_id: int) -> dict | None:
    run = await run_service.get_run(run_id, include_steps=True)
    if run is None:
        return None
    steps = run.pop("steps", [])
    incident_id = incident_id_for_run(run_id)
    findings = (await evidence_service.list_findings(incident_id=incident_id, page=1, page_size=500))["items"]
    assessment = convergence_service.assess(findings, run.get("resource_type") or "")
    root_cause, confidence = _pick_root_cause(run, findings)
    target = run.get("target") or {}

    evidence = [
        {"id": f.get("id"), "agent": f.get("agent"), "source": f.get("source"),
         "summary": f.get("hypothesis") or f.get("result_summary") or "",
         "confidence": float(f.get("confidence") or 0), "risk": f.get("risk")}
        for f in findings
    ]
    timeline = [
        {"seq": s.get("seq"), "agent": s.get("agent"), "action": s.get("action"),
         "status": s.get("status"), "duration_ms": s.get("duration_ms"),
         "tokens": s.get("tokens")}
        for s in sorted(steps, key=lambda x: x.get("seq") or 0)
    ]
    report = {
        "run_id": run_id,
        "title": run.get("title"),
        "resource_type": run.get("resource_type"),
        "object_name": run.get("object_name"),
        "status": run.get("status"),
        "confidence": confidence,
        "root_cause": root_cause,
        "evidence": evidence,
        "timeline": timeline,
        "gaps": assessment,
        "rollback": rollback_advice(run.get("resource_type") or "", target),
        "incident_id": incident_id,
        "evidence_total": len(findings),
    }
    report["markdown"] = render_markdown(report)
    return report
