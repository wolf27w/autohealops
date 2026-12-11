# -*- coding: utf-8 -*-
"""批量处理服务：跨集群并行/滚动/分批执行（Redis 锁防重复）"""
import asyncio
import json

from sqlalchemy import select

from app.clients.executor_client import executor_client
from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import acquire_lock, redis_pool, release_lock
from app.models import Alert, Approval, BatchOperation, BatchOperationItem, RepairPlan
from app.services import action_gateway

logger = get_logger("api-server.batch")



async def validate_batch_create(cluster_ids: list[int], user) -> tuple[bool, str]:
    """创建批量操作前校验：走统一动作网关（角色 + 每个目标集群的 operate 权限）"""
    try:
        for cid in cluster_ids:
            await action_gateway.guard(user, "batch.create", cluster_id=int(cid))
    except action_gateway.ActionDenied as e:
        return False, str(e)
    return True, ""


async def validate_batch_execute(batch_operation_id: int, user) -> tuple[bool, str]:
    """执行批量操作前校验：集群权限 + 计划必须已审批（管理员除外）"""
    async with async_session() as session:
        batch = await session.get(BatchOperation, batch_operation_id)
        if not batch:
            return False, "批量操作不存在"
        rows = await session.execute(
            select(BatchOperationItem).where(BatchOperationItem.batch_operation_id == batch_operation_id)
        )
        items = list(rows.scalars())
        if getattr(user, "role", "") != "admin":
            for it in items:
                try:
                    await action_gateway.guard(user, "batch.execute", cluster_id=it.cluster_id)
                except action_gateway.ActionDenied as e:
                    return False, str(e)
            if batch.plan_id:
                ap = await session.execute(
                    select(Approval.id).where(
                        Approval.plan_id == batch.plan_id, Approval.status == "approved"
                    ).limit(1)
                )
                if ap.first() is None:
                    return False, "关联修复计划未审批，禁止批量执行"
    return True, ""


async def create_batch_operation(name: str, cluster_ids: list[int], plan_id: int | None,
                                 strategy: str = "parallel", failure_policy: str = "continue", batch_size: int = 5) -> int:
    """创建批量操作：直接指定集群列表"""
    async with async_session() as session:
        cluster_ids = list(dict.fromkeys(cluster_ids))
        batch = BatchOperation(
            name=name,
            plan_id=plan_id,
            strategy=strategy,
            failure_policy=failure_policy,
            batch_size=batch_size,
            total_clusters=len(cluster_ids),
            status="pending",
        )
        session.add(batch)
        await session.commit()
        await session.refresh(batch)

        for cid in cluster_ids:
            session.add(BatchOperationItem(batch_operation_id=batch.id, cluster_id=cid, status="pending"))
        await session.commit()
        return batch.id


CANARY_BLOCK_REASON = "首台/首个服务验证失败，已自动阻断后续批量放量"


async def execute_batch(batch_operation_id: int, canary_first: bool = False) -> None:
    """执行批量操作（Redis 锁 + 三种策略 + 可选首台验证阻断）"""
    value = await acquire_lock(redis_pool, f"lock:batch:{batch_operation_id}", 300000)
    if value is None:
        logger.info("批量操作 %d 已在其他副本执行", batch_operation_id)
        return
    try:
        async with async_session() as session:
            result = await session.execute(select(BatchOperation).where(BatchOperation.id == batch_operation_id))
            batch = result.scalar_one_or_none()
            if not batch:
                return
            batch.status = "running"
            await session.commit()

            result = await session.execute(select(BatchOperationItem).where(BatchOperationItem.batch_operation_id == batch_operation_id))
            items = list(result.scalars())

            # 获取计划 JSON（若有关联 plan）
            plan_json = ""
            if batch.plan_id:
                p = await session.execute(select(RepairPlan).where(RepairPlan.id == batch.plan_id))
                plan = p.scalar_one_or_none()
                plan_json = plan.plan_json if plan else ""

        strategy = batch.strategy
        items = await _run_strategy(batch, items, strategy, plan_json, canary_first=canary_first)

        # 汇总结果
        success = sum(1 for i in items if i.status == "success")
        failed = sum(1 for i in items if i.status == "failed")
        async with async_session() as session:
            batch = await session.get(BatchOperation, batch_operation_id)
            batch.success_count = success
            batch.failed_count = failed
            batch.status = "completed" if failed == 0 else "failed"
            await session.commit()
    finally:
        await release_lock(redis_pool, f"lock:batch:{batch_operation_id}", value)


async def _run_strategy(
    batch,
    items,
    strategy: str,
    plan_json: str,
    canary_first: bool = False,
) -> list[BatchOperationItem]:
    """按策略执行；canary_first=True 且目标数 > 1 时先验证首台，失败则阻断后续目标"""
    exec_items = items
    if canary_first and len(items) > 1:
        from datetime import datetime as dt

        first_item = items[0]
        rest_items = items[1:]
        await _exec_item(batch, first_item, plan_json)

        async with async_session() as session:
            db_first = await session.get(BatchOperationItem, first_item.id)
            if db_first is not None:
                first_item.status = db_first.status
                first_item.error_message = db_first.error_message

        if first_item.status != "success":
            logger.warning(
                "批量操作 %d 首台验证失败（cluster_id=%s），已阻断后续 %d 个目标",
                batch.id,
                first_item.cluster_id,
                len(rest_items),
            )
            now = dt.now().strftime("%Y-%m-%d %H:%M:%S")
            async with async_session() as session:
                for rest in rest_items:
                    db_item = await session.get(BatchOperationItem, rest.id)
                    if db_item is not None:
                        db_item.status = "skipped"
                        db_item.error_message = CANARY_BLOCK_REASON
                        db_item.completed_at = now
                    rest.status = "skipped"
                    rest.error_message = CANARY_BLOCK_REASON
                    rest.completed_at = now
                await session.commit()
            return items

        exec_items = rest_items

    if strategy == "parallel":
        await asyncio.gather(*[_exec_item(batch, item, plan_json) for item in exec_items])
    elif strategy == "rolling":
        for item in exec_items:
            await _exec_item(batch, item, plan_json)
    else:  # batch
        for i in range(0, len(exec_items), batch.batch_size):
            chunk = exec_items[i:i + batch.batch_size]
            await asyncio.gather(*[_exec_item(batch, item, plan_json) for item in chunk])
    return items


async def _exec_item(batch, item: BatchOperationItem, plan_json: str) -> None:
    """执行单个集群"""
    from datetime import datetime as dt

    if item.status == "skipped":
        return
    async with async_session() as session:
        item.started_at = dt.now().strftime("%Y-%m-%d %H:%M:%S")
        item.status = "running"
        await session.commit()

    # 简化执行：若有 plan 则执行计划，否则跳过（MVP）
    success = True
    error = ""
    if plan_json:
        # 执行计划（子线程消费生成器，不阻塞事件循环）
        progresses = await asyncio.to_thread(lambda: list(executor_client.execute_plan(item.cluster_id, batch.plan_id or 0, plan_json)))
        for progress in progresses:
            if not progress.get("success"):
                success = False
                error = progress.get("message", "")
                break

    async with async_session() as session:
        item = await session.get(BatchOperationItem, item.id)
        item.status = "success" if success else "failed"
        item.error_message = error
        item.completed_at = dt.now().strftime("%Y-%m-%d %H:%M:%S")
        await session.commit()


async def get_batch_detail(batch_operation_id: int) -> dict:
    """批量操作详情（含各集群状态）"""
    async with async_session() as session:
        batch = await session.get(BatchOperation, batch_operation_id)
        result = await session.execute(select(BatchOperationItem).where(BatchOperationItem.batch_operation_id == batch_operation_id))
        items = list(result.scalars())
    return {
        "batch": {
            "id": batch.id, "name": batch.name, "strategy": batch.strategy,
            "status": batch.status, "success_count": batch.success_count,
            "failed_count": batch.failed_count, "total_clusters": batch.total_clusters,
        },
        "items": [
            {"cluster_id": i.cluster_id, "status": i.status, "error": i.error_message} for i in items
        ],
    }
