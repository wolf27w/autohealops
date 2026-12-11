# -*- coding: utf-8 -*-
"""安全 Agent 升级验证闭环核心护栏服务（纯逻辑，无外部危险调用）"""
from typing import Any

PROTECTED_BRANCHES = ("main", "master", "prod", "production", "release")
ALLOWED_VERIFY_ENVS = ("test", "staging", "sandbox")


def _normalize_branch_name(branch: str) -> str:
    """规范化分支名，去除首尾空白与 refs/heads/ 前缀"""
    normalized = (branch or "").strip()
    if normalized.startswith("refs/heads/"):
        normalized = normalized[len("refs/heads/") :]
    return normalized.lower()


def validate_upgrade_guardrails(
    work_branch: str,
    target_env: str,
    has_prod_secrets: bool,
    auto_merge: bool,
) -> tuple[bool, list[str]]:
    """校验安全 Agent 插件升级与验证闭环的强制安全护栏。

    护栏规则：
    1. 严禁在受保护主干分支操作；
    2. 严禁在生产环境直接验证（仅允许 test/staging/sandbox）；
    3. 严禁构建沙箱注入生产凭据；
    4. 严禁自动合入主干（auto_merge 必须为 False，必须经项目管理员审批 PR/MR）。
    """
    violations: list[str] = []

    branch = _normalize_branch_name(work_branch)
    if not branch:
        violations.append("工作分支不能为空，必须使用独立特性或修复分支")
    elif branch in PROTECTED_BRANCHES or branch.startswith("release/"):
        violations.append(
            f"严禁在受保护主干分支 '{work_branch}' 上直接操作，请切换至独立工作分支"
        )

    env = (target_env or "").strip().lower()
    if env not in ALLOWED_VERIFY_ENVS:
        violations.append(
            f"严禁在环境 '{target_env}' 直接验证，仅允许在 {', '.join(ALLOWED_VERIFY_ENVS)} 环境执行"
        )

    if has_prod_secrets:
        violations.append("严禁向构建或验证沙箱注入生产凭据")

    if auto_merge:
        violations.append("严禁自动合入主干，必须生成 PR/MR 并经项目管理员审批")

    return (len(violations) == 0, violations)


def evaluate_dual_verification(
    build_ok: bool,
    test_ok: bool,
    startup_ok: bool,
    error_logs: list[str],
    smoke_ok: bool,
) -> dict[str, Any]:
    """评估升级后的启动检查 + 核心接口冒烟双验证结果。"""
    cleaned_errors = [
        line.strip() for line in (error_logs or []) if isinstance(line, str) and line.strip()
    ]
    startup_clean = bool(startup_ok) and len(cleaned_errors) == 0

    failed_reasons: list[str] = []
    if not build_ok:
        failed_reasons.append("构建失败")
    if not test_ok:
        failed_reasons.append("单元测试或集成测试未通过")
    if not startup_ok:
        failed_reasons.append("应用启动检查失败")
    if cleaned_errors:
        failed_reasons.append(f"启动阶段检测到 {len(cleaned_errors)} 条异常日志")
    if not smoke_ok:
        failed_reasons.append("核心接口冒烟测试未通过")

    passed = bool(build_ok and test_ok and startup_clean and smoke_ok)
    return {
        "passed": passed,
        "status": "passed" if passed else "failed",
        "can_open_pr": passed,
        "checks": {
            "build_ok": bool(build_ok),
            "test_ok": bool(test_ok),
            "startup_ok": bool(startup_ok),
            "startup_clean": startup_clean,
            "error_log_count": len(cleaned_errors),
            "smoke_ok": bool(smoke_ok),
        },
        "error_logs": cleaned_errors,
        "failed_reasons": failed_reasons,
    }
