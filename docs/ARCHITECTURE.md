# 系统架构

> 本文描述 AutoHealOps 的**当前系统架构**与**目标架构**，是开发/部署/评审的架构基线。
> 需求、愿景、路线图见 [`docs/VISION-AND-ROADMAP-2026-12-04.md`](VISION-AND-ROADMAP-2026-12-04.md)；部署细节见 [`docs/DEPLOYMENT.md`](DEPLOYMENT.md)。

---

## 1. 架构总览

### 1.1 设计原则

1. **控制面 / 执行面分离**：api-server 只做认证、授权、审批、编排、审计；执行面（executor/agent/adapter）只接受控制面下发的、已授权动作。
2. **唯一入口**：所有外部流量只进 `gateway`；后端服务全部 ClusterIP / 容器内网。
3. **一服务一端口**：普通服务一个进程一个端口；`agent-tunnel` 是唯一必要例外（9095 隧道 + 9096 内部 gRPC，连接注册表在内存，必须同进程）。
4. **项目是权限边界**：资源（集群/namespace、数据库、主机、应用/环境）归属项目；权限按 `(用户, 项目, 资源, 动作)` 判定。
5. **审批是唯一闸门**：所有变更类动作最终走统一审批 + Action Gateway；读操作只做权限校验。
6. **证据可追溯**：诊断/审批/执行/验证全链路 trace_id + 结构化审计（SHA256 哈希链）。
7. **密钥分离**：用户 JWT、内部服务令牌、数据加密密钥（kubeconfig/凭据）三者分离，可轮换。

### 1.2 分层

```
接入层    gateway（HTTP 8000 + agent TCP 9095）
控制面    api-server（认证/授权/审批/审计/编排）
诊断面    ai-service（当前：单 Agent ReAct）
          目标：Orchestrator + 专业诊断 Agent + Evidence Bus
执行面    k8s-executor / k8s-executor-logs / agent-tunnel / cluster-agent
          目标：+ docker / swarm / host runtime adapters
数据面    MySQL / Redis / Elasticsearch / Prometheus
```

### 1.3 当前组件图（as-is）

```
浏览器
  │ 8000 HTTP
  ▼
gateway（Go）
  ├── /api/v1/**、/mcp ──▶ api-server:8080
  │                              ├── ai-service:9000（HTTP）
  │                              ├── k8s-executor:9090（gRPC）
  │                              ├── k8s-executor-logs:9099（HTTP 日志流）
  │                              └── agent-tunnel:9096（内部 gRPC）
  └── / ──▶ frontend:80（静态）

被管 K8s 集群
  └── cluster-agent ──9095 TCP/mTLS──▶ gateway ──TCP 透传──▶ agent-tunnel:9095

外部中间件：MySQL（共享）/ Redis / ES / Prometheus
```

### 1.4 目标组件图（to-be）

```
浏览器
  │
  ▼
gateway（HTTP + agent TCP）
  │
  ├── api-server（控制面）
  │      ├── Orchestrator（诊断总控）
  │      │      ├── App Agent
  │      │      ├── DB Agent
  │      │      ├── Host/Docker Agent
  │      │      ├── Log Agent
  │      │      ├── Code Agent
  │      │      └── Security Agent
  │      │            ↕ Evidence Bus
  │      ├── Unified Approval Engine
  │      ├── Project Permission PDP
  │      └── Action Gateway
  │
  ├── ai-service（模型/RAG/提示词）
  ├── agent-tunnel（反向隧道）
  └── runtime adapters
         ├── k8s
         ├── docker
         ├── swarm
         └── host（systemd/JAR）

数据面：MySQL / Redis / ES / Prometheus / Evidence Store
```

---

## 2. 服务组件

| 组件 | 技术栈 | 职责 | 端口 | 协议 | 副本/状态 |
|---|---|---|---|---|---|
| **gateway** | Go（标准库） | 统一入口：路由、JWT 边缘鉴权、限流、安全头、X-Trace-Id、agent TCP 四层透传、逐条路由清单 | 8000 / 9095 | HTTP/WS + TCP | 无状态，2 副本 |
| **api-server** | Python/FastAPI | 控制面：业务 API、认证/RBAC、项目权限、审批、审计、编排、定时任务 | 8080 | HTTP/WS | 无状态（remote 模式），2 副本 + HPA |
| **ai-service** | Python/FastAPI | AI：诊断/方案/验证/RAG/多模型适配/提示词/评估 | 9000 | HTTP | 无状态，2 副本 + HPA |
| **k8s-executor** | Go/gRPC/client-go | 执行面：K8s 交互、watch 故障、命令执行、指标采集、脚本 | 9090 | gRPC | 单副本（有状态 watcher） |
| **k8s-executor-logs** | Go | 日志流：Pod 日志实时跟随 | 9099 | HTTP | 单副本 |
| **agent-tunnel** | Python/grpcio | 平台侧 agent 反向隧道接收 + 内部 gRPC | 9095 / 9096 | TCP/mTLS + gRPC | 单副本（内存连接表） |
| **frontend** | React/TS/AntD + nginx | UI 静态资源 | 80 | HTTP | 无状态，2 副本 |
| **cluster-agent** | Go | 被管 K8s 集群内客户端：主动外连、执行 RPC、DB 代理、hostagent 指标 | —（出站） | gRPC/mTLS | 每集群 1 个 |
| **MySQL** | MySQL | 平台主数据 | 3306 | MySQL | 外部共享 |
| **Redis** | Redis | 锁/缓存/限流/会话 | 6379 | Redis | 外部共享 |
| **ES** | Elasticsearch | 日志检索 | 9200 | HTTP | 外部 |
| **Prometheus** | Prometheus | 指标 | 9090 | HTTP | 外部/K8s 内 |

> `gateway` 的 8000 是 HTTP；`agent-tunnel` 的 9095 是 agent 隧道（mTLS gRPC 长连接），9096 是 api-server → agent-tunnel 的内部 gRPC。

---

## 3. 部署拓扑

### 3.1 Docker Compose（单机）

```
gateway:8000/9095
  ├── api-server:8080
  ├── frontend:80
  └── agent-tunnel:9095/9096（仅容器内网）
api-server → k8s-executor:9090 / k8s-executor-logs:9099 / ai-service:9000
```

- 对外只发布 `gateway:8000` + `gateway:9095`。
- `agent-tunnel` 不发布宿主机端口，由 gateway 的 TCP stream 转发。
- 数据库/Redis 使用外部中间件。

### 3.2 Kubernetes

| 工作负载 | Service | 对外 |
|---|---|---|
| gateway | gateway:8000/9095 | ✅（Ingress 80/443 + 9095 NodePort/LB/SamWaf） |
| frontend | frontend:80 | ❌（仅 gateway） |
| api-server | api-server:8080 | ❌（仅 gateway + executor 回调） |
| ai-service | ai-service:9000 | ❌（仅 api-server） |
| k8s-executor | k8s-executor:9090 | ❌（仅 api-server） |
| k8s-executor-logs | k8s-executor-logs:9099 | ❌（仅 api-server） |
| agent-tunnel | agent-tunnel:9095/9096 | ❌（9095 仅 gateway；9096 仅 api-server） |

NetworkPolicy 收敛：gateway → frontend/api-server/agent-tunnel；api-server → executor/ai-service/agent-tunnel；executor → api-server（告警回调）。

### 3.3 本地开发（直进程，不用容器）

```
gateway:8000（Go，agent TCP 关闭）
api-server:8080（remote 模式）
agent-tunnel:9095/9096
k8s-executor:9090（-role grpc）
k8s-executor-logs:9099（-role logstream）
ai-service:9000
frontend:5173（Vite）
```

启动：`./autohealops start`；gateway 的 `/` 转发到 Vite 5173。

### 3.4 跨地域（北京平台 ↔ 上海）

```
上海 K8s 集群
  ├── cluster-agent ──出站 9095──▶ 北京 gateway ──▶ agent-tunnel
  ├── DB：agent QueryDatabaseByKey（凭据留在上海）
  ├── Prometheus：agent 自动发现 / PromRange
  └── VM：agent hostagent（集群内 SSH 私钥代采指标）

ES / Jenkins / Web / VM SSH：默认不通
  → 专线/VPN，或上海侧反向代理/TCP 隧道，或扩展 agent 通用 TCP 隧道
```

---

## 4. 核心数据流

### 4.1 用户请求

```
浏览器 → gateway:8000
  → 路由清单匹配（path+method）
  → JWT 边缘校验（可开关）
  → 限流
  → 转发 api-server / frontend
  → api-server 二次鉴权 + 业务处理
```

### 4.2 Agent 隧道

```
cluster-agent ──mTLS gRPC 双向流──▶ gateway:9095（TCP 透传）──▶ agent-tunnel:9095
api-server ──内部 gRPC（x-internal-token）──▶ agent-tunnel:9096
agent-tunnel ──按 cluster_id 找到隧道──▶ cluster-agent ──▶ K8s API / DB / host
```

### 4.3 告警自愈闭环

```
K8s 事件 → k8s-executor watch → alerts 表
   ↓
api-server 告警处理
   ├─ 已恢复 → resolve
   └─ 未恢复 → ai-service 诊断（ReAct + 工具 + 指标/日志）
        ↓
   修复方案 → 决策引擎 → 审批（单人/双人/多级）
        ↓
   Action Gateway → k8s-executor 执行（白名单/dry-run/熔断/回滚）
        ↓
   ai-service 验证 → 通过：resolve；失败：二次诊断/回滚/人工
        ↓
   审计哈希链 + 知识库沉淀
```

### 4.4 数据库操作

```
用户 → api-server → 项目/DB 权限校验
  → 读：直接 query / agent QueryDatabaseByKey（只读事务 + SQL 守卫）
  → 写/DDL：审核策略 → 审批 → 执行（参数哈希校验）
```

### 4.5 日志/监控

```
Prometheus：按集群数据源（monitor_sources）> 全局 prometheus_url > executor 自动发现
ES：log_sources 配置的 es_url（平台直连）
日志跟随：api-server → k8s-executor-logs:9099（或 agent 隧道）
```

### 4.6 发布/Jenkins

```
api-server → Jenkins HTTP API（实例 URL）
  → 触发构建 / 查状态 / 查阶段日志 / 回滚
```

> Jenkins 必须对 api-server 网络可达；agent 隧道不代理 Jenkins HTTP。

---

## 5. 数据架构

### 5.1 MySQL（平台主数据）

| 域 | 关键表 |
|---|---|
| 集群/资源 | `clusters`、`resource_snapshots`、`pod_metrics`、`k8s_events` |
| 告警/自愈 | `alerts`、`alert_policies`、`alert_silences`、`self_heal_rules`、`repair_plans`、`executions` |
| 审批 | `approvals`、`approval_flows`、`db_approval_policies`、`db_approval_requests` |
| 工单 | `tickets`、`ticket_comments` |
| 项目/权限 | `projects`、`project_cluster_ns`、`project_db_connections`、`user_cluster_permissions`、`user_db_connections`、`user_project_permissions` |
| 数据库 | `db_connections`、`slow_sql_*`、`db_*` |
| 主机 | `hosts`、`host_groups`、`host_credentials`、`host_sessions`、`host_audits` |
| 日志 | `log_sources`、`log_alert_rules` |
| 发布 | `jenkins_instances`、`release_mappings`、`release_builds` |
| AI | `ai_model_configs`、`ai_call_logs`、`knowledge_entries`、`prompt_*` |
| 审计 | `audit_records`（SHA256 哈希链） |

### 5.2 Redis

- 分布式锁（定时任务/审批超时/批量/批处理）
- 仪表盘缓存（含代次）
- 登录防爆破
- 会话/Token 黑名单
- 限流辅助

### 5.3 ES / Prometheus

- ES：日志检索（平台不自行存储日志）
- Prometheus：指标（平台不自行存储指标）

### 5.4 Agent 侧数据（不出集群）

- `db.json`：数据库凭据（按 `agent_db_key` 索引；平台只发 key+SQL）
- `hosts.json`：hostagent 要代采的 VM 列表
- SSH 私钥：hostagent 用，挂载在集群 Secret
- CA/证书：agent mTLS

### 5.5 Evidence Bus（目标）

结构化证据存储（可先落 MySQL/Redis，后续可独立）：
```
Finding: source, target, query, result, confidence, hypothesis, next_queries, trace_id, ts
```

---

## 6. 接口架构

### 6.1 外部接口

| 接口 | 协议 | 说明 |
|---|---|---|
| `/api/v1/**` | HTTP/WS | 业务 API；WebSocket 终端/日志/状态 |
| `/mcp` | HTTP | MCP Streamable HTTP |
| `9095` | TCP/mTLS | cluster-agent 反向隧道 |
| `8000` | HTTP | 前端静态 + API 统一入口 |

### 6.2 内部接口

| 接口 | 协议 | 鉴权 |
|---|---|---|
| api-server → k8s-executor:9090 | gRPC | `x-internal-token` |
| api-server → agent-tunnel:9096 | gRPC | `x-internal-token` |
| api-server → ai-service:9000 | HTTP | `X-Internal-Token` |
| api-server → k8s-executor-logs:9099 | HTTP | 内网 |
| gateway → api-server/frontend | HTTP | 内网 |
| gateway → agent-tunnel:9095 | TCP | mTLS 端到端（gateway 不终止） |

### 6.3 路由清单

- api-server `GET /internal/routes`（`X-Internal-Token`）返回全部对外路由 path+methods。
- gateway 启动拉取，每 60s 刷新；未注册 path/method 直接 404。
- `/internal/**` 不对外。

### 6.4 响应约定

- 业务 API 统一 `{code, message, data}`；HTTP 状态码用于传输层/鉴权/限流。
- 审计/诊断使用 `trace_id` 贯穿。

---

## 7. 安全架构

### 7.1 边缘

- gateway：JWT HS256 校验（可开关）、登录限流、API 限流、安全响应头、隐藏 `/docs` `/metrics`、路由清单。
- WebSocket 终端/日志支持 `?token=`。

### 7.2 身份与权限

- JWT：用户身份，短期有效。
- 角色：admin / operator / viewer / developer。
- 项目权限：项目成员 + 资源 ACL（集群/namespace、DB、主机、应用）。
- 资源级校验：`check_cluster_permission` / `check_db_permission`（目标扩展 host/app）。

### 7.3 服务间

- 内部令牌 `INTERNAL_TOKEN`（与 JWT 分离；留空回退兼容）。
- gRPC 一元/流式拦截器校验 `x-internal-token`。
- agent 隧道 mTLS（客户端证书 + 服务端证书）。
- agent 接入令牌（sha256 哈希存储，TTL）。

### 7.4 执行

- Action Gateway：动作注册、角色 + 资源权限、参数哈希、审计。
- 审批：四眼原则（申请≠审批）、多人/多级、超时升级。
- 参数绑定：`approvals.params_hash` 记录计划/请求哈希，执行前重算校验。
- 审计：SHA256 哈希链，防篡改。

### 7.5 网络

- K8s NetworkPolicy：gateway → frontend/api-server/agent-tunnel；api-server → executor/ai-service/agent-tunnel。
- 所有后端 Service ClusterIP，不对外。
- 9095 只允许 gateway 访问 agent-tunnel。

### 7.6 密钥

- kubeconfig/凭据：AES-256-GCM（api-server 加密，executor/agent 解密）。
- JWT/内部令牌/加密密钥分离。
- Agent DB 凭据留在 agent 侧（`db.json`），平台不持有。
- 生产启动校验弱密钥。

---

## 8. 多运行时 Agent 架构

### 8.1 当前

- K8s：cluster-agent（push 反向隧道；pull 模式可选）。
- DB：agent `QueryDatabaseByKey`（凭据在 agent）。
- Host：agent hostagent（SSH 代采指标）。

### 8.2 目标：一个二进制 + 运行时适配器

```
agent（同一二进制）
  AGENT_RUNTIME=k8s   → K8s adapter（现有）
  AGENT_RUNTIME=docker→ Docker Engine API（单机容器）
  AGENT_RUNTIME=swarm → Swarm manager API（service/task/node）
  AGENT_RUNTIME=host  → systemd/进程/JAR/主机指标
```

| 运行时 | 安装 | 权限边界 |
|---|---|---|
| K8s | install.yaml | ServiceAccount RBAC |
| Docker | docker run + `/var/run/docker.sock` | 本机 Docker（建议 socket proxy 白名单） |
| Swarm | manager 上的 service + socket | 整个 Swarm（manager 等价 cluster-admin） |
| Host | systemd + 二进制 | 本机 systemd/进程 |

原则：
- 一个二进制，接入向导按运行时生成安装命令。
- 建议一个 agent 实例管一种运行时；多运行时同机可起多个实例。
- Docker/Swarm 的 socket 必须做 API 白名单/代理，不能把裸 socket 暴露给平台。

### 8.3 应用模型

```
Application
  id, project_id, name, env
  runtime_type: k8s | docker | swarm | jar
  target_json: {cluster/ns/workload | host/container | swarm/service | host/unit|jar}
  health_check, log_path, config, dependencies
```

- VM/主机层 = 基础设施；应用层 = 业务单元。
- 用户操作应用；VM 是底座。
- JAR 首选 systemd；无 systemd 用 supervisord/agent 托管。

---

## 9. 多 Agent 诊断架构

### 9.1 当前

- ai-service 单 Agent ReAct 循环（≤8 步/90s）+ 工具注册表。
- 工具：exec_in_pod / describe_pod / search_logs / get_pod_metrics / query_db_health / rag_search / get_hpa / get_deployment。
- 证据护栏 + 置信度阈值；降级回单次诊断。

### 9.2 目标

```
Orchestrator（诊断总控）
  ├── App Agent
  ├── DB Agent
  ├── Host/Docker Agent
  ├── Log Agent
  ├── Code Agent
  └── Security Agent
        ↕ Evidence Bus
        ↓
根因报告 + 修复方案 → Action Gateway
```

- Agent 不直接互调；统一读写 Evidence Bus。
- Finding 结构化：`{source, target, evidence, confidence, hypothesis, next_queries, risk}`。
- 深度诊断判定：≥2 条独立证据、能解释现象、有修复+回滚、置信度达标；否则输出“证据不足 + 补采清单”。
- 执行仍走 Action Gateway（权限/审批/审计/参数哈希）。

---

## 10. 统一审批与项目权限

### 10.1 审批

```
ApprovalFlow（流程模板，已有）
   ↑ 项目绑定 approval_flow_id（已有）

ApprovalRequest（目标：通用审批单）
  biz_type: db_change | k8s_change | vm_change | ticket | app_release | alert_repair
  biz_id / project_id / target_json / action / params_hash / risk
  status / flow_id / current_node / approvers / approved_by
```

执行分发：
- db_change → db_approval_service
- k8s_change → executor_client
- vm_change → host agent / SSH
- ticket → ticket_service
- app_release → release/Jenkins

### 10.2 项目权限

```
Project
  ├── ProjectClusterNS（已有）
  ├── ProjectDBConnection（已有）
  ├── ProjectHost（目标）
  └── ProjectApp/Env（目标）
```

统一判定：`(用户, 项目, 资源, 动作)`；角色 manager/operator/developer/viewer；动作 read/operate/manage。

### 10.3 工单

- 工单是业务入口；需要审批时创建 `ApprovalRequest(biz_type=ticket)`。
- 审批结果回写工单；工单关闭联动告警/审批。

---

## 11. 高可用 / 扩展 / 可观测

### 11.1 副本与状态

| 组件 | 副本 | 状态/约束 |
|---|---|---|
| gateway | 2 | 无状态 |
| api-server | 2 + HPA | 无状态；后台任务用 Redis 锁（部分循环仍需 leader 选举） |
| ai-service | 2 + HPA | 无状态 |
| k8s-executor | 1 | 有状态 watcher，多副本重复 watch |
| k8s-executor-logs | 1 | 日志流 |
| agent-tunnel | 1 | 内存连接表，Recreate + RWO CA 卷 |
| frontend | 2 | 无状态 |

### 11.2 扩展点

- 新运行时：agent runtime adapter + 平台资源模型。
- 新诊断 Agent：Orchestrator 注册 + Evidence Bus schema。
- 新业务审批：`biz_type` + handler。
- 新外部服务隧道：agent TCP 隧道 + 目标白名单。

### 11.3 可观测

- 指标：Prometheus（平台自身 `/metrics` + 集群指标）。
- 日志：ES / 容器日志 / `logs/*.log`。
- 追踪：`X-Trace-Id` 贯穿 gateway → api-server → executor/agent。
- 审计：哈希链 + 结构化字段。

---

## 12. 关键约束

1. **一服务一端口**：普通服务；`agent-tunnel` 是唯一必要例外（9095/9096 同进程）。
2. **api-server 可多副本**：`AGENT_GATEWAY_MODE=remote`；隧道连接表在 agent-tunnel。
3. **k8s-executor 单副本**：有状态 watcher；不配 HPA。
4. **agent-tunnel 单副本**：内存连接表 + RWO CA 卷。
5. **数据库迁移**：只由 alembic 管理；api-server 启动/迁移 Job 执行。
6. **新增依赖**：遵循环境原则，先请示；优先复用现有组件。
7. **网关路由清单**：新增后端路由后，gateway 60s 内自动刷新；否则重启 gateway。

---

## 13. 参考文档

- [`docs/VISION-AND-ROADMAP-2026-12-04.md`](VISION-AND-ROADMAP-2026-12-04.md) — 愿景/差距/路线图
- [`docs/ACCESS-CONTROL.md`](ACCESS-CONTROL.md) — 角色与资源级授权
- [`docs/DECISION-BOUNDARY.md`](DECISION-BOUNDARY.md) — 决策与审批边界
- [`docs/PROJECT-LEVEL-APPROVAL-REQUIREMENT.md`](PROJECT-LEVEL-APPROVAL-REQUIREMENT.md) — 项目级审批
- [`docs/DIAGNOSIS-CENTER.md`](DIAGNOSIS-CENTER.md) — 诊断中心
- [`docs/DEPLOYMENT.md`](DEPLOYMENT.md) — 部署/备份/恢复
- [`docs/ENCRYPTION.md`](ENCRYPTION.md) — 跨语言加密
- [`gateway/README.md`](../gateway/README.md) — 统一网关
