# -*- coding: utf-8 -*-
"""主动诊断（应用巡检）服务

场景（老板 2026-10-15）：工作负载「资源持续高水位」或「频繁重启」但**没有触发告警**时，
平台也能主动去诊断（不建告警、不打扰），并保证诊断数据给全（日志+JVM+指标，复用快速诊断预采集）。

产出：`diagnosis_sessions`（source='proactive'）→ 在「应用诊断助手」里以「巡检」标识展示。

判定口径
--------
- 高水位：「持续」= 连续两轮巡检都命中（Redis 记忆上一轮），阈值可配（CPU/内存 %，默认 85）。
- 频繁重启：Prometheus `increase(kube_pod_container_status_restarts_total[30m]) >= N`（默认 2）。
- 豁免：已有在途告警（pending/awaiting_approval/ticketed）的资源跳过；同一资源冷却期内不重复（默认 12h）。
- 单轮上限：每轮最多自动诊断 N 个（默认 5），避免刷屏/成本失控。

开关与参数（system_settings，改完即时生效）
- proactive_diagnosis_enabled（默认 true）
- proactive_scan_interval_min（默认 30，限幅 5~1440）
- proactive_cooldown_hours（默认 12）
- proactive_cpu_threshold / proactive_mem_threshold（默认 85）
- proactive_restart_inc（默认 2）
"""
import asyncio
import json
import re
from datetime import datetime

from sqlalchemy import select

from app.clients.executor_client import executor_client
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import redis_pool
from app.models import AgentStep, Alert, Cluster, DiagnosisRun, DiagnosisSession
from app.services import agent_service, prometheus_service
from app.services.system_setting_service import get_bool, get_float, get_int

logger = get_logger("api-server.proactive")

# Pod 名 → 工作负载名前缀剥离（与前端大屏一致）
_WL_STRIP = re.compile(r"(-[0-9a-f]{5,10}-[0-9a-z]{5}|-[0-9]+|-[0-9a-f]{5,10})$")

DEFAULT_INTERVAL_MIN = 30
DEFAULT_COOLDOWN_HOURS = 12
DEFAULT_CPU_PCT = 85.0
DEFAULT_MEM_PCT = 85.0
DEFAULT_RESTART_INC = 2
MAX_DIAG_PER_CYCLE = 5

# 在途告警状态（有则跳过，交给既有告警闭环处理，避免重复诊断）
_OPEN_ALERT_STATUS = ("pending", "awaiting_approval", "ticketed")

# 工作负载资源使用率（相对 limit，%）。usage/limit*100
_MEM_PCT_PROMQL = (
    'sum by(namespace,pod) (container_memory_working_set_bytes{container!="",container!="POD"}) '
    '/ on(namespace,pod) group_left '
    'sum by(namespace,pod) (kube_pod_container_resource_limits{resource="memory"}) * 100'
)
_CPU_PCT_PROMQL = (
    'sum by(namespace,pod) (rate(container_cpu_usage_seconds_total{container!="",container!="POD"}[5m])) '
    '/ on(namespace,pod) group_left '
    'sum by(namespace,pod) (kube_pod_container_resource_limits{resource="cpu"}) * 100'
)
# 近 30 分钟容器重启增量
_RESTART_INC_PROMQL = 'increase(kube_pod_container_status_restarts_total{namespace!=""}[30m])'


# ---------------- 配置读取（失败一律回退默认，不影响主流程） ----------------

async def _config() -> dict:
    interval = await get_int("proactive_scan_interval_min", DEFAULT_INTERVAL_MIN)
    return {
        "enabled": await get_bool("proactive_diagnosis_enabled", True),
        "interval_min": max(5, min(interval, 24 * 60)),
        "cooldown_hours": max(1, await get_int("proactive_cooldown_hours", DEFAULT_COOLDOWN_HOURS)),
        "cpu_pct": await get_float("proactive_cpu_threshold", DEFAULT_CPU_PCT),
        "mem_pct": await get_float("proactive_mem_threshold", DEFAULT_MEM_PCT),
        "restart_inc": max(1, await get_int("proactive_restart_inc", DEFAULT_RESTART_INC)),
    }


# ---------------- 巡检扫描 ----------------

async def _high_water_hits(cluster_id: int, cfg: dict, interval_min: int) -> list[dict]:
    """高水位命中（连续两轮才算「持续」）。返回 [{namespace, pod, reason}]。"""
    hits: list[dict] = []
    for metric, promql, thr, label in (
        ("mem", _MEM_PCT_PROMQL, cfg["mem_pct"], "内存使用率持续偏高"),
        ("cpu", _CPU_PCT_PROMQL, cfg["cpu_pct"], "CPU 使用率持续偏高"),
    ):
        r = await prometheus_service.query(cluster_id, promql)
        if not r.get("success"):
            continue
        for item in r.get("result", []):
            v = item.get("value")
            m = item.get("metric") or {}
            ns, pod = (m.get("namespace") or ""), (m.get("pod") or "")
            if not pod or v is None or v < thr:
                continue
            key = f"proactive:hot:{cluster_id}:{ns}:{pod}:{metric}"
            try:
                seen = await redis_pool.exists(key)
                await redis_pool.set(key, "1", ex=int(interval_min * 60 * 1.6))
            except Exception:  # noqa: BLE001
                seen = 0
            if not seen:
                continue  # 本轮首次命中，下轮确认“持续”再诊
            hits.append({"namespace": ns, "pod": pod,
                         "reason": f"{label}（当前 {v:.0f}%，超过阈值 {thr:.0f}%）"})
    return hits


async def _restart_hits(cluster_id: int, cfg: dict) -> list[dict]:
    """频繁重启命中。"""
    hits: list[dict] = []
    r = await prometheus_service.query(cluster_id, _RESTART_INC_PROMQL)
    if not r.get("success"):
        return hits
    for item in r.get("result", []):
        v = item.get("value")
        m = item.get("metric") or {}
        ns, pod = (m.get("namespace") or ""), (m.get("pod") or "")
        if not pod or v is None or v < cfg["restart_inc"]:
            continue
        hits.append({"namespace": ns, "pod": pod,
                     "reason": f"近 30 分钟容器重启 {v:.0f} 次（未触发告警）"})
    return hits


async def _has_open_alert(cluster_id: int, namespace: str, pod: str) -> bool:
    async with async_session() as s:
        q = (select(Alert.id)
             .where(Alert.cluster_id == cluster_id, Alert.namespace == namespace,
                    Alert.resource_name == pod, Alert.status.in_(_OPEN_ALERT_STATUS))
             .limit(1))
        return (await s.execute(q)).first() is not None


def _merge_hits(hits: list[dict]) -> list[dict]:
    """按 (namespace, pod) 合并，reason 多因并列。"""
    merged: dict[tuple, dict] = {}
    for h in hits:
        k = (h["namespace"], h["pod"])
        if k in merged:
            merged[k]["reason"] += "；" + h["reason"]
        else:
            merged[k] = dict(h)
    return list(merged.values())


async def _hpa_snapshot_text(cluster_id: int, namespace: str) -> str:
    """HPA 快照文本（资源/负载类主动诊断上下文用）：每个 HPA 一行摘要。

    异常/无数据一律返回 ""，绝不抛异常打断主流程。
    """
    if not cluster_id or not namespace:
        return ""
    try:
        r = await executor_client.acall(executor_client.list_hpa, cluster_id, namespace)
    except Exception as e:  # noqa: BLE001
        logger.debug("HPA 快照采集失败（跳过）: %s", e)
        return ""
    if not r.get("success"):
        return ""
    items = r.get("items") or []
    if not items:
        return ""
    lines = []
    for it in items:
        name = it.get("name", "")
        tk = it.get("target_kind", "")
        tn = it.get("target_name", "")
        mn = it.get("min_replicas", "")
        mx = it.get("max_replicas", "")
        cur = it.get("current_replicas", "")
        des = it.get("desired_replicas", "")
        msum = ""
        metrics = it.get("metrics") or []
        if metrics:
            m = metrics[0]
            mname = m.get("name") or m.get("type") or ""
            if m.get("current_available") is False:
                mcur = "unknown"
            elif "utilization" in (m.get("target_type") or "").lower():
                mcur = f"{m.get('current_utilization')}%"
            else:
                mcur = str(m.get("current_value", ""))
            msum = f" {mname}={mcur}"
        lines.append(f"{name} target={tk}/{tn} {mn}-{mx} {cur}/{des}{msum}")
    return "HPA 快照:\n" + "\n".join(lines)


async def _sync_run_from_result(run_id: int, res: dict) -> None:
    """把巡检诊断结果回写 Run（统一诊断分析对象）。"""
    fa = (res or {}).get("final_answer") or {}
    root = str(fa.get("root_cause") or "")
    failed = bool(fa.get("_fallback")) or any(
        m in root for m in ("调用失败", "所有模型调用失败", "402 Payment Required", "降级", "decide_error")
    )
    outcome = "diagnosis_failed" if failed else "manual_required"
    reason = "AI 模型不可用/诊断降级，未完成诊断" if failed else "巡检发现异常，需人工确认处理"
    async with async_session() as s:
        r = await s.get(DiagnosisRun, run_id)
        if r is not None:
            r.status = "failed" if failed else "resolved"
            r.progress = 100
            r.outcome = outcome
            r.outcome_reason = reason
            r.conclusion = root or fa.get("handling_advice") or "巡检诊断完成"
            r.cause_json = json.dumps(fa.get("root_cause_chain") or {"root_cause": root}, ensure_ascii=False)
            r.action_json = json.dumps(fa.get("suggestions_detail") or fa.get("suggestions") or [], ensure_ascii=False)
            r.result_json = json.dumps(fa, ensure_ascii=False)
            r.resolved_at = datetime.now()
        for i, st in enumerate((res or {}).get("tool_steps") or [], start=1):
            if not isinstance(st, dict):
                continue
            tool = str(st.get("tool") or st.get("name") or "tool")
            params = st.get("args") or st.get("tool_args") or {}
            result = st.get("output") or st.get("tool_output") or st.get("result") or ""
            s.add(AgentStep(
                run_id=run_id, seq=i, agent="proactive", status="done",
                action=tool, tool=tool,
                params_json=json.dumps(params, ensure_ascii=False) if not isinstance(params, str) else params,
                result_json=json.dumps(result, ensure_ascii=False) if not isinstance(result, str) else result,
                result_summary=str(result)[:500],
                finished_at=datetime.now(),
            ))
        await s.commit()


async def _diagnose(cluster: Cluster, namespace: str, pod: str, reason: str, user_id: int = 0) -> int:
    """建巡检会话 + 跑快速诊断（含容器日志/JVM/指标预采集），返回会话 id。

    user_id：后台自动巡检=0（系统）；手动定向巡检=触发者（这样触发者自己能看/操作，admin 也能）。
    """
    title = f"[巡检] {namespace}/{pod}: {reason}"[:200]
    problem = (
        f"平台主动巡检发现异常：{reason}。请全面诊断（结合资源趋势、容器 stdout 日志"
        f"（含上次重启实例）、JVM 堆/GC/线程、HPA/资源配额等），给出根因与处理建议。"
    )
    # 资源/负载类（高水位）诊断：附 HPA 快照，让 AI 一眼看到扩缩容状态（异常静默跳过，不打断主流程）
    if "使用率" in reason:
        hpa_snap = await _hpa_snapshot_text(cluster.id, namespace)
        if hpa_snap:
            problem += f"\n\n{hpa_snap}"
    from app.services import run_service
    run = await run_service.create_run({
        "title": title,
        "source": "proactive",
        "resource_type": "k8s",
        "object_name": f"{namespace}/{pod}"[:255],
        "target": {"cluster_id": cluster.id, "namespace": namespace, "pod": pod, "reason": reason},
    }, created_by=user_id)
    run_id = int(run["id"])
    async with async_session() as s:
        sess = DiagnosisSession(
            user_id=user_id, cluster_id=cluster.id, namespace=namespace, pod_name=pod,
            title=title, status="active", source="proactive", run_id=run_id,
        )
        s.add(sess)
        await s.commit()
        await s.refresh(sess)
        sid = sess.id

    async with async_session() as s:
        sess = await s.get(DiagnosisSession, sid)
    try:
        res = await agent_service.run_agent_turn(sess, problem, cluster.name, deep=False)
        await _sync_run_from_result(run_id, res)
    except Exception as e:  # noqa: BLE001
        await _sync_run_from_result(run_id, {"final_answer": {"root_cause": f"巡检诊断失败：{e}", "_fallback": True}})
        raise
    return sid


async def run_scan(cluster_id: int | None = None, namespace: str = "", kinds: list[str] | None = None,
                   user_id: int = 0) -> dict:
    """执行一轮巡检。

    - 无参数 → 全平台自动巡检（后台周期用）。
    - 给 cluster_id / namespace / kinds → **定向巡检**：只扫指定范围
      （如某集群下某 namespace 的「有状态/无状态」工作负载）。
    返回汇总 + 命中清单。
    """
    cfg = await _config()
    kset = set(kinds or [])
    # 分布式锁：多副本只跑一个
    try:
        got = await redis_pool.set("lock:proactive_scan", "1", nx=True, ex=600)
    except Exception:  # noqa: BLE001
        got = True
    if not got:
        return {"skipped": True, "reason": "另一个巡检正在进行"}

    summary = {"clusters": 0, "scanned_workloads": 0, "hits": 0, "diagnosed": 0,
               "sessions": [], "items": [], "skipped_open_alert": 0, "skipped_cooldown": 0}
    try:
        async with async_session() as s:
            q = select(Cluster)
            if cluster_id:
                q = q.where(Cluster.id == cluster_id)
            else:
                # R26：后台自动巡检跳过关闭自愈的集群（省算力）；定向巡检（指定 cluster_id）不受限
                q = q.where(Cluster.auto_heal_enabled.is_(True))
            clusters = list((await s.execute(q)).scalars())
        for c in clusters:
            summary["clusters"] += 1
            # 范围工作负载（仅 kind 过滤需要查平台 workload 列表）
            base2kind: dict[tuple, str] = {}
            if kset:
                try:
                    wl = (await executor_client.acall(executor_client.list_workloads, c.id, namespace)).get("workloads") or []
                except Exception as e:  # noqa: BLE001
                    logger.warning("集群 %s 列工作负载失败: %s", c.id, e)
                    wl = []
                for w in wl:
                    if (w.get("kind") or "") not in kset:
                        continue
                    if namespace and w.get("namespace") != namespace:
                        continue
                    base2kind[(w.get("namespace"), w.get("name"))] = w.get("kind")
                summary["scanned_workloads"] += len(base2kind)
            hits: list[dict] = []
            try:
                hits += await _high_water_hits(c.id, cfg, cfg["interval_min"])
                hits += await _restart_hits(c.id, cfg)
            except Exception as e:  # noqa: BLE001
                logger.warning("集群 %s 巡检扫描异常: %s", c.id, e)
                continue
            merged = _merge_hits(hits)
            # 范围过滤（namespace / kinds）
            filtered: list[dict] = []
            for h in merged:
                if namespace and h["namespace"] != namespace:
                    continue
                if kset:
                    base = _WL_STRIP.sub("", h["pod"])
                    kind = base2kind.get((h["namespace"], base))
                    if kind not in kset:
                        continue
                    h["kind"] = kind
                    h["workload"] = base
                filtered.append(h)
            summary["hits"] += len(filtered)
            for h in filtered:
                if summary["diagnosed"] >= MAX_DIAG_PER_CYCLE:
                    break
                ns, pod = h["namespace"], h["pod"]
                cd_key = f"proactive:cooldown:{c.id}:{ns}:{pod}"
                try:
                    if await redis_pool.exists(cd_key):
                        summary["skipped_cooldown"] += 1
                        continue
                except Exception:  # noqa: BLE001
                    pass
                if await _has_open_alert(c.id, ns, pod):
                    summary["skipped_open_alert"] += 1
                    continue
                try:
                    sid = await _diagnose(c, ns, pod, h["reason"], user_id=user_id)
                    try:
                        await redis_pool.set(cd_key, str(sid), ex=cfg["cooldown_hours"] * 3600)
                    except Exception:  # noqa: BLE001
                        pass
                    summary["diagnosed"] += 1
                    item = {"id": sid, "cluster_id": c.id, "namespace": ns, "pod": pod,
                            "workload": h.get("workload"), "kind": h.get("kind"), "reason": h["reason"]}
                    summary["sessions"].append(item)
                    summary["items"].append(item)
                    logger.info("集群 %s 主动诊断会话 #%s：%s/%s（%s）", c.id, sid, ns, pod, h["reason"])
                except Exception as e:  # noqa: BLE001
                    logger.warning("集群 %s 主动诊断 %s/%s 失败: %s", c.id, ns, pod, e)
    finally:
        if got:  # 抢到锁（或 redis 不可用降级）→ 释放，避免阻塞后续巡检
            try:
                await redis_pool.delete("lock:proactive_scan")
            except Exception:  # noqa: BLE001
                pass
    return summary


async def background_loop() -> None:
    """周期巡检（间隔可配，默认 30 分钟）。"""
    while True:
        try:
            cfg = await _config()
            if cfg["enabled"]:
                await run_scan()
            interval = cfg["interval_min"]
        except Exception as e:  # noqa: BLE001
            logger.warning("主动诊断巡检异常: %s", e)
            interval = DEFAULT_INTERVAL_MIN
        await asyncio.sleep(interval * 60)
