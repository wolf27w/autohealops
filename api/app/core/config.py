# -*- coding: utf-8 -*-
"""应用配置管理（pydantic-settings，从项目根 .env 统一读取，代码不留硬编码）"""
from functools import lru_cache
import logging
from pathlib import Path

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# 项目根目录（api/app/core/config.py 向上 3 级 = autohealops/）
PROJECT_ROOT = Path(__file__).resolve().parents[3]
ENV_FILE = PROJECT_ROOT / ".env"


class Settings(BaseSettings):
    """全局配置，全部从 .env 读取（无硬编码默认值）"""

    # 数据库（MySQL）
    DATABASE_URL: str
    # Oracle Instant Client 目录（可选；配置后用 thick 模式，支持 11g 等老版本）
    ORACLE_CLIENT_LIB_DIR: str = ""
    # Oracle 客户端安装根目录（多版本管理；空=api/data/oracle_clients）
    ORACLE_CLIENT_HOME: str = ""
    # Redis（缓存/限流/会话/分布式锁）
    REDIS_URL: str

    # JWT 认证
    JWT_SECRET_KEY: str
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_HOURS: int = 24

    # 内部服务通信令牌（X-Internal-Token）：与用户 JWT 密钥分离，避免 JWT 泄露后可直接调用内部服务。
    # 2026-12-11 起不再回退 JWT_SECRET_KEY（executor 侧未配置将拒绝启动）；生产必须单独配置随机值。
    INTERNAL_TOKEN: str = ""

    # kubeconfig 加密密钥（32 字节 = 256 位，与 Go 端一致）
    ENCRYPTION_KEY: str

    # 初始管理员密码（可选；留空则首次启动生成随机强密码并打印到日志）
    ADMIN_INITIAL_PASSWORD: str = ""

    # 服务间通信
    K8S_EXECUTOR_GRPC_ADDR: str = "localhost:9090"
    # executor 日志流 HTTP 地址（P1-R5 实时日志跟随）
    EXECUTOR_LOGSTREAM_ADDR: str = "http://localhost:9099"
    AI_SERVICE_HTTP_ADDR: str = "http://localhost:9000"
    # AI 服务调用超时（秒，R76-P0）：必须与 ReAct 循环总预算对齐
    #   （常态 90s / 启动失败场景 180s），否则一次慢调用就吃光全部预算。
    #   Agent 单步决策（一次 LLM 输出，要快）：默认 45s
    AGENT_DECIDE_TIMEOUT_SECONDS: float = 45.0
    #   诊断类（diagnose/multi_diagnose/jvm_analyze，需长输出/多证据）：默认 100s
    AI_DIAGNOSE_TIMEOUT_SECONDS: float = 100.0
    #   方案类（generate_plan/verify_repair/sql_optimize）：默认 60s
    AI_PLAN_TIMEOUT_SECONDS: float = 60.0
    # 恢复收敛扫描间隔（秒）：2026-11-25 老板口径 60s 太长 → 默认 5s
    #   每轮只做最轻的状态查询（get_pod_status，必要时才查工作负载 Pods），单轮条数受 limit 限制
    RECOVERY_SWEEP_INTERVAL_SECONDS: float = 5.0
    # gRPC 并发上限（A4）：限制同时向 executor 发起的同步调用数，防止后台循环耗尽线程池
    EXECUTOR_MAX_CONCURRENCY: int = 8

    # CORS 允许来源（逗号分隔；留空则用本地开发默认白名单）
    CORS_ORIGINS: str = ""

    # 日志
    LOG_LEVEL: str = "INFO"

    # 运行环境：development / production；production 下启动校验密钥强度
    ENVIRONMENT: str = "development"

    # 是否对外暴露 FastAPI 文档（/docs、/redoc、/openapi.json）；生产默认关闭
    ENABLE_API_DOCS: bool = False

    # 命令白名单（逗号分隔的 kubectl 子命令；知识库命中/修复执行前校验）
    COMMAND_WHITELIST: str = "get,list,describe,logs,top,explain,rollout,scale,set,apply,patch,delete,exec,create,edit"

    # JVM 诊断：容器无 JDK 工具（JRE 镜像）时，注入 jattach（~63KB 静态二进制，
    # 走 JVM attach socket，JRE 也能做 threaddump / 堆直方图 / jcmd 子命令）
    JVM_JATTACH_URL: str = "https://github.com/apangin/jattach/releases/download/v2.2/jattach"
    JVM_JATTACH_PATH: str = "/tmp/.autohealops-jattach"

    # 镜像内 jar 反查（inspect_jar）：异常/配置问题直接进容器镜像定位，不接 Git。
    #   容器镜像里通常没有 JDK（JRE/精简镜像），javap 用不了时降级用 CFR 反编译器：
    #   首次使用时 curl 下载到容器 /tmp 下执行（约 2MB）。
    #   ⚠️ 目标集群出不了外网时，把这里指向内网制品库/对象存储里的同名 jar。
    CODE_DECOMPILER_URL: str = "https://repo1.maven.org/maven2/org/benf/cfr/0.152/cfr-0.152.jar"

    # Agent 互调护栏（P2，2026-12-08）：单故障预算
    AGENT_RUN_MAX_DEPTH: int = 2          # 最大互调深度
    AGENT_RUN_MAX_CALLS: int = 10         # 单故障最多调用次数
    AGENT_RUN_MAX_SECONDS: int = 300      # 单故障最长耗时（5 分钟）
    AGENT_RUN_MAX_TOKENS: int = 80000     # 单故障 Token 预算
    AGENT_CALL_TIMEOUT_SECONDS: int = 60  # 单次 Agent 调用超时
    AGENT_CALL_RETRIES: int = 1           # 单次调用重试次数

    # Agent 接入（M3 / P3）：镜像、镜像拉取凭据、网关对外地址
    #   AGENT_IMAGE：目标集群能拉到的镜像（构建见 agent/Dockerfile）
    AGENT_IMAGE: str = "harbor.efreight.cn/ops/autohealops-agent:0.2.21"
    #   AGENT_IMAGE_PULL_SECRET：目标集群里已存在的 imagePullSecrets 名称（harbor 私有仓库时需要）
    AGENT_IMAGE_PULL_SECRET: str = "autohealops"
    #   接入时自动创建 imagePullSecrets 用的仓库凭据（留空则不创建，要求目标集群已存在同名 Secret）
    AGENT_REGISTRY_USERNAME: str = ""
    AGENT_REGISTRY_PASSWORD: str = ""
    #   平台对外地址（生成 agent 一键安装命令 / 推导网关地址用；集群侧需能访问）
    PLATFORM_PUBLIC_URL: str = ""
    #   网关监听地址 / 对目标集群可见的地址（host:port）
    AGENT_GATEWAY_ADDR: str = "0.0.0.0:9095"
    AGENT_GATEWAY_PUBLIC_ADDR: str = ""
    #   mTLS（2026-11-04 老板定：不允许明文）：true=网关只接受带客户端证书的 TLS 连接
    AGENT_TLS_ENABLED: bool = True
    #   agent 部署所在的命名空间（若该命名空间已有镜像拉取 Secret，可避免再复制一份）
    AGENT_NAMESPACE: str = "autohealops"
    #   接入令牌生效期（2026-12-02）：令牌/安装链接多久后失效；0=永不过期
    AGENT_TOKEN_TTL_MINUTES: int = 1440
    #   pending 集群多久未连上自动清理（小时；0=不清理）
    AGENT_PENDING_EXPIRE_HOURS: int = 24
    #   平台自建 CA 目录（相对路径按仓库根解析；私钥 0600，不进 git）
    AGENT_CA_DIR: str = "data/agent-ca"
    #   诊断会话历史目录（JSONL，一行一条消息；相对路径按仓库根解析）
    #   历史正文落文件，数据库只留元数据；保留天数见系统设置 agent_session_retention_days
    AGENT_SESSION_DIR: str = "data/agent-sessions"
    #   R2 拆网关：inproc=网关跑在本进程（仅单副本）；remote=独立 agent-tunnel 服务承载（可多副本）
    #   ⚠️ 2026-11-24：这两个字段必须声明。此前只在代码里 getattr 兜底，而 model_config 是 extra="ignore"
    #   → ConfigMap/环境变量里的 AGENT_GATEWAY_MODE 会被 pydantic 丢弃，remote 模式永远不生效（部署实测踩到）。
    AGENT_GATEWAY_MODE: str = "inproc"
    AGENT_GATEWAY_INTERNAL_ADDR: str = "127.0.0.1:9096"

    # 是否在 API 进程内启动后台定时任务循环（多副本部署且独立运行 python -m app.worker_main 时设为 false）
    ENABLE_BACKGROUND_WORKERS: bool = True

    # ---- 诊断用量配额（2026-12-12）----
    # 单用户每日人工诊断次数（创建/手动重诊）；0 = 不限
    DIAG_QUOTA_USER_DAILY: int = 10
    # 单项目每日诊断次数（含项目内所有成员）；0 = 不限
    DIAG_QUOTA_PROJECT_DAILY: int = 20
    # 单告警 24h 内最多重诊次数
    DIAG_QUOTA_ALERT_DAILY: int = 3
    # 同一告警两次诊断的最小间隔（秒）
    DIAG_QUOTA_ALERT_INTERVAL_SECONDS: int = 600
    # 自动转人工工单的 SLA：多少小时提醒 / 多少小时升级
    TICKET_SLA_REMIND_HOURS: int = 2
    TICKET_SLA_ESCALATE_HOURS: int = 24

    # 镜像仓库（R3）：列仓库标签用。可选全局只读凭据；或 REGISTRY_CREDS 按 host 配（JSON）
    #   例：REGISTRY_CREDS={"harbor.efreight.cn":{"username":"ro","password":"xxx"}}
    # 安全：全局凭据只对 REGISTRY_DEFAULT_HOST 生效，避免任意镜像 host 拿到全局凭据（SEC-01）
    REGISTRY_DEFAULT_HOST: str = ""
    # token 服务额外白名单（逗号分隔；默认只信任 registry 同域 + Docker Hub auth.docker.io）
    REGISTRY_ALLOWED_HOSTS: str = ""
    REGISTRY_USERNAME: str = ""
    REGISTRY_PASSWORD: str = ""
    REGISTRY_CREDS: str = ""

    # 阶段 7：ReAct 决策循环开关。2026-11-23 R69 起默认开启：
    #   报警自愈诊断走「多轮自主调工具」循环（默认 ≤8 步、总时限 90s）；
    #   超限/超时按 R60-9 新口径结构化收口（证据不足），内部异常才降级回单次诊断。
    AGENT_REACT_LOOP_ENABLED: bool = True

    # 诊断置信度阈值（R44-P3）：AI 诊断 confidence < 阈值 → 不自动执行，转人工（转工单/待人工）
    DIAGNOSIS_CONFIDENCE_THRESHOLD: float = 0.6

    # 监控指标保留期（R27-1）：必须与 k8s-executor 读同一个环境变量，
    # 否则「平台直连」与「agent 接入」两种方式的 pod_metrics 可查时长会不一致。
    #   原始 60s 采样保留小时数（默认 24h）
    POD_METRICS_RAW_RETENTION_HOURS: int = 24
    #   5 分钟降采样保留天数（默认 7 天）
    POD_METRICS_ROLLUP_RETENTION_DAYS: int = 7

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def internal_token(self) -> str:
        """内部服务令牌：只认 INTERNAL_TOKEN（不再回退 JWT_SECRET_KEY，避免 JWT 泄露=内部服务失守）。

        未配置时返回空串；executor 会 fail-fast 拒绝启动，api 侧在启动校验里打 ERROR 日志。
        """
        return self.INTERNAL_TOKEN or ""

    @model_validator(mode="after")
    def _check_internal_token(self):
        """启动期校验（2026-12-11）：INTERNAL_TOKEN 为空必须显眼告警。

        api 暂时不 fail-fast（兼容旧部署），但 executor 已拒绝启动，
        因此这里打 ERROR 日志，提醒部署侧补充独立随机令牌。
        """
        if not (self.INTERNAL_TOKEN or "").strip():
            # 不用 app.core.logging：其依赖本模块，会循环导入
            logging.getLogger("api-server.config").error(
                "INTERNAL_TOKEN 未配置：API 已不再回退 JWT_SECRET_KEY，"
                "与 executor 的内部调用（gRPC/9099 日志流）将全部 401/失败，"
                "请在 .env 或 Secret 中配置独立随机令牌"
            )
        return self


@lru_cache
def get_settings() -> Settings:
    """返回配置单例（lru_cache 缓存）"""
    return Settings()


settings = get_settings()
