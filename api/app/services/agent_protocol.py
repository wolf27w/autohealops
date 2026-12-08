# -*- coding: utf-8 -*-
"""Agent 互调协议 + 护栏（P1 / P2，2026-12-08）。

P1 消息协议：
- AgentCall：调用方 → 被调方，带 intent / payload / 深度 / 序号 / 超时 / 重试
- validate_call() 做结构校验（纯函数，便于离线单测）

P2 护栏（单故障 = 单 Run）：
- 最大深度 depth ≤ AGENT_RUN_MAX_DEPTH（默认 2）
- 调用次数 ≤ AGENT_RUN_MAX_CALLS（默认 10）
- 耗时 ≤ AGENT_RUN_MAX_SECONDS（默认 300s）
- Token ≤ AGENT_RUN_MAX_TOKENS（默认 80000）
- 超限抛 AgentBudgetExceeded，调用方记录 blocked 步骤并降级（不再继续互调）

计数存 Redis（多实例一致）；Redis 不可用时退回进程内计数（单实例仍可用）。
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field

from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger("api-server.agent_protocol")

_KEY_PREFIX = "run:budget"
_KEY_TTL = 86400


class AgentBudgetExceeded(Exception):
    """预算超限：调用方应停止互调并按已有证据降级收敛。"""

    code = "budget_exceeded"

    def __init__(self, reason: str, limit: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.limit = limit


@dataclass
class AgentCall:
    """Agent 互调请求（P1）。"""

    run_id: int
    from_agent: str
    to_agent: str
    intent: str
    payload: dict = field(default_factory=dict)
    depth: int = 0
    call_no: int = 1
    timeout_s: int | None = None
    retries: int | None = None


def validate_call(call: AgentCall) -> str | None:
    """校验调用结构；合法返回 None。纯函数。"""
    if not call.run_id:
        return "run_id 必填"
    if not (call.from_agent or "").strip():
        return "from_agent 必填"
    if not (call.to_agent or "").strip():
        return "to_agent 必填"
    if not (call.intent or "").strip():
        return "intent 必填"
    if not isinstance(call.payload, dict):
        return "payload 必须是对象"
    if call.depth < 0 or call.depth > max_depth():
        return f"depth 超出限制（0~{max_depth()}）"
    if call.call_no < 1:
        return "call_no 必须 ≥ 1"
    return None


def max_depth() -> int:
    return int(getattr(settings, "AGENT_RUN_MAX_DEPTH", 2) or 2)


def max_calls() -> int:
    return int(getattr(settings, "AGENT_RUN_MAX_CALLS", 10) or 10)


def max_seconds() -> int:
    return int(getattr(settings, "AGENT_RUN_MAX_SECONDS", 300) or 300)


def max_tokens() -> int:
    return int(getattr(settings, "AGENT_RUN_MAX_TOKENS", 80000) or 80000)


# ===== 存储（Redis 优先，进程内兜底） =====

_memory: dict[str, tuple[float, float | None]] = {}  # key -> (value, expire_at)


def _mem_get(key: str) -> float:
    val, exp = _memory.get(key, (0.0, None))
    if exp is not None and exp < time.time():
        _memory.pop(key, None)
        return 0.0
    return float(val)


def _mem_set(key: str, value: float, ttl: int = _KEY_TTL) -> None:
    _memory[key] = (float(value), time.time() + ttl)


async def _redis_incr(key: str, amount: int) -> int | None:
    try:
        from app.core.redis_client import redis_pool

        val = await redis_pool.incrby(key, amount)
        if int(val) == amount:
            await redis_pool.expire(key, _KEY_TTL)
        return int(val)
    except Exception as e:  # noqa: BLE001
        logger.warning("Agent 预算计数 Redis 不可用，退回进程内: %s", e)
        return None


async def _get_counter(key: str) -> float:
    try:
        from app.core.redis_client import redis_pool

        raw = await redis_pool.get(key)
        return float(raw or 0)
    except Exception:  # noqa: BLE001
        return _mem_get(key)


async def _set_once(key: str, value: float) -> float:
    try:
        from app.core.redis_client import redis_pool

        ok = await redis_pool.set(key, str(value), ex=_KEY_TTL, nx=True)
        if ok:
            return value
        raw = await redis_pool.get(key)
        return float(raw or value)
    except Exception:  # noqa: BLE001
        existing = _mem_get(key)
        if existing:
            return existing
        _mem_set(key, value)
        return value


async def _incr(key: str, amount: int) -> int:
    val = await _redis_incr(key, amount)
    if val is not None:
        return val
    new = int(_mem_get(key)) + amount
    _mem_set(key, new)
    return new


def _call_key(run_id: int) -> str:
    return f"{_KEY_PREFIX}:{run_id}:calls"


def _token_key(run_id: int) -> str:
    return f"{_KEY_PREFIX}:{run_id}:tokens"


def _start_key(run_id: int) -> str:
    return f"{_KEY_PREFIX}:{run_id}:start"


async def snapshot(run_id: int) -> dict:
    """当前预算使用情况。"""
    start = await _get_counter(_start_key(run_id))
    return {
        "run_id": run_id,
        "calls": int(await _get_counter(_call_key(run_id))),
        "calls_limit": max_calls(),
        "tokens": int(await _get_counter(_token_key(run_id))),
        "tokens_limit": max_tokens(),
        "elapsed_s": int(time.time() - start) if start else 0,
        "seconds_limit": max_seconds(),
        "max_depth": max_depth(),
    }


async def consume_call(run_id: int, depth: int = 0, amount: int = 1, now: float | None = None) -> dict:
    """消耗一次调用配额；超限抛 AgentBudgetExceeded。"""
    now = now if now is not None else time.time()
    if depth < 0 or depth > max_depth():
        raise AgentBudgetExceeded(f"互调深度 {depth} 超过上限 {max_depth()}", "depth")

    start = await _set_once(_start_key(run_id), now)
    elapsed = now - start
    if elapsed > max_seconds():
        raise AgentBudgetExceeded(
            f"单故障处理已耗时 {int(elapsed)}s，超过上限 {max_seconds()}s", "seconds")

    used = await _incr(_call_key(run_id), amount)
    if used > max_calls():
        raise AgentBudgetExceeded(f"调用次数 {used} 超过上限 {max_calls()}", "calls")
    return await snapshot(run_id)


async def consume_tokens(run_id: int, tokens: int) -> dict:
    """记录 Token 消耗；超限抛 AgentBudgetExceeded。tokens<=0 时只返回快照。"""
    if tokens and tokens > 0:
        used = await _incr(_token_key(run_id), int(tokens))
        if used > max_tokens():
            raise AgentBudgetExceeded(f"Token 消耗 {used} 超过预算 {max_tokens()}", "tokens")
    return await snapshot(run_id)


def reset_memory_store() -> None:
    """测试用：清空进程内计数。"""
    _memory.clear()
