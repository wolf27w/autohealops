# -*- coding: utf-8 -*-
"""日志模块：JSON 结构化输出，贯穿 trace_id + 敏感信息脱敏"""
import json
import logging
import re
import sys
import time
from typing import Optional

from app.core.config import settings

# ==================== 敏感信息脱敏（2026-12-11）====================
# 背景：第三方 SDK（飞书/钉钉）、uvicorn access log、异常栈会把
# access_key / ticket / token / 密码 / 连接串凭据原样打进日志。
# 做法：在 LogRecord 工厂层做统一脱敏，覆盖所有 logger（含第三方），
# 与具体 handler / formatter 无关。
_SENSITIVE_KEYS = (
    "access_key|app_secret|app_key|appsecret|ticket|token|password|passwd|pwd|"
    "secret|api_key|apikey|api[-_]secret|authorization|signature|session|cookie"
)
_RE_KV = re.compile(rf"(?i)\b({_SENSITIVE_KEYS})(\s*[=:]\s*)([^&\s\"'<>]{{1,256}})")
_RE_JSON = re.compile(rf'(?i)"({_SENSITIVE_KEYS})"(\s*:\s*)"[^"]*"')
_RE_BEARER = re.compile(r"(?i)(bearer)\s+[A-Za-z0-9._~+/=-]{8,}")
_RE_URLCRED = re.compile(r"([a-z][a-z0-9+.-]*://)[^/\s:@]{1,128}:[^/\s@]{1,128}@")
_RE_INTERNAL = re.compile(r"(?i)(x-internal-token\s*[:=]\s*)\S+")

MASK = "***"


def redact(text: str) -> str:
    """脱敏日志文本：保留键名与结构，值替换为 ***。"""
    if not text:
        return text
    # 顺序有讲究：Bearer 必须先于 KV，否则 "Authorization: Bearer xxx"
    # 会先把 Bearer 当值打码，把真正的 token 留在后面。
    out = _RE_JSON.sub(lambda m: f'"{m.group(1)}"{m.group(2)}"{MASK}"', text)
    out = _RE_BEARER.sub(lambda m: f"{m.group(1)} {MASK}", out)
    out = _RE_URLCRED.sub(lambda m: f"{m.group(1)}{MASK}:{MASK}@", out)
    out = _RE_INTERNAL.sub(lambda m: f"{m.group(1)}{MASK}", out)
    out = _RE_KV.sub(lambda m: f"{m.group(1)}{m.group(2)}{MASK}", out)
    return out


_REDACT_INSTALLED = False


def install_log_redaction() -> None:
    """给全局 LogRecord 工厂装上脱敏（幂等）。

    在工厂层处理而不是 handler 层：第三方 SDK 自带 handler / propagate=False
    的 logger 也能覆盖；缺点是消息会提前格式化（对日志量可忽略）。
    """
    global _REDACT_INSTALLED
    if _REDACT_INSTALLED:
        return

    orig_factory = logging.getLogRecordFactory()

    def _factory(*args, **kwargs):
        record = orig_factory(*args, **kwargs)
        try:
            msg = record.getMessage()
            clean = redact(msg)
            if clean != msg:
                record.msg = clean
                record.args = ()
        except Exception:  # noqa: BLE001 - 日志绝不能因脱敏失败而中断
            pass
        return record

    logging.setLogRecordFactory(_factory)
    _REDACT_INSTALLED = True


install_log_redaction()


class JsonFormatter(logging.Formatter):
    """JSON 结构化日志格式器（与 Go zap JSON 格式对齐）"""

    def format(self, record: logging.LogRecord) -> str:
        log_entry = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(record.created))
            + f".{int(record.msecs):03d}",
            "level": record.levelname,
            "service": "api-server",
            "trace_id": getattr(record, "trace_id", ""),
            "msg": record.getMessage(),
        }
        if record.exc_info:
            log_entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(log_entry, ensure_ascii=False)


def get_logger(name: str, trace_id: Optional[str] = None) -> logging.Logger:
    """获取带 JSON 格式的 logger；可绑定 trace_id"""
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(JsonFormatter())
        handler.addFilter(RedactFilter())
        logger.addHandler(handler)
        logger.setLevel(settings.LOG_LEVEL)
        logger.propagate = False
    if trace_id:
        logger = logging.LoggerAdapter(logger, {"trace_id": trace_id})
    return logger


def get_trace_adapter(logger: logging.Logger, trace_id: str) -> logging.LoggerAdapter:
    """给已有 logger 绑定 trace_id（日志过滤器中读取）"""
    return logging.LoggerAdapter(logger, {"trace_id": trace_id})


class RedactFilter(logging.Filter):
    """日志过滤器：兜底脱敏（record.msg 已被工厂层处理，这里再查一次）"""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
            clean = redact(msg)
            if clean != msg:
                record.msg = clean
                record.args = ()
        except Exception:  # noqa: BLE001
            pass
        return True


class TraceIdFilter(logging.Filter):
    """日志过滤器：从 record 取 trace_id"""

    def filter(self, record: logging.LogRecord) -> bool:
        record.trace_id = getattr(record, "trace_id", "")
        return True
