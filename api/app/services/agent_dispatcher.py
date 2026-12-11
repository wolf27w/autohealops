"""多专职 Agent 路由器（Dispatcher）。

根据告警的 runtime_type / resource_type / fault_type / source 自动选择最匹配的专职 Agent Profile，
按 Profile 收敛只读工具集，提供受控交接（handoff）防死循环校验，以及底层节点/DB 告警风暴抑制。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class AgentProfile:
    """专职诊断 Agent 配置画像。"""

    key: str
    name: str
    runtime_types: tuple[str, ...]
    prompt_addon: str
    allowed_tools: tuple[str, ...]
    handoff_targets: tuple[str, ...]
    max_handoffs: int = 2


# ============ 预置 5 个专职 Agent Profile ============

K8S_AGENT = AgentProfile(
    key="k8s_agent",
    name="Kubernetes 集群与工作负载诊断专家",
    runtime_types=("k8s", "kubernetes"),
    prompt_addon=(
        "你是 Kubernetes 诊断专家，优先排查 Pod 调度/驱逐/探针/资源配额/HPA/Node 状态"
        "与 Deployment 变更记录；若确认基础设施正常且异常源自应用内部逻辑或数据库，可交接对应专家。"
    ),
    allowed_tools=(
        "describe_pod",
        "get_pod_metrics",
        "get_hpa",
        "get_deployment",
        "get_probe_config",
        "list_revisions",
        "compare_revisions",
        "get_workload_env",
        "get_workload_events_timeline",
        "get_change_history",
        "get_crash_logs",
        "search_logs",
        "compare_images",
        "compare_cluster_images",
        "query_metrics",
        "rag_search",
    ),
    handoff_targets=("service_agent", "db_agent"),
    max_handoffs=2,
)

SWARM_DOCKER_AGENT = AgentProfile(
    key="swarm_docker_agent",
    name="Docker / Swarm 容器诊断专家",
    runtime_types=("docker", "swarm", "docker_swarm", "container"),
    prompt_addon=(
        "你是 Docker / Swarm 容器诊断专家，重点排查容器重启循环、OOMKilled、镜像版本差异、"
        "启动日志与宿主机资源瓶颈；必要时可交接应用服务、宿主机或数据库专家。"
    ),
    allowed_tools=(
        "search_logs",
        "get_crash_logs",
        "collect_startup_evidence",
        "collect_oom_evidence",
        "query_metrics",
        "get_change_history",
        "compare_images",
        "rag_search",
    ),
    handoff_targets=("service_agent", "vm_jar_agent", "db_agent"),
    max_handoffs=2,
)

VM_JAR_AGENT = AgentProfile(
    key="vm_jar_agent",
    name="虚拟机 / Jar 进程与宿主机资源诊断专家",
    runtime_types=("vm", "host", "bare_metal", "jar", "systemd", "process"),
    prompt_addon=(
        "你是虚拟机与 Jar 进程诊断专家，重点排查宿主机 CPU/内存/磁盘/网络指标、JVM 内存与线程、"
        "Jar 包配置及进程崩溃日志；若问题指向应用业务或下游数据库，可交接对应专家。"
    ),
    allowed_tools=(
        "jvm_diag",
        "inspect_jar",
        "collect_oom_evidence",
        "collect_startup_evidence",
        "search_logs",
        "get_crash_logs",
        "query_metrics",
        "get_change_history",
        "rag_search",
    ),
    handoff_targets=("service_agent", "db_agent"),
    max_handoffs=2,
)

DB_AGENT = AgentProfile(
    key="db_agent",
    name="数据库健康与性能诊断专家",
    runtime_types=("database", "db", "mysql", "postgres", "postgresql", "redis", "mongodb", "oracle", "mssql"),
    prompt_addon=(
        "你是数据库诊断专家，优先通过数据库健康检查与监控指标定位慢 SQL、锁等待/死锁、"
        "连接池耗尽、主从延迟及底层存储/CPU 瓶颈，并区分数据库自身故障与应用侧异常调用。"
    ),
    allowed_tools=(
        "query_db_health",
        "query_metrics",
        "search_logs",
        "get_workload_events_timeline",
        "rag_search",
    ),
    handoff_targets=("k8s_agent", "vm_jar_agent", "service_agent"),
    max_handoffs=2,
)

SERVICE_AGENT = AgentProfile(
    key="service_agent",
    name="应用服务 / JVM / 启动与日志诊断专家",
    runtime_types=("service", "application", "app", "jvm", "java"),
    prompt_addon=(
        "你是应用服务诊断专家，重点分析应用错误日志、启动失败链路、OOM/GC 与 JVM 现场、"
        "配置与版本变更差异；若确认根因在 K8s 基础设施、宿主机或数据库层，可交接对应专家。"
    ),
    allowed_tools=(
        "search_logs",
        "get_crash_logs",
        "collect_startup_evidence",
        "collect_oom_evidence",
        "jvm_diag",
        "inspect_jar",
        "describe_pod",
        "get_pod_metrics",
        "get_probe_config",
        "get_workload_env",
        "list_revisions",
        "compare_revisions",
        "get_workload_events_timeline",
        "get_change_history",
        "compare_images",
        "compare_cluster_images",
        "query_metrics",
        "rag_search",
    ),
    handoff_targets=("k8s_agent", "db_agent", "vm_jar_agent", "swarm_docker_agent"),
    max_handoffs=2,
)

AGENT_PROFILES: dict[str, AgentProfile] = {
    p.key: p
    for p in (K8S_AGENT, SWARM_DOCKER_AGENT, VM_JAR_AGENT, DB_AGENT, SERVICE_AGENT)
}

# ============ 路由特征词表 ============

_DB_HINTS = (
    "database", "db", "mysql", "postgres", "postgresql", "pg", "redis",
    "mongodb", "mongo", "oracle", "mssql", "mariadb", "tidb", "rds",
    "slow_sql", "slowsql", "deadlock", "lock_wait", "innodb", "replication_lag",
    "too_many_connections", "connection_pool",
)
_SWARM_DOCKER_HINTS = ("docker", "swarm", "docker_swarm", "containerd", "compose")
_VM_JAR_HINTS = (
    "vm", "bare_metal", "baremetal", "host", "systemd", "jar",
    "node_exporter", "ecs", "cvm", "linux_host",
)
_K8S_INFRA_HINTS = (
    "node_not_ready", "evicted", "unschedulable", "imagepull", "errimagepull",
    "crashloopbackoff", "probe", "liveness", "readiness", "hpa", "pvc",
    "ingress", "kubelet", "apiserver", "coredns", "oomkilled",
)
_K8S_RESOURCE_HINTS = (
    "k8s", "kubernetes", "pod", "node", "deployment", "statefulset",
    "daemonset", "replicaset", "hpa", "cluster", "kube",
)
_SERVICE_FAULT_HINTS = (
    "jvm", "gc", "heap", "oom", "startup", "boot", "exception",
    "5xx", "500", "502", "503", "504", "timeout", "latency", "thread_pool",
)

_INFRA_RESOURCE_TYPES = frozenset({
    "node", "host", "vm", "bare_metal", "cluster",
    "db", "database", "mysql", "postgres", "postgresql", "redis", "mongodb", "rds",
})


def _norm(value: Any) -> str:
    return str(value).strip().lower() if value is not None else ""


def _tokenize(text: str) -> set[str]:
    """将文本拆分为词元集合（保留完整词与下划线子词），避免 vm 误匹配 jvm。"""
    tokens: set[str] = set()
    for part in re.split(r"[^a-z0-9_]+", text.lower()):
        if not part:
            continue
        tokens.add(part)
        if "_" in part:
            tokens.update(sub for sub in part.split("_") if sub)
    return tokens


def _has_hint(text: str, hints: tuple[str, ...]) -> bool:
    tokens = _tokenize(text)
    return any(h in tokens for h in hints)


def _pick_field(alert_data: dict, context: dict, *keys: str) -> str:
    for src in (alert_data, context):
        for k in keys:
            v = _norm(src.get(k))
            if v:
                return v
    return ""


def get_profile(key: str) -> AgentProfile | None:
    """按 key 获取专职 Agent Profile。"""
    return AGENT_PROFILES.get(key)


def list_profiles() -> list[AgentProfile]:
    """返回所有预置专职 Agent Profile。"""
    return list(AGENT_PROFILES.values())


def dispatch(alert_data: dict, context: dict | None = None) -> AgentProfile:
    """根据 runtime_type / resource_type / fault_type / source 路由到最匹配的专职 Agent。"""
    ctx = context or {}
    runtime_type = _pick_field(alert_data, ctx, "runtime_type", "runtime")
    resource_type = _pick_field(alert_data, ctx, "resource_type", "target_type", "kind")
    fault_type = _pick_field(alert_data, ctx, "fault_type", "alert_type", "category")
    source = _pick_field(alert_data, ctx, "source", "alert_source", "monitor_source")

    combined = " ".join(x for x in (runtime_type, resource_type, fault_type, source) if x)

    # 1. 数据库类告警优先路由到 db_agent
    if (
        runtime_type in DB_AGENT.runtime_types
        or resource_type in DB_AGENT.runtime_types
        or _has_hint(combined, _DB_HINTS)
    ):
        return DB_AGENT

    # 2. 显式 runtime_type 精确匹配
    if runtime_type in SWARM_DOCKER_AGENT.runtime_types:
        return SWARM_DOCKER_AGENT

    if runtime_type in VM_JAR_AGENT.runtime_types:
        return VM_JAR_AGENT

    if runtime_type in K8S_AGENT.runtime_types:
        if (
            resource_type in ("service", "application", "app", "jvm")
            and _has_hint(fault_type, _SERVICE_FAULT_HINTS)
            and not _has_hint(fault_type, _K8S_INFRA_HINTS)
        ):
            return SERVICE_AGENT
        return K8S_AGENT

    if runtime_type in SERVICE_AGENT.runtime_types:
        return SERVICE_AGENT

    # 3. 无显式 runtime_type 时按 resource_type / source / fault_type 启发式匹配
    if _has_hint(combined, _SWARM_DOCKER_HINTS):
        return SWARM_DOCKER_AGENT

    if _has_hint(combined, _VM_JAR_HINTS):
        return VM_JAR_AGENT

    if _has_hint(combined, _K8S_INFRA_HINTS) or _has_hint(f"{resource_type} {source}", _K8S_RESOURCE_HINTS):
        return K8S_AGENT

    # 4. 默认兜底到应用服务诊断专家
    return SERVICE_AGENT


def filter_tools_for_profile(tools: list[dict], profile: AgentProfile) -> list[dict]:
    """按 Profile 的 allowed_tools 过滤工具列表；若过滤后为空则安全回退全量只读工具。"""
    if not tools:
        return []

    allowed = set(profile.allowed_tools)
    filtered = [
        t for t in tools
        if t.get("name") in allowed and t.get("permission", "readonly") == "readonly"
    ]
    if filtered:
        return filtered

    # 安全回退：返回全量只读工具，防止空工具集导致 Agent 无法采集证据
    readonly_fallback = [t for t in tools if t.get("permission", "readonly") == "readonly"]
    return readonly_fallback if readonly_fallback else list(tools)


def can_handoff(from_key: str, to_key: str, current_handoffs: int) -> bool:
    """控制专职 Agent 间受控交接（默认最多 2 次，防死循环）。"""
    if not from_key or not to_key or from_key == to_key:
        return False
    source_profile = AGENT_PROFILES.get(from_key)
    if source_profile is None or to_key not in AGENT_PROFILES:
        return False
    if current_handoffs < 0 or current_handoffs >= source_profile.max_handoffs:
        return False
    return to_key in source_profile.handoff_targets


def _is_infra_alert(alert: dict) -> tuple[bool, str]:
    """判断告警是否属于底层基础设施（节点/宿主机/数据库），并返回类型标记（db / node / ""）。"""
    rt = _norm(alert.get("resource_type") or alert.get("runtime_type") or alert.get("kind"))
    ft = _norm(alert.get("fault_type"))
    src = _norm(alert.get("source"))
    blob = f"{rt} {ft} {src}"

    if rt in DB_AGENT.runtime_types or _has_hint(blob, _DB_HINTS):
        return True, "db"
    if rt in ("node", "host", "vm", "bare_metal", "cluster") or "node_not_ready" in ft:
        return True, "node"
    if rt in _INFRA_RESOURCE_TYPES:
        return True, "node"
    return False, ""


def _extract_node_id(alert: dict) -> str:
    return _norm(
        alert.get("node_name")
        or alert.get("node")
        or alert.get("host_name")
        or alert.get("host")
        or alert.get("host_ip")
        or alert.get("instance")
    )


def _extract_db_id(alert: dict) -> str:
    return _norm(
        alert.get("db_instance")
        or alert.get("db_host")
        or alert.get("database")
        or alert.get("datasource")
        or alert.get("db_name")
    )


def should_suppress_for_storm(
    alert_data: dict,
    active_infra_alerts: list[dict],
) -> tuple[bool, str]:
    """告警风暴抑制：当底层节点或 DB 正在诊断时，抑制同一节点/DB 上层衍生服务的并发重复诊断。"""
    if not active_infra_alerts:
        return False, ""

    # 底层节点/DB 自身告警不互相抑制
    is_self_infra, _ = _is_infra_alert(alert_data)
    if is_self_infra:
        return False, ""

    self_id = _norm(alert_data.get("alert_id") or alert_data.get("id"))
    self_cluster = _norm(alert_data.get("cluster_id"))
    self_node = _extract_node_id(alert_data)
    self_db = _extract_db_id(alert_data)
    self_msg = _norm(alert_data.get("message") or alert_data.get("status_info"))

    for infra in active_infra_alerts:
        if not isinstance(infra, dict):
            continue
        infra_id = _norm(infra.get("alert_id") or infra.get("id"))
        if self_id and infra_id and self_id == infra_id:
            continue

        is_infra, infra_kind = _is_infra_alert(infra)
        if not is_infra:
            continue

        infra_cluster = _norm(infra.get("cluster_id"))
        if self_cluster and infra_cluster and self_cluster != infra_cluster:
            continue

        if infra_kind == "db":
            infra_db = _extract_db_id(infra) or _norm(infra.get("resource_name"))
            if infra_db and (infra_db == self_db or (self_msg and infra_db in self_msg)):
                return (
                    True,
                    f"底层数据库 {infra_db} 正在诊断中（告警 {infra_id or 'active'}），抑制上层衍生服务重复诊断",
                )
        elif infra_kind == "node":
            infra_node = _extract_node_id(infra) or _norm(infra.get("resource_name"))
            if infra_node and self_node and infra_node == self_node:
                return (
                    True,
                    f"底层节点 {infra_node} 正在诊断中（告警 {infra_id or 'active'}），抑制同节点上层服务重复诊断",
                )

    return False, ""
