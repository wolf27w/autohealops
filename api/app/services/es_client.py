# -*- coding: utf-8 -*-
"""Elasticsearch 客户端（api-server 侧）：日志告警规则匹配 + 日志查询 + 连通性测试

支持自定义日志源（多实例并存，见 log_sources 表），不强绑环境：
- 指定 log_source_id → 用该源（密码 AES-256-GCM 解密）
- 未指定（None/0）→ 「默认源」：优先 log_sources 中 is_default=1 且 enabled=1 的源；
  无则兜底回全局 system_settings（es_url / es_index_pattern / es_username / es_password），
  存量规则与全局查询零迁移继续可用。

配置按源缓存（60s TTL）；全局兜底沿用「空配置不缓存」语义，便于配置即时生效。
"""
import asyncio
import json
import time
from typing import Any

import httpx

from sqlalchemy import select

from app.core.database import async_session
from app.core.http_client import get_http_client
from app.core.logging import get_logger
from app.core.security import decrypt_aes256_gcm
from app.models import LogSource
from app.services.system_setting_service import get_setting

logger = get_logger("api-server.es_client")

# 配置缓存 TTL（秒）
CONFIG_TTL = 60


class AgentHTTPResponse:
    """agent 隧道返回的轻量 HTTP 响应，接口与 httpx.Response 用到的那部分保持一致。"""

    def __init__(self, status_code: int, body: Any, url: str):
        self.status_code = status_code
        self._body = body
        self.url = url

    def json(self):
        return self._body

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            req = httpx.Request("GET", self.url)
            resp = httpx.Response(self.status_code, json=self._body, request=req)
            raise httpx.HTTPStatusError(f"ES HTTP {self.status_code}", request=req, response=resp)


class ESClient:
    """ES 查询封装（日志告警规则扫描 + 日志查看 + 连通性测试）"""

    def __init__(self):
        # 按源缓存配置：key = "src:<id>" / "default" -> {"ts", "cfg"}
        self._cache: dict[str, dict] = {}
        # 全局 system_settings 兜底配置缓存（沿用「空配置不缓存」语义）
        self._global_cache = {"ts": 0.0, "cfg": None}

    # ---------- 配置解析 ----------

    async def _global_cfg(self) -> dict:
        """全局 ES 配置（system_settings 兜底；60s 缓存，空配置不缓存）"""
        now = time.monotonic()
        if self._global_cache["cfg"] is not None and now - self._global_cache["ts"] < CONFIG_TTL:
            return self._global_cache["cfg"]
        base_url = (await get_setting("es_url", "")).strip().rstrip("/")
        index = (await get_setting("es_index_pattern", "k8s-*")).strip() or "k8s-*"
        username = (await get_setting("es_username", "")).strip()
        password = (await get_setting("es_password", "")).strip()
        cfg = {"base_url": base_url, "index": index, "username": username, "password": password,
               "source": "direct", "cluster_id": None,
               "time_field": "@timestamp", "namespace_field": "kubernetes.namespace_name",
               "pod_field": "kubernetes.pod_name", "message_field": "", "search_field": ""}
        if base_url:
            self._global_cache.update({"ts": now, "cfg": cfg})
        return cfg

    @staticmethod
    def _cfg_from_source(src: LogSource) -> dict:
        """LogSource ORM 对象 → 查询配置（解密密码）"""
        password = ""
        if src.password_encrypted:
            try:
                password = decrypt_aes256_gcm(src.password_encrypted)
            except Exception:  # noqa: BLE001 存量明文/损坏数据兼容，按空密码处理
                password = ""
        return {
            "base_url": (src.es_url or "").strip().rstrip("/"),
            "index": (src.index_pattern or "").strip() or "k8s-*",
            "username": (src.username or "").strip(),
            "password": password,
            # 接入方式：direct=平台直连；agent=经被管集群 agent 代查
            "source": (getattr(src, "source", "direct") or "direct").strip() or "direct",
            "cluster_id": getattr(src, "cluster_id", None),
            # 字段映射（空值走默认：时间 @timestamp；pod/namespace 留空=该 ES 无此维度）
            "time_field": (getattr(src, "time_field", "") or "@timestamp").strip() or "@timestamp",
            "namespace_field": (getattr(src, "namespace_field", "") or "").strip(),
            "pod_field": (getattr(src, "pod_field", "") or "").strip(),
            "message_field": (getattr(src, "message_field", "") or "").strip(),
            "search_field": (getattr(src, "search_field", "") or "").strip(),
        }

    async def _load_source(self, log_source_id: int) -> LogSource | None:
        """按 id 读取日志源；迁移未应用（表缺失）等异常时返回 None，避免影响存量全局查询"""
        try:
            async with async_session() as session:
                return await session.get(LogSource, log_source_id)
        except Exception as e:  # noqa: BLE001
            logger.debug("读取日志源 %d 失败（可能迁移未应用）: %s", log_source_id, e)
            return None

    async def _default_source(self) -> LogSource | None:
        """读取默认源（is_default 且 enabled，取最早创建）；异常时返回 None 走全局兜底"""
        try:
            async with async_session() as session:
                return (await session.execute(
                    select(LogSource)
                    .where(LogSource.is_default.is_(True), LogSource.enabled.is_(True))
                    .order_by(LogSource.id.asc())
                    .limit(1)
                )).scalar_one_or_none()
        except Exception as e:  # noqa: BLE001
            logger.debug("读取默认日志源失败（可能迁移未应用）: %s", e)
            return None

    async def _cfg(self, log_source_id: int | None) -> dict:
        """解析查询配置。

        log_source_id 指定（>0）→ 该源（不存在返回空配置，查询直接跳过）；
        None/0 → 默认源（is_default 且 enabled 优先，否则全局 system_settings 兜底）。
        """
        if log_source_id:
            key = f"src:{log_source_id}"
            now = time.monotonic()
            cached = self._cache.get(key)
            if cached and now - cached["ts"] < CONFIG_TTL:
                return cached["cfg"]
            src = await self._load_source(log_source_id)
            cfg = self._cfg_from_source(src) if src else {"base_url": "", "index": "k8s-*", "username": "", "password": ""}
            self._cache[key] = {"ts": now, "cfg": cfg}
            return cfg

        key = "default"
        now = time.monotonic()
        cached = self._cache.get(key)
        if cached and now - cached["ts"] < CONFIG_TTL:
            return cached["cfg"]
        src = await self._default_source()
        cfg = self._cfg_from_source(src) if src else await self._global_cfg()
        self._cache[key] = {"ts": now, "cfg": cfg}
        return cfg

    @staticmethod
    def _auth(cfg: dict):
        if cfg["username"] and cfg["password"]:
            return (cfg["username"], cfg["password"])
        return None

    def _headers(self, trace_id: str = "") -> dict:
        return {"X-Trace-Id": trace_id} if trace_id else {}

    async def _request(self, cfg: dict, method: str, url: str, *,
                       json_body: Any = None, params: dict | None = None,
                       timeout: float = 10.0):
        """统一 HTTP 入口：direct 走平台直连，agent 走隧道由集群内 agent 代查。"""
        if (cfg.get("source") or "direct") == "agent":
            if params:
                url = str(httpx.URL(url, params=params))
            cluster_id = cfg.get("cluster_id")
            if not cluster_id:
                raise RuntimeError("日志源未绑定 agent 集群")
            # 能力协商：老 agent 没有 ESRequest 方法时给明确升级提示
            from app.clients.executor_client import check_agent_feature
            err = check_agent_feature(int(cluster_id), "es_agent")
            if err:
                raise RuntimeError(err)
            payload: dict[str, Any] = {
                "url": url,
                "method": method.upper(),
                "username": cfg.get("username") or "",
                "password": cfg.get("password") or "",
                "timeout_sec": int(timeout),
            }
            if json_body is not None:
                payload["body"] = json_body
            from app import hub
            raw = await asyncio.to_thread(
                hub.call, int(cluster_id), "ESRequest",
                json.dumps(payload, ensure_ascii=False).encode(), float(timeout) + 5.0,
            )
            data = json.loads(raw)
            if data.get("error"):
                raise RuntimeError(str(data["error"]))
            body = data.get("body")
            if body is None and data.get("body_text") is not None:
                body = data["body_text"]
            return AgentHTTPResponse(int(data.get("status") or 0), body, url)

        client = get_http_client(trust_env=False)
        return await client.request(method.upper(), url, json=json_body, params=params,
                                    auth=self._auth(cfg), timeout=timeout)

    # ---------- 查询 ----------

    async def count_log_matches(
        self,
        index_pattern: str,
        keywords: list[str],
        time_window_minutes: int,
        namespace_filter: str = "",
        log_source_id: int | None = None,
    ) -> dict:
        """统计日志告警规则命中：返回 {count, pods, namespaces, index}

        索引口径（去重，避免「规则索引」与「日志源索引」两处打架）：
        - 规则选了日志源 → **以该源的索引为准**（忽略规则里的索引）
        - 未选日志源   → 以规则索引为准；规则未填则回落默认源索引 / k8s-*
        """
        cfg = await self._cfg(log_source_id)
        if not cfg["base_url"]:
            # error 非空 = 「本次没查成」，调用方（日志告警恢复）必须跳过，不能当 0 命中关告警
            return {"count": 0, "pods": [], "namespaces": [], "index": "", "error": "未配置日志源"}
        if log_source_id:
            eff_index = (cfg.get("index") or "").strip() or (index_pattern or "").strip() or "k8s-*"
        else:
            eff_index = (index_pattern or "").strip() or (cfg.get("index") or "").strip() or "k8s-*"
        query_string = " OR ".join(f'"{k}"' for k in keywords)
        time_field = cfg.get("time_field") or "@timestamp"
        search_field = cfg.get("search_field") or ""
        pod_field = cfg.get("pod_field") or ""
        ns_field = cfg.get("namespace_field") or ""
        # 关键词匹配：配了 search_field → 该字段 wildcard 包含匹配（适配 keyword 类型）；
        # 未配 → 全字段 query_string（k8s 日志默认行为）
        if search_field:
            kw_clause: dict = {"bool": {
                "should": [{"wildcard": {search_field: {"value": f"*{k}*", "case_insensitive": True}}} for k in keywords],
                "minimum_should_match": 1,
            }}
        else:
            kw_clause = {"query_string": {"query": query_string}}
        body: dict = {
            "query": {
                "bool": {
                    "must": [
                        kw_clause,
                        {"range": {time_field: {"gte": f"now-{time_window_minutes}m"}}},
                    ]
                }
            },
            "size": 0,
        }
        # 只有该 ES 有对应维度字段时才聚合（非 k8s 结构的 ES 不聚合，避免查空）
        aggs = {}
        if pod_field:
            aggs["by_pod"] = {"terms": {"field": pod_field, "size": 20}}
        if ns_field:
            aggs["by_ns"] = {"terms": {"field": ns_field, "size": 20}}
        if aggs:
            body["aggs"] = aggs
        if namespace_filter and ns_field:
            body["query"]["bool"]["must"].append({"term": {ns_field: namespace_filter}})

        url = f"{cfg['base_url']}/{eff_index}/_search"
        try:
            resp = await self._request(cfg, "POST", url, json_body=body, timeout=10)
            resp.raise_for_status()
            data = resp.json()
        except Exception as e:  # noqa: BLE001
            logger.warning("ES 日志告警查询失败: %s", e)
            # 2026-11-26：ES 故障/超时不能伪装成「0 命中」，否则自动恢复会把活告警误关
            return {"count": 0, "pods": [], "namespaces": [], "index": eff_index, "error": str(e)[:200]}
        count = data.get("hits", {}).get("total", {}).get("value", 0)
        aggs = data.get("aggregations", {})
        pods = [b["key"] for b in aggs.get("by_pod", {}).get("buckets", [])]
        namespaces = [b["key"] for b in aggs.get("by_ns", {}).get("buckets", [])]
        return {"count": count, "pods": pods, "namespaces": namespaces, "index": eff_index, "error": ""}

    async def search_logs_result(self, namespace: str, pod: str, tail: int = 50,
                                 log_source_id: int | None = None,
                                 index: str = "") -> dict:
        """按 namespace + pod 查最近日志，返回 {logs, error, source}

        index 非空时覆盖日志源配置的 index_pattern（老板 2026-12-12：指定索引查）。
        """
        cfg = await self._cfg(log_source_id)
        if not cfg["base_url"]:
            return {"logs": "", "error": "未配置日志源（请到「策略配置 → 日志源」配置 ES 地址与索引）", "source": ""}
        use_index = (index or "").strip() or cfg["index"]
        src_label = f"{cfg['base_url']}/{use_index}"
        time_field = cfg.get("time_field") or "@timestamp"
        ns_field = cfg.get("namespace_field") or ""
        pod_field = cfg.get("pod_field") or ""
        filters = []
        if namespace and ns_field:
            filters.append({"term": {ns_field: namespace}})
        if pod and pod_field:
            filters.append({"term": {pod_field: pod}})
        body: dict = {
            "query": {"bool": {"filter": filters}} if filters else {"match_all": {}},
            "sort": [{time_field: "desc"}],
            "size": tail,
        }
        try:
            resp = await self._request(cfg, "POST", f"{cfg['base_url']}/{use_index}/_search",
                                       json_body=body, timeout=8)
            resp.raise_for_status()
            hits = resp.json().get("hits", {}).get("hits", [])
        except httpx.HTTPStatusError as e:
            return {"logs": "", "error": f"日志源返回 HTTP {e.response.status_code}（{src_label}）", "source": src_label}
        except Exception as e:  # noqa: BLE001
            return {"logs": "", "error": f"日志源不可达：{src_label}（{type(e).__name__}）", "source": src_label}
        msg_field = cfg.get("message_field") or ""
        lines = []
        for h in reversed(hits):
            src = h.get("_source", {})
            if msg_field:
                body_text = src.get(msg_field, "")
            else:
                body_text = src.get("message", src.get("log", ""))
            lines.append(f"{src.get(time_field, '')} {body_text}")
        return {"logs": "\n".join(lines), "error": "", "source": src_label}

    async def search_logs(self, namespace: str, pod: str, tail: int = 50, log_source_id: int | None = None) -> str:
        """按 namespace + pod 查最近日志（兼容旧调用，失败返回空串；需要错误原因请用 search_logs_result）"""
        return (await self.search_logs_result(namespace, pod, tail, log_source_id)).get("logs", "")

    # ---------- 连通性测试 ----------

    async def search_docs(self, src, body: dict) -> list[dict] | None:
        """用指定 LogSource 跑一次原始 _search，返回 _source 列表（None=不可达/失败）。

        供 R20 僵尸服务检测等需要自定义查询/聚合的场景复用（字段映射与鉴权沿用该日志源）。
        """
        cfg = self._cfg_from_source(src)
        if not cfg["base_url"]:
            return None
        url = f"{cfg['base_url']}/{cfg['index']}/_search"
        try:
            resp = await self._request(cfg, "POST", url, json_body=body, timeout=20)
            resp.raise_for_status()
            data = resp.json()
            return [h.get("_source") or {} for h in (data.get("hits", {}).get("hits") or [])]
        except Exception as e:  # noqa: BLE001
            logger.warning("ES search_docs 失败: %s", e)
            return None

    async def test_connection(self, base_url: str, index_pattern: str = "", username: str = "", password: str = "",
                              source: str = "direct", cluster_id: int | None = None) -> dict:
        """测试 ES 连通性，返回 {success, message, status_code}。

        先探活（GET {base_url}/），再校验索引匹配（存在性；404 视为连接成功但索引无匹配）。
        source=agent 时由指定集群的 agent 在集群内发起请求。
        """
        base_url = (base_url or "").strip().rstrip("/")
        if not base_url:
            return {"success": False, "message": "ES 地址为空", "status_code": 0}
        cfg = {"base_url": base_url, "index": (index_pattern or "").strip() or "k8s-*",
               "username": username, "password": password,
               "source": (source or "direct").strip() or "direct", "cluster_id": cluster_id}
        # 1. 集群连通 + 认证
        try:
            resp = await self._request(cfg, "GET", f"{base_url}/", timeout=8)
        except Exception as e:  # noqa: BLE001
            return {"success": False, "message": f"连接失败: {e}", "status_code": 0}
        if resp.status_code in (401, 403):
            return {"success": False, "message": f"认证失败（HTTP {resp.status_code}）", "status_code": resp.status_code}
        if resp.status_code >= 400:
            return {"success": False, "message": f"连接异常（HTTP {resp.status_code}）", "status_code": resp.status_code}
        # 2. 索引匹配校验（可选）
        index = (index_pattern or "").strip() or "k8s-*"
        try:
            r2 = await self._request(cfg, "GET", f"{base_url}/{index}/_search", params={"size": 0}, timeout=8)
            if r2.status_code == 404:
                return {"success": True, "message": "连接成功，但索引模式暂无匹配索引", "status_code": 404}
            if r2.status_code >= 400:
                return {"success": True, "message": f"连接成功（索引查询 HTTP {r2.status_code}）", "status_code": r2.status_code}
            return {"success": True, "message": "连接成功，索引可查询", "status_code": 200}
        except Exception as e:  # noqa: BLE001
            return {"success": True, "message": f"连接成功（索引查询异常: {e}）", "status_code": resp.status_code}


es_client = ESClient()
