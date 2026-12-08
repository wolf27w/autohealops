# -*- coding: utf-8 -*-
"""应用健康探测（RES-05，2026-12-08）。

按 runtime 探测真实状态，替换原「Phase 1 仅登记」占位：
- k8s Deployment：GetDeploymentStatus ready/ready_replicas
- k8s 其他 kind：ListPods 按名称前缀匹配，有 Ready 即 ok
- jar：SSH + systemctl is-active <unit_name>
- docker/swarm：adapter 未接入（E1/E3），返回 unknown 并明确原因
- health_check.url：HTTP GET，2xx 视为 ok（可选补充判定）

状态口径：ok / unreachable / unknown
"""
from __future__ import annotations

import asyncio
import json
import urllib.request

from app.core.logging import get_logger

logger = get_logger("api-server.app_health")


def derive_k8s_status(result: dict) -> tuple[str, str]:
    """Deployment 探测结果 → (status, reason)。纯函数。"""
    if not result.get("success"):
        return "unreachable", (result.get("message") or "探测失败")[:200]
    if result.get("ready") and int(result.get("ready_replicas") or 0) > 0:
        return "ok", f"{result.get('ready_replicas')}/{result.get('replicas')} 副本就绪"
    return "unreachable", f"副本未就绪 {result.get('ready_replicas') or 0}/{result.get('replicas') or 0}"


def derive_pods_status(pods: list[dict]) -> tuple[str, str]:
    """Pod 列表 → (status, reason)。纯函数。"""
    if not pods:
        return "unreachable", "未找到运行中的 Pod"
    ready = [p for p in pods if p.get("ready")]
    if ready:
        return "ok", f"{len(ready)}/{len(pods)} 个 Pod 就绪"
    return "unreachable", f"0/{len(pods)} 个 Pod 就绪"


def derive_systemd_status(active: str | None, unit: str) -> tuple[str, str]:
    """systemctl is-active 输出 → (status, reason)。纯函数。"""
    value = (active or "").strip()
    if value == "active":
        return "ok", f"{unit} active"
    return "unreachable", f"{unit} {value or 'unknown'}"


async def _probe_k8s(target: dict) -> tuple[str, str]:
    from app.clients.executor_client import executor_client

    cluster_id = int(target.get("cluster_id"))
    namespace = str(target.get("namespace") or "")
    kind = str(target.get("kind") or "deployment").lower()
    name = str(target.get("name") or "")
    if kind == "deployment":
        res = await executor_client.acall(
            executor_client.get_deployment_status, cluster_id, namespace, name)
        return derive_k8s_status(res)
    res = await executor_client.acall(executor_client.list_pods, cluster_id, namespace)
    if not res.get("success"):
        return "unreachable", (res.get("error") or "Pod 列表获取失败")[:200]
    pods = [p for p in (res.get("pods") or []) if str(p.get("name") or "").startswith(name)]
    return derive_pods_status(pods)


async def _probe_jar(target: dict) -> tuple[str, str]:
    from app.core.database import async_session
    from app.models import Host
    from app.services import host_ssh

    try:
        host_id = int(target.get("host_id"))
    except (TypeError, ValueError):
        return "unknown", "target.host_id 非法"
    unit = str(target.get("unit_name") or "").strip()
    if not unit:
        return "unknown", "未配置 systemd unit_name，无法探测"
    async with async_session() as session:
        host = await session.get(Host, host_id)
    if host is None:
        return "unreachable", f"主机 {host_id} 不存在"
    conn = None
    try:
        conn = await asyncio.wait_for(host_ssh.connect(host, connect_timeout=8), timeout=15)
        result = await asyncio.wait_for(conn.run(f"systemctl is-active {unit}"), timeout=15)
        return derive_systemd_status(result.stdout, unit)
    except asyncio.TimeoutError:
        return "unreachable", "SSH 连接或命令超时"
    except Exception as e:  # noqa: BLE001
        return "unreachable", host_ssh.describe_error(e)[:200]
    finally:
        if conn is not None:
            conn.close()
            try:
                await conn.wait_closed()
            except Exception:  # noqa: BLE001
                pass


async def _probe_http(url: str) -> tuple[str, str]:
    def _get():
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status

    try:
        code = await asyncio.to_thread(_get)
        if 200 <= code < 300:
            return "ok", f"HTTP {code}"
        return "unreachable", f"HTTP {code}"
    except Exception as e:  # noqa: BLE001
        return "unreachable", f"HTTP 探测失败：{str(e)[:160]}"


def _health_check(app) -> dict:
    raw = app.health_check_json
    if not raw:
        return {}
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


async def probe(app) -> dict:
    """探测单个应用，返回 {status, reason, runtime_type, target}。"""
    from app.services.application_service import parse_target

    target = parse_target(app.target_json)
    runtime = app.runtime_type
    if runtime == "k8s":
        try:
            status, reason = await _probe_k8s(target)
        except Exception as e:  # noqa: BLE001
            status, reason = "unreachable", str(e)[:200]
    elif runtime == "jar":
        status, reason = await _probe_jar(target)
    elif runtime in ("docker", "swarm"):
        status, reason = "unknown", f"{runtime} adapter 未接入（E1/E3）"
    else:
        status, reason = "unknown", f"不支持的 runtime：{runtime}"

    hc = _health_check(app)
    url = str(hc.get("url") or "").strip()
    if url and status == "ok":
        http_status, http_reason = await _probe_http(url)
        status = http_status
        reason = f"{reason}；{http_reason}"

    return {"status": status, "reason": reason, "runtime_type": runtime, "target": target}


async def refresh_all(limit: int = 200) -> int:
    """批量刷新应用状态（后台定时）。返回更新数量。"""
    from sqlalchemy import select

    from app.core.database import async_session
    from app.models import Application

    async with async_session() as session:
        apps = list((await session.execute(select(Application).limit(limit))).scalars())
    updated = 0
    for app in apps:
        try:
            result = await probe(app)
        except Exception as e:  # noqa: BLE001
            logger.warning("应用 %s 健康探测异常: %s", app.id, e)
            continue
        async with async_session() as session:
            row = await session.get(Application, app.id)
            if row is not None and row.status != result["status"]:
                row.status = result["status"]
                updated += 1
                await session.commit()
    return updated
