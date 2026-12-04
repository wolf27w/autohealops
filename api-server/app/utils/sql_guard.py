# -*- coding: utf-8 -*-
"""SQL 只读/类型判定（安全闸门）。

数据库控制台的「只读」不能只靠首词白名单：`WITH ... DELETE`、`SELECT ... INTO OUTFILE`、
`SELECT ... FOR UPDATE` 等都能绕过。这里做保守分类，供执行前强制校验。
"""
from __future__ import annotations

import re

# 读语句首词
_READ_FIRST = {"SELECT", "SHOW", "DESC", "DESCRIBE", "EXPLAIN", "VALUES", "TABLE", "WITH"}
# 写语句首词
_WRITE_FIRST = {
    "INSERT", "UPDATE", "DELETE", "REPLACE", "MERGE", "TRUNCATE",
    "CALL", "LOAD", "HANDLER", "IMPORT",
}
# DDL / 会话/权限类
_DDL_FIRST = {
    "CREATE", "ALTER", "DROP", "RENAME", "GRANT", "REVOKE",
    "SET", "USE", "LOCK", "UNLOCK", "ANALYZE", "OPTIMIZE", "REPAIR", "FLUSH", "KILL",
}

# 即使首词是 SELECT/WITH，也不允许的危险写法
_FORBIDDEN_IN_READ = (
    "INTO OUTFILE",
    "INTO DUMPFILE",
    "FOR UPDATE",
    "LOCK IN SHARE MODE",
    "INTO @",
)


def _strip_comments(sql: str) -> str:
    """去掉 /* */、-- 行注释、# 行注释（保留字符串内容，避免误删）。"""
    s = re.sub(r"/\*.*?\*/", " ", sql, flags=re.S)
    s = re.sub(r"--[^\n]*", " ", s)
    s = re.sub(r"#[^\n]*", " ", s)
    return s


def _strip_strings(sql: str) -> str:
    """把字符串字面量替换为空串，避免关键字出现在字符串里造成误判。"""
    s = re.sub(r"'(?:''|\\.|[^'])*'", "''", sql, flags=re.S)
    s = re.sub(r'"(?:""|\\.|[^"])*"', '""', s, flags=re.S)
    return s


def _first_keyword(sql: str) -> str:
    s = _strip_comments(sql).strip()
    # 去掉前导括号
    while s.startswith("("):
        s = s[1:].lstrip()
    m = re.match(r"[A-Za-z]+", s)
    return m.group(0).upper() if m else ""


def classify_sql(sql: str) -> str:
    """返回 read / write / ddl / unknown。

    unknown = 空语句、多语句、无法识别 → 调用方应按拒绝处理。
    """
    raw = _strip_comments(sql).strip()
    if not raw:
        return "unknown"
    body = raw.rstrip(";").strip()
    cleaned = _strip_strings(body)
    # 多语句：去掉末尾分号后仍有分号 → 拒绝（防 `SELECT 1; DROP TABLE x`）
    if ";" in cleaned:
        return "unknown"

    first = _first_keyword(cleaned)
    if first in _DDL_FIRST:
        return "ddl"
    if first in _WRITE_FIRST:
        return "write"
    if first == "WITH":
        # WITH ... SELECT 是只读；出现写/DDL 关键字一律按写处理（保守）
        if re.search(r"\b(INSERT|UPDATE|DELETE|REPLACE|MERGE|TRUNCATE|CREATE|ALTER|DROP)\b", cleaned, re.I):
            return "write"
        return "read"
    if first in _READ_FIRST:
        return "read"
    return "unknown"


def assert_readonly(sql: str) -> None:
    """只读执行前强校验；不通过抛 ValueError。"""
    kind = classify_sql(sql)
    if kind != "read":
        raise ValueError(f"只读模式拒绝执行（SQL 类型={kind}）")
    cleaned = _strip_strings(_strip_comments(sql)).upper()
    for bad in _FORBIDDEN_IN_READ:
        if bad in cleaned:
            raise ValueError(f"只读模式拒绝危险写法：{bad}")


def assert_kind(sql: str, declared: str) -> str:
    """审核单 kind 与 SQL 实际类型交叉校验，返回实际类型。

    - query 必须是 read
    - write 必须是 write（DDL 单独走 ddl）
    - ddl 必须是 ddl
    - export 由调用方另行处理
    """
    actual = classify_sql(sql)
    declared = (declared or "").lower()
    if declared == "query" and actual != "read":
        raise ValueError(f"审核单声明为 query，但 SQL 实际类型为 {actual}，已拒绝")
    if declared == "write" and actual != "write":
        raise ValueError(f"审核单声明为 write，但 SQL 实际类型为 {actual}，已拒绝")
    if declared == "ddl" and actual != "ddl":
        raise ValueError(f"审核单声明为 ddl，但 SQL 实际类型为 {actual}，已拒绝")
    return actual
