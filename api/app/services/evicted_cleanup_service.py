# -*- coding: utf-8 -*-
"""Evicted Pod 周期清扫（2026-12-09）

背景：原来的清理只在收到 `PodEvicted` 告警时触发，而检测侧又按 Pod 创建时间过滤
「24h 内的才告警」，生产长跑 Pod 被驱逐后既不告警也不清理，Evicted 终态对象会一直堆积。

本服务不依赖告警：每 10 分钟扫一遍所有开启自愈的集群，清理 `Failed + Evicted` 的终态对象。

口径：
- 受集群 `auto_heal_enabled` 开关控制（关闭自愈 = 只通知不处置）；
- Redis 锁防多副本/上一轮未结束时的重叠；
- 只有删除数 > 0 才写审计（`evicted-clean-*`），避免每轮产生审计噪音。
"""
import asyncio
import json
import uuid

from sqlalchemy import select

from app.clients.executor_client import executor_client
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import acquire_lock, redis_pool, release_lock
from app.models import Cluster
from app.services import audit_service

logger = get_logger("evicted_cleanup")

SWEEP_INTERVAL_SECONDS = 600
_LOCK_KEY = "lock:evicted_cleanup"
_LOCK_TTL_MS = 9 * 60 * 1000  # 9 分钟：覆盖单轮最长执行时间，小于清扫间隔


async def sweep_all() -> int:
    """清扫所有开启自愈的集群，返回本轮删除的 Evicted Pod 总数。"""
    value = await acquire_lock(redis_pool, _LOCK_KEY, _LOCK_TTL_MS)
    if value is None:
        return 0

    total = 0
    try:
        async with async_session() as session:
            rows = (await session.execute(
                select(Cluster.id, Cluster.name).where(Cluster.auto_heal_enabled.is_(True))
            )).all()

        for cid, name in rows:
            try:
                r = await executor_client.acall(executor_client.cleanup_evicted, int(cid))
            except Exception as e:  # noqa: BLE001
                logger.warning("Evicted 清扫调用失败 cluster=%s(%s): %s", cid, name, e)
                continue
            if not r.get("success"):
                logger.warning("Evicted 清扫失败 cluster=%s(%s): %s", cid, name, r.get("error"))
                continue

            deleted = int(r.get("deleted") or 0)
            if deleted <= 0:
                continue
            total += deleted
            logger.info("Evicted 清扫完成 cluster=%s(%s): 删除 %d 个", cid, name, deleted)
            try:
                await audit_service.create_audit_record(
                    f"evicted-clean-{uuid.uuid4().hex[:12]}",
                    trigger_snapshot=json.dumps(
                        {"mode": "cleanup_evicted_sweep", "cluster_id": int(cid), "cluster": name},
                        ensure_ascii=False,
                    ),
                    execution_detail=json.dumps(
                        {"deleted": deleted, "source": "periodic_sweep"}, ensure_ascii=False
                    ),
                )
            except Exception as e:  # noqa: BLE001
                logger.warning("Evicted 清扫审计写入失败 cluster=%s: %s", cid, e)

        return total
    finally:
        await release_lock(redis_pool, _LOCK_KEY, value)


async def evicted_cleanup_loop() -> None:
    """启动 60s 后首跑，之后每 10 分钟一轮；异常自愈，不阻塞其他后台任务。"""
    await asyncio.sleep(60)
    while True:
        try:
            n = await sweep_all()
            if n:
                logger.info("Evicted 周期清扫本轮共删除 %d 个", n)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            logger.warning("Evicted 周期清扫异常: %s", e)
        await asyncio.sleep(SWEEP_INTERVAL_SECONDS)
