# -*- coding: utf-8 -*-
"""AutoHealOps 独立 Worker 进程入口。

可通过 ``python -m app.worker_main`` 独立运行，承担平台后台定时循环与维护任务。
复用 ``app.main`` 中已带 Redis 分布式锁的 ``_interval_worker`` 与 ``_maintenance_loop``，
支持与 API 进程或多副本 Worker 并行运行而不重复执行。
"""
from __future__ import annotations

import asyncio
import signal
from typing import Callable, Coroutine, Any

from app.core.database import engine
from app.core.logging import get_logger
from app.main import (
    _agent_cluster_health_loop,
    _interval_worker,
    _maintenance_loop,
    _pull_clusters_refresh_loop,
    _run_due_db_approvals,
)

logger = get_logger("worker.main")


def _spawn_optional_loop(
    tasks: list[asyncio.Task[Any]],
    name: str,
    factory: Callable[[], Coroutine[Any, Any, Any]],
) -> None:
    """安全创建可选后台循环 Task，单个导入或启动失败不影响整体 Worker。"""
    try:
        tasks.append(asyncio.create_task(factory(), name=name))
    except Exception as e:  # noqa: BLE001
        logger.warning("后台循环 %s 启动失败: %s", name, e)


async def _build_background_tasks() -> list[asyncio.Task[Any]]:
    """构建并返回所有后台任务 Task 列表。"""
    tasks: list[asyncio.Task[Any]] = []

    # Oracle thick 模式必须抢在任何 thin 连接之前初始化
    try:
        from app.services.db_collector import _maybe_oracle_thick

        _maybe_oracle_thick()
    except Exception as e:  # noqa: BLE001
        logger.warning("Oracle thick 模式初始化跳过: %s", e)

    # 注册 Outbox 业务 handler
    try:
        from app.services import outbox_handlers  # noqa: F401
    except Exception as e:  # noqa: BLE001
        logger.warning("Outbox handler 注册失败: %s", e)

    # 1. 基于 _interval_worker（带 Redis 分布式锁）的周期任务
    from app.api.release import sync_stale_builds as _sync_stale_builds
    from app.api.stats import prewarm_dashboard
    from app.services import db_slow_event_service as _slow_evt
    from app.services.agent_endpoint_service import sync_from_clusters as _sync_agent_endpoints
    from app.services.agent_session_store import cleanup_expired as _cleanup_sessions
    from app.services.alert_auto_service import auto_process_alerts, escalate_stale_alerts
    from app.services.application_health_service import refresh_all as _refresh_app_health
    from app.services.approval_service import timeout_handler
    from app.services.cluster_credential_service import cleanup_stale_pending_clusters
    from app.services.evidence_service import purge_old as _purge_findings
    from app.services.log_alert_service import scan_log_alerts
    from app.services.outbox_service import dispatch_due as _outbox_dispatch
    from app.services.prompt_health_service import sweep as prompt_health_sweep
    from app.services.repair_plan_service import close_stale_repair_plans
    from app.services.run_bridge_service import (
        ensure_runs_for_recent_alerts as _ensure_recent_runs,
        sweep_closed_runs as _sweep_closed_runs,
    )
    from app.services.ticket_service import auto_close_tickets_for_resolved_alerts

    interval_specs: list[tuple[str, float, Callable[[], Coroutine[Any, Any, Any]], float]] = [
        ("审批超时", 30, timeout_handler, 60.0),
        ("告警自动处理", 30, auto_process_alerts, 150.0),
        ("修复超时转人工", 30, escalate_stale_alerts, 120.0),
        ("日志告警扫描", 30, scan_log_alerts, 120.0),
        ("告警恢复自动关单", 30, auto_close_tickets_for_resolved_alerts, 60.0),
        ("数据库审核定时执行", 30, _run_due_db_approvals, 60.0),
        ("僵尸计划收尾", 5, close_stale_repair_plans, 120.0),
        ("outbox 事件派发", 5, _outbox_dispatch, 60.0),
        ("Agent endpoint 同步", 30, _sync_agent_endpoints, 60.0),
        ("Run 收口扫描", 30, _sweep_closed_runs, 60.0),
        ("告警诊断 Run 补建", 60, _ensure_recent_runs, 120.0),
        ("应用健康探测", 300, _refresh_app_health, 120.0),
        ("证据库保留期清理", 86400, _purge_findings, 300.0),
        ("提示词模板体检", 3600, prompt_health_sweep, 180.0),
        ("慢SQL明细采集", 30, _slow_evt.collect_all_slow_events, 180.0),
        ("慢SQL明细清理", 86400, _slow_evt.purge_old_events, 300.0),
        ("会话历史保留期清理", 21600, _cleanup_sessions, 300.0),
        ("未连接凭证清理", 600, cleanup_stale_pending_clusters, 120.0),
        ("仪表盘预热", 10, prewarm_dashboard, 60.0),
        ("发布构建状态同步", 30, _sync_stale_builds, 90.0),
    ]

    for name, interval, fn, timeout in interval_specs:
        tasks.append(
            asyncio.create_task(
                _interval_worker(name, interval, fn, timeout),
                name=f"interval:{name}",
            )
        )

    # 可选 _interval_worker 任务（单项导入异常不阻断启动）
    try:
        from app.services.node_diagnosis_service import uncordon_ready_nodes

        tasks.append(
            asyncio.create_task(
                _interval_worker("节点恢复 uncordon", 300, uncordon_ready_nodes, 120.0),
                name="interval:节点恢复 uncordon",
            )
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("节点 uncordon 扫描启动失败: %s", e)

    try:
        from app.services.crash_log_service import collect_crash_logs, crash_log_enabled

        async def _crash_log_job() -> None:
            if not crash_log_enabled():
                return
            n = await collect_crash_logs()
            if n:
                logger.info("异常 Pod 日志留存完成：本轮留存 %d 份", n)

        tasks.append(
            asyncio.create_task(
                _interval_worker("异常Pod日志留存", 180, _crash_log_job, 300.0),
                name="interval:异常Pod日志留存",
            )
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("异常 Pod 日志留存启动失败: %s", e)

    try:
        from app.services.host_session_service import cleanup_chunks as _cleanup_host_chunks

        async def _cleanup_host_chunks_job() -> None:
            n = await _cleanup_host_chunks(7)
            if n:
                logger.info("已清理过期堡垒机录制块 %s 条", n)

        tasks.append(
            asyncio.create_task(
                _interval_worker("堡垒机录制清理", 43200, _cleanup_host_chunks_job, 300.0),
                name="interval:堡垒机录制清理",
            )
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("堡垒机录制清理启动失败: %s", e)

    try:
        from app.services.host_session_record_service import purge_old_recordings as _purge_cast

        async def _purge_cast_job() -> None:
            n = await _purge_cast(30)
            if n:
                logger.info("已清理过期会话录像 %s 条", n)

        tasks.append(
            asyncio.create_task(
                _interval_worker("会话录像清理", 43200, _purge_cast_job, 300.0),
                name="interval:会话录像清理",
            )
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("会话录像清理启动失败: %s", e)

    try:
        from app.services.credential_notice_service import check_credentials

        tasks.append(
            asyncio.create_task(
                _interval_worker("凭据到期提醒", 3600, check_credentials, 120.0),
                name="interval:凭据到期提醒",
            )
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("凭据到期提醒启动失败: %s", e)

    # 2. 周期维护循环（慢 SQL 采集 + 指标降采样/分区维护 + 快照/日志/事件清理，内置 Redis 分布式锁）
    tasks.append(asyncio.create_task(_maintenance_loop(), name="maintenance_loop"))

    # 3. Agent 集群健康检查 & pull 模式集群目标刷新
    tasks.append(asyncio.create_task(_agent_cluster_health_loop(), name="agent_cluster_health_loop"))
    tasks.append(asyncio.create_task(_pull_clusters_refresh_loop(), name="pull_clusters_refresh_loop"))

    # 4. 其他独立后台扫描循环
    optional_loops: list[tuple[str, str, str]] = [
        ("resource_alert_loop", "app.services.resource_alert_service", "background_loop"),
        ("recovery_sweep_loop", "app.services.alert_auto_service", "recovery_sweep_loop"),
        ("evicted_cleanup_loop", "app.services.evicted_cleanup_service", "evicted_cleanup_loop"),
        ("alert_digest_sweep_loop", "app.services.notification_service", "alert_digest_sweep_loop"),
        ("db_alert_loop", "app.services.db_alert_service", "background_loop"),
        ("pod_restart_loop", "app.services.pod_restart_service", "background_loop"),
        ("proactive_loop", "app.services.proactive_diagnosis_service", "background_loop"),
        ("executor_health_loop", "app.services.executor_health_service", "background_loop"),
        ("ai_usage_loop", "app.services.ai_usage_service", "background_loop"),
        ("host_monitor_loop", "app.services.host_monitor_service", "background_loop"),
        ("session_collect_loop", "app.services.session_collect_service", "background_loop"),
    ]
    for task_name, mod_path, attr in optional_loops:
        try:
            mod = __import__(mod_path, fromlist=[attr])
            fn = getattr(mod, attr)
            _spawn_optional_loop(tasks, task_name, fn)
        except Exception as e:  # noqa: BLE001
            logger.warning("后台循环 %s 加载失败: %s", task_name, e)

    return tasks


async def run_worker() -> None:
    """独立 Worker 进程主协程：启动后台任务并在收到 SIGINT/SIGTERM 时优雅退出。"""
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()

    def _handle_signal(sig_name: str) -> None:
        if not stop_event.is_set():
            logger.info("收到退出信号 %s，准备优雅停止 Worker...", sig_name)
            stop_event.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _handle_signal, sig.name)
        except NotImplementedError:
            # 兼容不支持 loop.add_signal_handler 的平台
            signal.signal(sig, lambda _s, _f, name=sig.name: _handle_signal(name))

    logger.info("AutoHealOps 独立 Worker 启动中...")
    tasks = await _build_background_tasks()
    logger.info("AutoHealOps 独立 Worker 已启动，共运行 %d 个后台任务", len(tasks))

    try:
        await stop_event.wait()
    finally:
        logger.info("正在取消 %d 个后台任务...", len(tasks))
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

        # 关闭共享 HTTP 连接池
        try:
            from app.core.http_client import close_http_clients

            await close_http_clients()
        except Exception as e:  # noqa: BLE001
            logger.warning("关闭共享 HTTP 连接池异常: %s", e)

        # 关闭数据库连接池
        try:
            await engine.dispose()
            logger.info("数据库连接池已关闭")
        except Exception as e:  # noqa: BLE001
            logger.warning("关闭数据库连接池异常: %s", e)

        logger.info("AutoHealOps 独立 Worker 已优雅退出")


if __name__ == "__main__":
    asyncio.run(run_worker())
