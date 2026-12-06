# -*- coding: utf-8 -*-
"""A5：发往 LLM 前的敏感信息脱敏（纯函数，便于单测）。

原则：只改凭据类内容，不改资源名/命名空间/IP/错误栈等诊断必需信息。
"""
import re

_PATTERNS = (
    # 私钥整块
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S),
     "-----BEGIN PRIVATE KEY-----***-----END PRIVATE KEY-----"),
    # 凭据 KV：password=xxx / token: xxx 等
    (re.compile(r"(?i)\b(password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|secret[_-]?key)"
                r"(\s*[:=]\s*)([^\s,;\"'}\]]+)"), r"\1\2***"),
    # Authorization: Bearer xxx
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]{8,}"), "Bearer ***"),
    # URI 内嵌凭据 scheme://user:pass@host
    (re.compile(r"(://[^:/@\s]+:)[^@\s]+@"), r"\1***@"),
    # kubeconfig 证书/密钥数据
    (re.compile(r"(?i)(client-key-data|client-certificate-data|ca-data)\s*:\s*[A-Za-z0-9+/=\s]+"),
     r"\1: ***"),
    # env 形式 SECRET=... / PASSWORD=...（大写）
    (re.compile(r"\b([A-Z0-9_]*(?:PASSWORD|PASSWD|TOKEN|SECRET|API_KEY|ACCESS_KEY)[A-Z0-9_]*)"
                r"(\s*=\s*)([^\s\"'\\]+)"), r"\1\2***"),
)


def redact(text: str | None, limit: int = 200_000) -> str:
    """脱敏文本；None 原样返回。"""
    if not text:
        return text or ""
    out = text
    for pattern, repl in _PATTERNS:
        out = pattern.sub(repl, out)
    return out[:limit]


def redact_prompts(system_prompt: str, user_prompt: str) -> tuple[str, str]:
    """模型调用入口统一脱敏（system + user）。"""
    return redact(system_prompt), redact(user_prompt)
