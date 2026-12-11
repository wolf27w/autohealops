# -*- coding: utf-8 -*-
"""DB 采集/执行凭据分流（DB-01 / B-5，2026-12-08）。

一个数据库资源，两套凭据：
- collector = readonly_username/readonly_password（采集、慢 SQL、诊断）
- executor  = username/password（仅审批通过后的写/DDL）

环境规则：
- 生产（env_tag = prod/production/生产/线上/prd）：必须两套账号且用户名不同；
  缺 executor → 禁止创建 DB 写审批；缺 collector → 禁止保存/提示；
- 测试/UAT：允许单账号；执行时可回退到 collector，但必须写 fallback 审计。
"""
from __future__ import annotations

PROD_ENV_TOKENS = {"prod", "production", "prd", "生产", "生产环境", "线上", "live"}


def is_production(env_tag: str | None) -> bool:
    return (env_tag or "").strip().lower() in PROD_ENV_TOKENS


def has_collector(conn) -> bool:
    return bool((getattr(conn, "readonly_username", "") or "").strip()
                and getattr(conn, "readonly_password_encrypted", ""))


def has_executor(conn) -> bool:
    return bool((getattr(conn, "username", "") or "").strip()
                and getattr(conn, "password_encrypted", ""))


def validate_credentials(conn) -> str | None:
    """保存连接时的校验：生产必须两套账号且不同用户名。返回错误或 None。"""
    if not has_collector(conn) and not has_executor(conn):
        return "至少配置一套数据库账号"
    if not is_production(getattr(conn, "env_tag", "")):
        return None
    if not has_collector(conn):
        return "生产环境必须配置采集账号（只读）"
    if not has_executor(conn):
        return "生产环境必须配置执行账号（写权限）"
    if (conn.readonly_username or "").strip() == (conn.username or "").strip():
        return "生产环境的采集账号与执行账号不能是同一个"
    return None


def validate_write_allowed(conn) -> str | None:
    """创建/执行 DB 写审批前的校验。返回错误或 None。"""
    if not has_executor(conn):
        if is_production(getattr(conn, "env_tag", "")):
            return "生产环境未配置执行账号，DB 写审批不可用；请先配置执行账号"
        return None  # 非生产允许回退
    if is_production(getattr(conn, "env_tag", "")) and not has_collector(conn):
        return "生产环境未配置采集账号（只读），不满足双账号要求"
    return None


def execution_uses_fallback(conn) -> bool:
    """非生产、无 executor、有 collector（或仅一套账号）时，执行回退到采集账号。"""
    return (not is_production(getattr(conn, "env_tag", ""))) and (not has_executor(conn))


def describe(conn) -> dict:
    """给 API/UI 的凭据状态。"""
    prod = is_production(getattr(conn, "env_tag", ""))
    return {
        "is_production": prod,
        "collector_ready": has_collector(conn),
        "executor_ready": has_executor(conn),
        "execution_mode": (
            "separated" if prod else ("readwrite" if has_executor(conn) else "fallback")
        ),
        "write_allowed": validate_write_allowed(conn) is None,
        "credential_error": validate_credentials(conn),
    }


import re

ADMIN_APPROVAL_BYPASS_ROLES = {"admin", "manager", "manage"}
SQL_READONLY_VERBS = {"SELECT", "SHOW", "EXPLAIN", "DESC", "DESCRIBE"}
SQL_READ_SAFE_VERBS = {"SHOW", "EXPLAIN", "DESC", "DESCRIBE"}
SQL_WRITE_DDL_VERBS = {
    "INSERT",
    "UPDATE",
    "DELETE",
    "REPLACE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "CREATE",
    "GRANT",
    "REVOKE",
}


def _strip_sql_comments(sql_text: str) -> str:
    """去除 SQL 块注释与行注释及前导空白。"""
    text = re.sub(r"/\*.*?\*/", " ", sql_text or "", flags=re.DOTALL)
    text = re.sub(r"(?:--|#)[^\r\n]*", " ", text)
    return text.strip()


def needs_sql_approval(sql_text: str, role: str) -> tuple[bool, str]:
    """按项目角色判断 SQL 执行是否需要项目管理员审批。

    返回 ``(needs_approval, reason)``：
    - ``admin / manager / manage``：直接放行；
    - ``operate``：只读语句（SELECT/SHOW/EXPLAIN/DESC/DESCRIBE）放行，
      写/DDL 语句需经项目管理员审批；
    - ``read``（或未知角色）：仅 SHOW/EXPLAIN/DESC/DESCRIBE 及带 LIMIT 的 SELECT 放行，
      其余需经项目管理员审批。
    """
    normalized_role = (role or "").strip().lower()
    if normalized_role in ADMIN_APPROVAL_BYPASS_ROLES:
        return False, ""

    cleaned = _strip_sql_comments(sql_text)
    if not cleaned:
        return False, ""

    match = re.match(r"^\s*([a-zA-Z_]+)", cleaned)
    verb = match.group(1).upper() if match else ""

    if normalized_role == "operate":
        if verb in SQL_READONLY_VERBS:
            return False, ""
        if verb in SQL_WRITE_DDL_VERBS or verb:
            return True, "操作员执行写/DDL SQL 需经项目管理员审批"
        return False, ""

    # read 或未知角色
    if verb in SQL_READ_SAFE_VERBS:
        return False, ""
    if verb == "SELECT" and re.search(r"\bLIMIT\b", cleaned, flags=re.IGNORECASE):
        return False, ""
    return True, "只读成员执行写操作或无 LIMIT 查询需经项目管理员审批"
