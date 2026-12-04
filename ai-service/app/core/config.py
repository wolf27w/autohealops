# -*- coding: utf-8 -*-
"""AI 服务配置（从项目根 .env 统一读取）"""
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[3]
ENV_FILE = PROJECT_ROOT / ".env"


class Settings(BaseSettings):
    """AI 服务配置"""

    # 数据库（与 api-server 共享）
    DATABASE_URL: str
    REDIS_URL: str = ""

    # 内部服务通信鉴权 token（api-server 通过 X-Internal-Token 调用）
    # 优先 INTERNAL_TOKEN；留空时回退 JWT_SECRET_KEY（兼容旧部署）
    INTERNAL_TOKEN: str = ""
    JWT_SECRET_KEY: str

    @property
    def internal_token(self) -> str:
        return self.INTERNAL_TOKEN or self.JWT_SECRET_KEY

    # kubeconfig/密钥加密密钥（32 字节，与 api-server 一致；API Key 加密存储用）
    ENCRYPTION_KEY: str

    # AI 模型 API Key 已平台化（ai_model_configs 表），不再从环境变量读取

    # 可观测性（复用现有基础设施）
    PROMETHEUS_URL: str = ""

    # AI 成本控制
    DAILY_COST_LIMIT: float = 0.0
    SINGLE_ALERT_COST_LIMIT: float = 0.0

    # LLM 调用超时（秒）：必须 ≤ api-server 侧对应超时，否则对端先放弃、本地还在等
    #   Agent 决策 / 单轮诊断（api-server AGENT_DECIDE_TIMEOUT_SECONDS 默认 45）
    LLM_AGENT_DECIDE_TIMEOUT_SECONDS: float = 40.0
    #   一般诊断 / 方案类（api-server AI_DIAGNOSE_TIMEOUT_SECONDS 默认 100、AI_PLAN_TIMEOUT_SECONDS 默认 60）
    LLM_TIMEOUT_SECONDS: float = 60.0
    # 单个模型 HTTP 请求超时（秒，2026-11-26）：实测 deepseek-v4-pro 一次小请求就要 77s，
    # 原来适配器写死 60s → pro 的深度诊断必 ReadTimeout（日志实证：
    # "模型调用失败 deepseek-v4-pro/diagnosis: ReadTimeout"）。现在可配，默认 120s，
    # 仍受上层 LLM_TIMEOUT_SECONDS / LLM_AGENT_DECIDE_TIMEOUT_SECONDS 约束。
    LLM_HTTP_TIMEOUT_SECONDS: float = 120.0

    # ===== 2026-11-26 老板：诊断不主动/上下文膨胀/空响应即降级 =====
    # 结构化输出（决策、诊断、方案）用低温，减少 JSON 漂移与自由发挥
    LLM_DECISION_TEMPERATURE: float = 0.2
    # 「整轮模型都返回空内容」时的重试次数（默认 1；真超时/断连不重试）
    LLM_EMPTY_RESPONSE_RETRIES: int = 1
    # 决策 prompt 里每条工具输出的字符上限与保留的最近工具条数（控制上下文膨胀）
    AGENT_TOOL_OUTPUT_CHARS: int = 1200
    AGENT_HISTORY_KEEP_TOOL_MSGS: int = 8

    LOG_LEVEL: str = "INFO"

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE),
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache
def get_settings() -> "Settings":
    return Settings()


settings = get_settings()
