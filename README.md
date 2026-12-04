# AutoHealOps 自愈平台

多 Kubernetes 集群管理 + AI 智能诊断自愈平台。统一管理多个 K8s 集群，通过 AI 智能诊断故障、生成修复方案，经决策审批后自动执行修复，全链路审计可追溯。

## 快速部署

```bash
cp .env.example .env      # 填好 DATABASE_URL / REDIS_URL / ENCRYPTION_KEY / JWT_SECRET_KEY
./install.sh --check      # 环境预检（不改动任何东西）
./install.sh              # 本地模式：建 venv 装依赖 + 构建 executor + 迁移 + 启动
# 或
./install.sh --docker     # Docker 模式：构建镜像 + compose 起 + 容器内迁移
```

常用：`./install.sh --no-start`（只装不启动）、`./install.sh --skip-deps`（复用已有依赖）。
本地默认端口（直进程，不用容器）：edge 8000 / console 5173（大屏 `/screen`）/ api 8080 / hub 9095+9096 / ai 9000 / executor 9090 / executor-logs 9099。

> Docker/K8s 部署统一入口是 `edge`（Go 网关）：
> - `8000`（HTTP）：`/api/v1/**`、`/mcp` → `api`，`/` → `console`
> - `9095`（TCP）：被管集群 agent 反向隧道 → `hub:9095`（兼容期 edge TCP 四层透传；目标由 hub 直接暴露）
>
> 其余服务只走集群/容器内网；executor 的 gRPC 与日志流已拆成两个只监听单端口的实例（`EXECUTOR_ROLE`）。

## 架构

```
用户/API ──8000(HTTP)──▶ edge
                         ├── /api/v1/**、/mcp ──▶ api ──gRPC──▶ executor
                         │                          ├──HTTP──▶ ai
                         │                          └──▶ MySQL / Redis
                         └── / ──▶ console

被管集群 agent ──9095(TCP/mTLS)──▶ edge ──TCP 透传──▶ hub:9095 ──9096──▶ api
```

- **edge**（Go 网关）：客户端唯一对外入口。8000 走 HTTP（console/API/MCP），9095 兼容期走 TCP（agent 隧道）；启动时从 api `/internal/routes` 拉取全部路由，逐条匹配 path/method，未注册直接 404。
- **api**（Python/FastAPI）：控制面，业务逻辑/认证/RBAC/审批/审计；对外只经 edge，内网另接 executor 告警回调。
- **hub**（Python，平台侧；原 `agent-tunnel`）：Agent 连接枢纽；9095 只接受 edge 转发（目标直接暴露），9096 只接受 api。
- **executor**（Go/gRPC/client-go）：执行面，K8s 交互、故障检测（watch）、命令执行；9090。
- **executor-logs**（Go）：日志流，9099（与 executor 拆分，保证一个进程一个端口）。
- **ai**（Python/FastAPI）：AI 诊断、方案生成、多模型协同；只被 api 调用。
- **console**（React+AntD）：UI 静态资源；只被 edge 访问。
- **agent**（Go，被管集群）：部署在被管环境的 Agent，主动外连 `hub:9095`；按 `--runtime k8s/docker/swarm/host` 扩展。

### 服务命名（一个服务一个端口）

| 名称 | 位置 | 端口 | 说明 |
| --- | --- | --- | --- |
| `edge` | 平台 | 8000 / 9095 | 客户端 HTTP 入口；兼容期代理 agent TCP |
| `api` | 平台 | 8080 | 控制面 API |
| `ai` | 平台 | 9000 | AI 诊断 |
| `executor` | 平台 | 9090 | K8s 执行器（gRPC） |
| `executor-logs` | 平台 | 9099 | 日志流 |
| `hub` | 平台 | 9095 / 9096 | Agent 连接枢纽（内部；一个 Service 两个端口的必要例外） |
| `console` | 平台 | 80 | UI 静态资源（仅内网） |
| `autohealops-agent` | 被管环境 | — | 部署 Agent（主动外连 hub；Deployment/容器/Service 同名） |

> 兼容：旧名 `gateway / api-server / ai-service / agent-tunnel / k8s-executor / k8s-executor-logs / frontend` 暂留为 Service/网络别名，下一阶段删除。
> 环境变量 `AGENT_GATEWAY_*` 为兼容保留（指向 hub）；`executor-logs` 的端口变量仍是 `EXECUTOR_LOGSTREAM_ADDR`。

### 构建与发布

> **生产未动（2026-12-04）**：服务改名只改了代码/部署清单，**没有**对生产 K8s 执行 `apply/delete/rollout`。
> 生产发布必须老板明确授权；先测试/UAT 验证。

#### 构建镜像

```bash
# 全部平台镜像（edge/api/ai/executor/console）
make build

# 或直接用 compose 构建并启动
docker compose build
docker compose up -d

# 被管环境 Agent 镜像（构建上下文是仓库根）
make agent-image
# 等价：docker build -f agent/Dockerfile -t autohealops-agent:latest .
```

服务名与镜像/构建目录的对应关系（目录名已改，镜像仓库名暂未改）：

| 服务 | 镜像 | 构建目录 | 说明 |
|---|---|---|---|
| `edge` | `autohealops/gateway` | `edge/` | Go 入口 |
| `api` | `autohealops/api-server` | `api/` | 控制面 |
| `hub` | `autohealops/api-server` | `api/` | 同镜像，command 不同 |
| `ai` | `autohealops/ai-service` | `ai/` | AI 诊断 |
| `executor` | `autohealops/k8s-executor` | `executor/` | gRPC 执行器 |
| `executor-logs` | `autohealops/k8s-executor` | `executor/` | 同镜像，角色不同 |
| `console` | `autohealops/frontend` | `console/` | Web 控制台 |
| `autohealops-agent` | `autohealops-agent` | 仓库根 + `agent/Dockerfile` | 被管环境 Agent |

#### K8s 发布

```bash
# 构建 + 推送 + set image + 等待滚动（默认全部新服务名）
./scripts/release_platform.sh --version <tag>

# 只发部分服务
./scripts/release_platform.sh --version <tag> --services api,console

# 镜像已构建/推送，只更新 Deployment
./scripts/release_platform.sh --version <tag> --skip-build
```

> `hub` 与 `executor-logs` 不单独出镜像，分别复用 `api-server` / `k8s-executor` 镜像。
> 首次切换会创建新 Deployment；旧 Deployment 需按 `docs/NAMING.md` 5.1 节删除（尤其旧 `k8s-executor`，否则双 watcher 重复告警）。

## 核心能力

1. 多 K8s 集群管理（kubeconfig 加密存储，中心化管理）
2. 故障检测引擎（Watch Pod/Node 事件，5 分钟去重 + 告警聚合 + 入库限流）
3. AI 智能诊断（多模型适配 + 降级链 + 多模型协同仲裁 + Prometheus 指标 + ES 日志上下文）
4. AI 修复方案生成（操作类型识别 + 风险评估）
5. 决策引擎（操作类型 × 时间策略双维度，高危命令强制人工）
6. 审批工作流（钉钉/企微机器人消息交互 + 验签，单人/双人审批，超时自动升级）
7. 自动修复执行（灰度策略 + 熔断控制 + 自动回滚 + 白名单 + dry-run）
8. AI 修复验证（修复前后快照对比，失败自动二次诊断 + 回滚 + 人工兜底）
9. 全链路审计（SHA256 哈希链防篡改，trace_id 贯穿）
10. 知识库（向量嵌入 + RAG 检索，修复结果自动沉淀）
11. 批量处理（跨集群并行/滚动/分批执行）
12. 定制化定时任务（每集群独立 Cron，Redis 锁防重复）
13. 资源配额可见性（定时采集，非实时监控）
14. 权限管理（admin/operator/viewer 三角色 RBAC）
15. 通知服务（钉钉/企业微信，severity 路由，失败重试，限频）

## 快速开始

### 1. 环境要求

- Go 1.22+、Python 3.11+、Node 20+、Docker（可选，部署用）
- MySQL（中间件，本环境为 192.168.6.99）
- Redis（中间件，本环境为 192.168.6.99）

### 2. 配置

复制 `.env.example` 为 `.env`，填入真实配置（数据库、Redis、AI 模型 API Key、加密密钥等）。

```bash
cp .env.example .env
# 编辑 .env，填 ENCRYPTION_KEY / JWT_SECRET_KEY / AI 模型 Key 等
```

### 3. 初始化数据库

```bash
cd api
python3.11 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/alembic upgrade head   # 建表
```

### 4. 启动服务（本地开发）

```bash
# 终端 1：executor
cd executor && go run ./cmd/executor

# 终端 2：ai
cd ai && .venv/bin/uvicorn app.main:app --port 9000

# 终端 3：api
cd api && .venv/bin/uvicorn app.main:app --port 8080

# 终端 4：console
cd console && npm install && npm run dev
```

### 5. 访问

- 前端：http://localhost:5173
- API 文档（OpenAPI）：默认关闭；本地调试可在 `.env` 设 `ENABLE_API_DOCS=true` 后访问 http://localhost:8080/docs

### 6. 默认账号

| 用户名 | 密码 | 角色 |
|---|---|---|
| admin | admin123 | 管理员 |
| operator | operator123 | 运维 |
| viewer | viewer123 | 只读 |

> 首次登录后请在「系统设置 → 修改密码」中修改默认密码。

## 加密互测

跨语言加密（Python ↔ Go）格式一致性验证：

```bash
make crypto-test
```

## 部署

- Docker Compose：`docker compose up -d`
- Kubernetes：见 `k8s/` 目录清单
- 详见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 架构与业务全景（愿景/现状/业务逻辑/最终架构/路线图/加固 Backlog）
- [docs/DEVELOPMENT-REQUIREMENTS.md](docs/DEVELOPMENT-REQUIREMENTS.md) — 开发需求、任务拆解、依赖与开发顺序
- [docs/REQUIREMENTS-CHECKLIST.md](docs/REQUIREMENTS-CHECKLIST.md) — 可执行需求清单（状态/优先级/依赖/下一步）
- [docs/PHASE1-IMPLEMENTATION-SPEC.md](docs/PHASE1-IMPLEMENTATION-SPEC.md) — Phase 1 实现级规格（迁移/API/状态机/测试用例）
- [docs/PHASE2-IMPLEMENTATION-SPEC.md](docs/PHASE2-IMPLEMENTATION-SPEC.md) — Phase 2 实现级规格（A1/B1-B3/E1-E2/C2-C3）
- [docs/PHASE3-5-IMPLEMENTATION-SPEC.md](docs/PHASE3-5-IMPLEMENTATION-SPEC.md) — Phase 3–5 实现级规格（D/F2/E3/F1/H/G/F3）
- [docs/DEVELOPMENT-PLAYBOOK.md](docs/DEVELOPMENT-PLAYBOOK.md) — 开发流程手册（AI 驱动：任务卡/门禁/迁移/部署/回滚）
- [docs/DEVELOPMENT-TRACKER.md](docs/DEVELOPMENT-TRACKER.md) — 开发进度跟踪（状态/百分比/下一步）
- [docs/NAMING.md](docs/NAMING.md) — 服务命名规范（Client/Agent/Executor/Specialist 分离）
- [docs/AGENT-AUTH-LIFECYCLE.md](docs/AGENT-AUTH-LIFECYCLE.md) — Agent Token/证书生命周期与自动续期口径
- [docs/PKI-DESIGN.md](docs/PKI-DESIGN.md) — 平台证书体系设计（Edge HTTPS / Agent mTLS / 内部 mTLS）
- [docs/SECURITY-HARDENING.md](docs/SECURITY-HARDENING.md) — K8s/应用安全加固与“规则展示”口径
- [docs/API.md](docs/API.md) — API 列表
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — 部署与备份恢复
- [docs/ENCRYPTION.md](docs/ENCRYPTION.md) — 跨语言加密格式约定

## 环境变量说明

见 `.env.example`，关键项：

| 变量 | 说明 |
|---|---|
| DATABASE_URL | MySQL 连接串（mysql+aiomysql://user:pass@host:3306/db） |
| REDIS_URL | Redis 连接串 |
| ENCRYPTION_KEY | 32 字节，kubeconfig 加密密钥（定下后勿改） |
| JWT_SECRET_KEY | JWT 签名密钥 |
| OPENAI_API_KEY / DEEPSEEK_API_KEY / CLAUDE_API_KEY | AI 模型 Key（也可前端「AI 模型」页配置） |
| PROMETHEUS_URL / ES_URL | 可观测性（也可前端「系统设置」页配置） |

## 文档

- 告警自动处理流程图：`docs/alert-flow.html`
- 节点故障处置手册（人工）：`docs/ops/NODE-RUNBOOK.md`
- Agent-only 纳管需求/设计基线：`docs/AGENT-ONLY-ARCHITECTURE.md`
- 剩余需求清单（最新口径）：`docs/ROADMAP.md`
