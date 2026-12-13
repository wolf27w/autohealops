# -*- coding: utf-8 -*-
"""SSE / WebSocket 短时票据（ticket）服务。

背景（2026-12-13 安全整改）：EventSource / WebSocket 无法带 Authorization 头，
历史上把长期 JWT 直接拼在 URL 上（`?token=`），会落到 nginx/网关访问日志、浏览器历史、
Referer、监控埋点里，撤权（停用/登出/改密）后也无法即时失效。

方案：前端先用正常 Bearer 头调 `POST /api/v1/auth/ws-ticket` 换一次性 ticket，
再把 `?ticket=` 拼到 SSE/WS URL。ticket 存在 Redis：
  - 一次性：consume 后立即删除（Lua 原子 GET+DEL，防并发重放）
  - 短时：TTL 60s，够前端建连 + EventSource 自动重连前重新申请
  - 绑定 user_id：与 JWT 解耦，但连接建立时仍按 user 现有权限重新计算

注意：ticket 只解决「JWT 不进 URL」；SSE/WS 端点建连后照旧加载 User 并按现有
RBAC / 项目范围判定权限，所以停用或降权在下次建连/重连即时生效。
"""
import secrets

from sqlalchemy import select

from app.core.database import async_session
from app.core.logging import get_logger
from app.core.redis_client import redis_pool
from app.models import User

logger = get_logger("api-server.ws-ticket")

# ticket 有效期（秒）：够建连即可，重连时前端重新申请
WS_TICKET_TTL_SECONDS = 60
_KEY_PREFIX = "ws_ticket:"

# 原子「取出并删除」：避免先 GET 后 DEL 之间被并发重放
_LUA_CONSUME = """
local v = redis.call('get', KEYS[1])
if v then
  redis.call('del', KEYS[1])
end
return v
"""


async def issue(user_id: int) -> str:
    """签发一次性 ticket（TTL 60s，绑定 user_id）。Redis 不可用时抛异常，由调用方转 503。"""
    ticket = secrets.token_urlsafe(32)
    await redis_pool.set(f"{_KEY_PREFIX}{ticket}", str(int(user_id)), ex=WS_TICKET_TTL_SECONDS)
    return ticket


async def consume(ticket: str) -> int | None:
    """消费 ticket：校验通过即删除（一次性），返回绑定的 user_id；无效/过期返回 None。"""
    if not ticket:
        return None
    try:
        raw = await redis_pool.eval(_LUA_CONSUME, 1, f"{_KEY_PREFIX}{ticket}")
    except Exception as e:  # noqa: BLE001 Redis 抖动：视为无效 ticket（前端会重试换票）
        logger.warning("ws ticket 消费失败（Redis 不可用）: %s", e)
        return None
    if not raw:
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


async def resolve_user(ticket: str) -> User | None:
    """消费 ticket 并加载用户（停用用户返回 None）。SSE/WS 端点统一入口。"""
    user_id = await consume(ticket)
    if not user_id:
        return None
    async with async_session() as session:
        result = await session.execute(select(User).where(User.id == user_id))
        user = result.scalar_one_or_none()
    return user if user and user.is_active else None
