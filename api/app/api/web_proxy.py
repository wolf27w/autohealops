# -*- coding: utf-8 -*-
"""平台侧内网 Web 代理 API（经 9095 隧道访问 Agent 侧配置的内网 Web 服务）"""
import asyncio
import base64
import json
import logging
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from jose import JWTError
from sqlalchemy import select

from app.core.database import async_session
from app.core.redis_client import redis_pool
from app.core.security import decode_jwt
from app.middleware.permission import require_any_user
from app.models import User
from app.services import user_permission_service

router = APIRouter(prefix="/api/v1/web-proxy", tags=["内网 Web 代理"])
logger = logging.getLogger(__name__)

# 透传给内网 Web 服务时剔除的请求头（hop-by-hop 及平台鉴权头）
_BLOCKED_REQ_HEADERS = {
    "host",
    "authorization",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
}

# 返回给浏览器时剔除的响应头（hop-by-hop 及由 Response 自动计算的头）
_BLOCKED_RESP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "content-type",
}


_PROXY_TOKEN_COOKIE = "aho_proxy_token"


async def _auth_user_from_request(request: Request, token: str | None = None) -> User:
    """按 Authorization Bearer Header -> Cookie(aho_proxy_token) -> query ?token=... 顺序鉴权。"""
    jwt_token = ""
    auth_header = (request.headers.get("authorization") or "").strip()
    cookie_token = (request.cookies.get(_PROXY_TOKEN_COOKIE) or "").strip()
    if auth_header.lower().startswith("bearer "):
        jwt_token = auth_header[7:].strip()
    elif cookie_token:
        jwt_token = cookie_token
    elif token:
        jwt_token = token.strip()

    if not jwt_token:
        raise HTTPException(status_code=401, detail="未认证")

    try:
        if await redis_pool.get(f"token_blacklist:{jwt_token}"):
            raise HTTPException(status_code=401, detail="token 已失效")
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        logger.warning("token 黑名单校验失败（Redis 不可用，降级放行）: %s", e)

    try:
        payload = decode_jwt(jwt_token)
    except JWTError:
        raise HTTPException(status_code=401, detail="无效的 token")

    try:
        user_id = int(payload.get("sub", 0))
    except (TypeError, ValueError):
        raise HTTPException(status_code=401, detail="无效的 token")

    async with async_session() as session:
        result = await session.execute(select(User).where(User.id == user_id))
        user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=401, detail="用户不存在")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="用户已停用")
    return user


@router.get("/{cluster_id}/targets")
async def list_web_proxy_targets(cluster_id: int, user: User = Depends(require_any_user)):
    """拉取指定集群 Agent 配置的全部内网 Web 服务列表。"""
    if not await user_permission_service.check_cluster_permission(
        user, cluster_id, allow_any_namespace=True
    ):
        return {"code": 403, "message": "无权限访问该集群", "data": None}

    from app import hub

    try:
        raw = await asyncio.to_thread(
            hub.call, int(cluster_id), "WebProxyList", b"{}", 15.0
        )
        data = json.loads(raw) if raw else []
        return {"code": 200, "message": "success", "data": data}
    except Exception as e:  # noqa: BLE001
        logger.warning("拉取集群 %s 内网 Web 列表失败: %s", cluster_id, e)
        return {"code": 502, "message": f"获取内网 Web 列表失败：{e}", "data": None}


@router.api_route(
    "/{cluster_id}/open/{proxy_key}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"],
)
@router.api_route(
    "/{cluster_id}/open/{proxy_key}/{sub_path:path}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"],
)
async def open_web_proxy(
    cluster_id: int,
    proxy_key: str,
    request: Request,
    sub_path: str = "",
    token: str | None = Query(default=None),
):
    """经 9095 隧道反向代理访问 Agent 侧内网 Web 服务。"""
    user = await _auth_user_from_request(request, token)
    if not await user_permission_service.check_cluster_permission(
        user, cluster_id, allow_any_namespace=True
    ):
        raise HTTPException(status_code=403, detail="无权限访问该集群")

    path = "/" + sub_path.lstrip("/") if sub_path else "/"
    query_items = [(k, v) for k, v in request.query_params.multi_items() if k != "token"]
    query = urlencode(query_items, doseq=True)

    # 通过 query ?token=... 传入且为 GET 请求时，种下 HttpOnly Cookie 并 302 重定向到去掉 token 的干净 URL
    if token and token.strip() and request.method.upper() == "GET":
        clean_url = f"{request.url.path}?{query}" if query else request.url.path
        redirect_resp = RedirectResponse(url=clean_url, status_code=302)
        redirect_resp.set_cookie(
            key=_PROXY_TOKEN_COOKIE,
            value=token.strip(),
            max_age=3600,
            path="/api/v1/web-proxy/",
            httponly=True,
            samesite="lax",
        )
        return redirect_resp

    safe_headers = {
        k: v
        for k, v in request.headers.items()
        if k.lower() not in _BLOCKED_REQ_HEADERS
    }
    body = await request.body()
    body_b64 = base64.b64encode(body).decode("ascii") if body else ""

    payload = json.dumps(
        {
            "key": proxy_key,
            "method": request.method.upper(),
            "path": path,
            "query": query,
            "headers": safe_headers,
            "body_b64": body_b64,
        },
        ensure_ascii=False,
    ).encode("utf-8")

    from app import hub

    try:
        raw = await asyncio.to_thread(
            hub.call, int(cluster_id), "WebProxyRequest", payload, 30.0
        )
    except Exception as e:  # noqa: BLE001
        logger.warning(
            "集群 %s 内网 Web 代理请求失败 (key=%s, path=%s): %s",
            cluster_id,
            proxy_key,
            path,
            e,
        )
        raise HTTPException(status_code=502, detail=f"内网 Web 代理请求失败：{e}")

    try:
        resp_data = json.loads(raw) if raw else {}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"内网 Web 代理响应解析失败：{e}")

    status = int(resp_data.get("status") or 200)
    content_type = resp_data.get("content_type") or None
    resp_body_b64 = resp_data.get("body_b64") or ""
    try:
        content = base64.b64decode(resp_body_b64) if resp_body_b64 else b""
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"内网 Web 代理响应体解码失败：{e}")

    raw_headers = resp_data.get("headers") or {}
    resp_headers: dict[str, str] = {}
    if isinstance(raw_headers, dict):
        for k, v in raw_headers.items():
            if not k or k.lower() in _BLOCKED_RESP_HEADERS:
                continue
            if isinstance(v, list):
                resp_headers[k] = ", ".join(str(x) for x in v)
            elif v is not None:
                resp_headers[k] = str(v)

    return Response(
        content=content,
        status_code=status,
        headers=resp_headers,
        media_type=content_type,
    )
