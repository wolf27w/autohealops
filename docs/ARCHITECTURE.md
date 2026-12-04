# AutoHealOps 架构与业务全景（单一文档）

> 本文是 AutoHealOps 的**单一事实源**：愿景、现状、差距、业务逻辑、最终架构、非功能设计、路线图、加固 Backlog 全部在一起。
> 状态标记：✅ 已实现 / 🟡 部分实现 / 🟠 目标设计
> 本文只做设计说明，不含实现。其他专题文档（部署/权限/加密等）在文末索引。

---

# 目录

1. 愿景与目标
2. 现状（as-is）
3. 差距分析
4. 业务逻辑
5. 最终架构（to-be）
6. 非功能设计
7. 演进路线
8. 架构加固 Backlog
9. 关键决策 / 待确认
10. 附录

---

# 1. 愿景与目标

## 1.1 一句话愿景

**一个平台**统一纳管 K8s / Docker / Swarm / 虚拟机 / 数据库 / 中间件 / Web / 日志 / 代码 / 安全；用**多个专业诊断 Agent 协同**，完成“环境、应用、数据库、代码、安全”的**深度诊断 + 自动闭环**。

## 1.2 老板的核心诉求

1. **深度诊断**：处理不了要诊断出原因，不能只给简单结论、不深挖。
2. **纳管扩展**：数据库、虚拟机、Docker、Docker Swarm、JAR 包。
3. **后续加入**：日志监控、数据库代码、安全。
4. **一个平台完成所有查看**。
5. **多 Agent 交互**：应用环境 Agent、数据库 Agent、代码 Agent、安全 Agent 相互交互。
6. **项目维度权限**：DB 审核、K8s/VM 管理都按项目划分。
7. **审批复用**：数据管理、工单管理、应用/环境管理复用同一套审批。
8. **一个 Agent**：创建时选虚拟机/Docker/Swarm/其他运行时，平台生成安装方式，自动接入。
9. **跨地域**：北京平台 + 上海集群/中间件/Jenkins/Web，通过通道接入。

## 1.3 业务边界

| 做 | 不做（当前阶段） |
|---|---|
| 多集群/多运行时纳管、诊断、审批、执行、审计 | 不做通用 CI/CD 平台（复用 Jenkins） |
| 复用 ES/Prometheus 做日志/指标 | 不自行存储全量日志/指标 |
| 平台内部工单 + 外部系统接入 | 不替代专业 ITSM |
| 安全扫描/风险建议 + 审批修复 | 不做完整 SOC/SIEM |

---

# 2. 现状（as-is）

## 2.1 服务拓扑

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

| 组件 | 技术 | 端口 | 职责 | 副本 |
|---|---|---|---|---|
| gateway | Go | 8000/9095 | 统一入口、路由、JWT 边缘鉴权、限流、agent TCP | 2 |
| api-server | FastAPI | 8080 | 控制面：业务/认证/RBAC/审批/审计/编排 | 2 + HPA |
| ai-service | FastAPI | 9000 | 模型/RAG/提示词/诊断 | 2 + HPA |
| k8s-executor | Go | 9090 | K8s 执行/watch/命令 | 1（watcher） |
| k8s-executor-logs | Go | 9099 | 日志流 | 1 |
| agent-tunnel | Python | 9095/9096 | agent 隧道接收 | 1（内存连接表） |
| frontend | React+nginx | 80 | UI 静态 | 2 |
| cluster-agent | Go | 出站 | 被管集群客户端 | 每集群 1 |

## 2.2 领域能力清单

| 领域 | 已实现 | 状态 |
|---|---|---|
| K8s 多集群 | 接入（kubeconfig/agent）、命名空间、工作负载、Service/Ingress/ConfigMap/Secret/PVC、HPA、YAML apply、重启/扩缩/回滚、exec、日志/事件、Web 终端、批量、资源治理、巡检 | ✅ |
| AI 诊断 | ReAct、工具注册表、多模型/降级、诊断中心、故障分类、RAG、Prompt、评估、Trace | ✅/🟡 |
| 自愈 | 告警合并/抑制、策略、决策、审批、执行、验证、回滚、知识沉淀 | ✅ |
| 数据库 | MySQL/PG/Oracle、慢 SQL、健康、诊断、SQL 终端、导出/导入、备份、DB 审核 | ✅/🟡 |
| 主机/VM | 主机/分组/凭据、SSH 终端、会话录制/回放、审计、agent 指标代采 | ✅/🟡 |
| 日志 | 日志源（ES）、查询、告警规则、实时日志、僵尸服务 | ✅/🟡 |
| 发布 | Jenkins 实例、服务↔Job、触发、状态/日志、回滚 | ✅ |
| 工单 | 内部工单、外部接入、告警转单、审批转单、手动建单、统计 | ✅/🟡 |
| 项目/权限 | 项目、集群+ns、DB、用户授权、角色 | ✅/🟡 |
| 监控/大屏 | Prometheus、仪表盘、大屏、统计、巡检、值班 | ✅ |
| 安全/审计 | JWT/RBAC、审计哈希链、Action Gateway、网关鉴权、内部令牌、gRPC 鉴权 | ✅/🟡 |

## 2.3 近期已完成的架构/安全改造（2026-12-04）

- 统一入口 `gateway`（Go）：80→8000，HTTP + agent TCP；逐条路由清单；JWT 边缘鉴权；限流；安全头。
- 一服务一端口：api-server remote（仅 8080）；executor 拆 grpc 9090 / logs 9099；agent-tunnel 独立 9095/9096。
- 内部令牌与 JWT 分离；executor/agent-tunnel gRPC 鉴权；MCP/批量/定时任务/审批越权收敛。
- K8S-01/02/03、DB-01/03、registry SSRF、审批参数哈希。
- 本地脚本切新拓扑（agent-tunnel 独立 + executor 双角色 + Go 网关 8000）。
- 环境标签补齐 UAT；`CLUSTER_ENV_TAG` 支持 in-cluster 自动接入。

---

# 3. 差距分析

| 愿景 | 现状 | 差距 |
|---|---|---|
| 多专业 Agent 协同 | 单 Agent ReAct + 工具 | 缺编排层、证据总线、专业 Agent 化 |
| 深度诊断 | 有证据护栏，受步数/时间限制 | 缺“证据充分性判定 + 根因报告 + 补采清单” |
| DB Agent | DB 诊断/慢 SQL/审核已有 | 未独立成 Agent，未参与协同 |
| VM/Docker/Swarm/JAR | 只有主机指标/SSH；无 Docker/Swarm/JAR 适配器 | 缺运行时适配层 + 应用模型 |
| 日志 Agent | 有日志源/查询 | 缺模式挖掘/异常聚类/跨域关联 |
| 代码 Agent | 只有 Jenkins 构建/发布 | 缺代码索引、堆栈→代码、变更关联 |
| 安全 Agent | 有 RBAC/审计/审批 | 无安全扫描/漏洞/配置/暴露面 Agent |
| 一个 Agent 接入 | agent 是 K8s 专用 | 缺 runtime_type 选择、安装模板、Docker/Swarm/Host adapter |
| 项目权限 | 集群+ns、DB 已有；Host/App 无 | 缺 ProjectHost、ProjectApp/Env；写操作审批未统一 |
| 审批复用 | ApprovalFlow + 项目绑定已有；DB/工单/计划各一套 | 缺统一 ApprovalRequest + biz_type + 分发 |
| 跨地域 ES/Jenkins/Web | agent 只支持固定 RPC | 缺通用 TCP/HTTP 隧道或外部隧道 |

---

# 4. 业务逻辑

## 4.1 角色与权限

| 角色 | 定位 | 值班 | 审批 | 修复 | 诊断 | 数据可见 |
|---|---|---|---|---|---|---|
| admin | 全量管理 | 兜底 | 兜底 | ✅ | ✅ | 全部 |
| project manager | 项目管理员 | 可选 | ✅ 项目内 | ✅ 项目内 | ✅ | 项目 |
| operator | 运维操作 | ✅ | ✅ | 授权范围 | ✅ | 授权范围 |
| developer | 开发排查 | ❌ | ❌ | ❌（默认） | ✅ 核心 | 授权范围 |
| viewer | 只读观察 | ❌ | ❌ | ❌ | ✅ 发起 | 授权范围 |

权限判定：

```
(用户, 项目, 资源, 动作) → 允许 / 拒绝
```

- 资源：集群+namespace、DB 连接、主机/VM、应用/环境、工单、审批。
- 动作：read / operate / manage。
- admin 隐式全量；项目成员按项目角色 + 资源 ACL；数据层行级过滤。

资源归属：

```
Project
  ├── ProjectClusterNS
  ├── ProjectDBConnection
  ├── ProjectHost
  └── ProjectAppEnv
```

## 4.2 业务域

集群管理、应用管理、数据库管理、主机/VM、Docker/Swarm、JAR 应用、日志、监控、AI 诊断、多 Agent 诊断、自愈、审批、工单、发布、项目/权限、安全、通知。

## 4.3 领域模型

```
Project ──1:n── Environment
Project ──1:n── ProjectClusterNS ──n:1── Cluster
Project ──1:n── ProjectDBConnection ──n:1── DBConnection
Project ──1:n── ProjectHost ──n:1── Host
Project ──1:n── ProjectAppEnv ──n:1── Application

Cluster ──1:n── Namespace
Host ──1:n── Application（docker/jar）
Swarm ──1:n── Application（swarm service）
Application ──n:1── RuntimeAdapter

Alert ──1:n── Diagnosis ──1:n── RepairPlan ──1:1── Approval ──1:n── Execution
Alert ──n:1── Ticket
Approval ──n:1── ApprovalFlow
Ticket ──n:1── Approval（可选）
AuditRecord ──trace_id── 全链路
AgentEndpoint ──runtime_type── k8s/docker/swarm/host
```

关键实体：

| 实体 | 关键字段 | 说明 |
|---|---|---|
| Project | id, name, approval_flow_id, notify_config_id | 权限/审批/通知单元 |
| Environment | id, project_id, name, env_tag | qa/uat/release/prod |
| Cluster | id, name, env_tag, source, kubeconfig | K8s 集群 |
| Host | id, name, address, project_id | VM/物理机 |
| DBConnection | id, name, db_type, source, project_id | DB 连接 |
| Application | id, project_id, name, runtime_type, target_json, health, log_path | 跨运行时应用 |
| AgentEndpoint | id, runtime_type, project_id, status, token, version, target_json | 统一 Agent 接入 |
| Alert | id, fault_type, severity, status, cluster_id, namespace | 告警 |
| Diagnosis | id, alert_id, root_cause, confidence, evidence | 诊断 |
| RepairPlan | id, alert_id, plan_json, risk_level, status | 修复计划 |
| Approval | id, biz_type, biz_id, project_id, flow_id, params_hash, status | 审批单 |
| ApprovalFlow | id, name, nodes, is_default | 流程模板 |
| Execution | id, plan_id, status, output | 执行记录 |
| Ticket | id, title, status, source, approval_id | 工单 |
| AuditRecord | trace_id, hash, previous_hash | 审计哈希链 |

## 4.4 状态机

**Alert**
```
pending → diagnosing → awaiting_approval → repairing → resolved
   ├→ ticketed
   ├→ manual_required
   └→ resolved
```

**Diagnosis**
```
running → completed
      ├→ insufficient_evidence
      └→ failed
```

**RepairPlan**
```
pending → executing → completed
                  ├→ failed
                  └→ rolled_back
```

**Approval**
```
pending → approved → executed
        ├→ rejected
        └→ timeout（按流程升级/加急）
```

**Ticket**
```
open → in_progress → resolved → closed
```

**Application**
```
running / stopped / degraded / unknown
```

## 4.5 核心业务流程

### 4.5.1 统一 Agent 接入

```
选择运行时（K8s/Docker/Swarm/VM）
  → 填目标信息
  → 平台生成安装命令/清单
  → agent 主动连平台（mTLS + token）
  → 平台登记 AgentEndpoint（runtime_type/project/env/status）
```

| 运行时 | 安装 | `AGENT_RUNTIME` | 能力 |
|---|---|---|---|
| K8s | install.yaml | `k8s` | 集群/工作负载/日志/exec |
| Docker | docker run + docker.sock | `docker` | 本机容器 |
| Swarm | manager service + socket | `swarm` | service/task/node |
| VM/JAR | systemd + 二进制 | `host` | systemd/进程/JAR |

### 4.5.2 告警 → 诊断 → 审批 → 执行 → 验证

```
告警
  → 合并/抑制/去重
  → Orchestrator 选择 Agent（App/DB/Host/Log/Code/Security）
  → 各 Agent 采集证据 → Evidence Bus
  → 根因 + 修复方案（证据链/风险/置信度）
  → 决策引擎（风险 × 时间策略）
  → 审批（单人/双人/多级，四眼）
  → Action Gateway（权限/审计/参数哈希）
  → 执行（K8s/Docker/Swarm/Host）
  → 验证（前后快照/健康检查）
  → 成功：resolve + 知识沉淀；失败：二次诊断/回滚/人工/工单
```

深度诊断判定：
1. 根因至少 2 条独立证据；
2. 能解释告警现象；
3. 有修复方案 + 回滚；
4. 置信度 ≥ 阈值（默认 0.6）；
5. 否则输出“证据不足 + 补采清单”。

### 4.5.3 数据库管理/审核

```
用户 → 项目/DB 权限
  → 读：只读事务 + SQL 守卫
  → 写/DDL：审核策略 → 审批 → 执行（参数哈希）
  → 导出：审批 → 一次性下载 token
```

规则：
- query 只能只读（拦 `WITH...DELETE`、`INTO OUTFILE`、`FOR UPDATE`）；
- `import/create_db/drop_db` 必须 `kind=ddl`；
- agent 接入的库凭据留在 agent（`db.json`）。

### 4.5.4 主机/VM

```
平台 → 项目/主机权限
  → 主机指标（agent hostagent 或直连）
  → SSH 终端（需网络可达）
  → 会话录制/回放/审计
  → JAR 应用：systemd 启停/日志/JVM 指标
```

### 4.5.5 Docker/Swarm/JAR

```
Docker：agent（docker.sock）→ 容器列表/启停/重启/日志/stats/exec
Swarm：agent（manager）→ service 列表/扩缩/更新镜像/回滚/节点
JAR：agent（host）→ systemd/进程 启停/重启/状态/日志/JVM
```

应用模型：
```
Application.runtime_type + target_json
  k8s:   {cluster_id, namespace, kind, name}
  docker:{host_id, container_name}
  swarm: {swarm_id, service_name}
  jar:   {host_id, unit_name | jar_path}
```

### 4.5.6 工单

```
告警 → 自动建单
审批 → 转单
手动 → 建单
工单需要审批 → Approval(biz_type=ticket)
审批结果 → 回写工单
工单关闭 → 联动告警/审批
```

### 4.5.7 发布/Jenkins

```
平台 → Jenkins 实例（HTTP）→ 触发构建 → 状态/阶段日志 → 回滚
```

- Jenkins 必须对平台网络可达；
- 发布可走统一审批（app_release）；
- 无 Jenkins 时可直接走 K8s apply/rollout。

### 4.5.8 项目/环境

```
项目 → 关联集群/namespace、DB、主机、应用
环境 → qa/uat/release/prod
权限 → 项目成员 + 资源 ACL
审批 → 项目绑定 approval_flow_id
通知 → 项目绑定 notify_config_id
```

### 4.5.9 跨地域（北京 ↔ 上海）

| 能力 | 方式 |
|---|---|
| K8s | agent 反向隧道 |
| DB | agent `QueryDatabaseByKey` |
| Prometheus（K8s 内） | agent 自动发现 |
| VM 指标 | agent hostagent |
| ES / Jenkins / Web / SSH | 专线/VPN 或反向代理/TCP 隧道 |

一条通道全接：给 agent 加**通用 TCP 隧道 + 目标白名单**，平台侧本地端口映射。

## 4.6 业务规则

### 风险与审批

| 风险 | 示例 | 审批 |
|---|---|---|
| low | 只读查询、看日志 | 无（权限校验） |
| medium | 重启 Pod、扩容 | 单人/项目流程 |
| high | 删除工作负载、改配置、DB 写 | 单人/双人（按策略） |
| critical | 删 namespace、删库、drain 节点、批量删除 | 双人 + 四眼 + 管理员 |

### 审批规则

- 四眼：`requested_by != approver`。
- 参数哈希：审批时记录，执行前重算；不一致拒绝。
- 超时升级：按节点提醒/升级；最后节点只加急，不判超时。
- 项目流程：项目绑定 `approval_flow_id`；未绑定走默认流程。
- 审计：创建/审批/执行/拒绝/超时全记录。

### 环境标签

- `qa` / `uat` / `release` / `prod`。
- 集群创建/Agent 接入时选择；in-cluster 用 `CLUSTER_ENV_TAG`。
- 告警/工单/仪表盘/风控按环境过滤。

### 执行安全

- 只读/写分离；写操作走 Action Gateway。
- K8s 命令白名单 + dry-run + 熔断 + 回滚。
- DB 只读事务 + SQL 守卫。
- exec 等价 RCE：高风险审批 + 审计 + 最小权限。
- Docker socket / Swarm manager / host systemd：目标白名单 + socket proxy + 审批。

### 数据保留

- 告警/诊断/执行/审计按保留期清理；审计不可篡改。
- 日志/指标复用外部 ES/Prometheus。

---

# 5. 最终架构（to-be）

## 5.1 分层

```
接入层    gateway（HTTP 8000 + agent TCP 9095）
控制面    api-server（认证/授权/审批/审计/编排）
诊断面    Orchestrator + App/DB/Host/Log/Code/Security Agent + Evidence Bus
执行面    k8s-executor / k8s-executor-logs / agent-tunnel / runtime adapters
数据面    MySQL / Redis / ES / Prometheus / Evidence Store
```

## 5.2 组件与端口

| 组件 | 技术 | 端口 | 职责 |
|---|---|---|---|
| gateway | Go | 8000/9095 | 统一入口、路由、鉴权、限流、agent TCP |
| api-server | FastAPI | 8080 | 控制面 |
| ai-service | FastAPI | 9000 | 模型/RAG/提示词 |
| k8s-executor | Go | 9090 | K8s 执行 |
| k8s-executor-logs | Go | 9099 | 日志流 |
| agent-tunnel | Python | 9095/9096 | agent 隧道 |
| frontend | React+nginx | 80 | UI |
| runtime adapters | Go | — | docker/swarm/host |
| cluster-agent | Go | 出站 | 被管集群客户端 |

## 5.3 多 Agent 诊断网

```
Orchestrator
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

- Agent 不直接互调，统一读写 Evidence Bus。
- Finding：`{source, target, evidence, confidence, hypothesis, next_queries, risk}`。
- 每起事件有预算（步数/时间/token）。
- 深度诊断判定见 4.5.2。

## 5.4 统一审批引擎

```
ApprovalFlow（模板）
  ↑ 项目绑定
ApprovalRequest（biz_type/biz_id/project_id/params_hash/risk）
  → 执行分发（db/k8s/vm/ticket/release）
```

## 5.5 多运行时 Agent

```
一个二进制 + AGENT_RUNTIME
  k8s / docker / swarm / host
```

- 建议一个实例管一种运行时；
- Docker/Swarm socket 做 API 白名单/代理；
- 证书绑定 cluster_id、吊销踢线。

## 5.6 统一网关

- 唯一入口；路由清单逐条匹配；
- JWT 边缘鉴权 + 限流 + 安全头；
- agent TCP 四层透传；
- `/internal/**` 不对外。

## 5.7 部署拓扑

- K8s：gateway 2、api-server 2+HPA、ai-service 2+HPA、executor 1、logs 1、agent-tunnel 1、frontend 2。
- Docker Compose：单机，只暴露 gateway 8000/9095。
- 本地：直进程，gateway 8000 + Vite 5173。
- 跨地域：agent 反向隧道；ES/Jenkins/Web 外部隧道。

## 5.8 数据架构

**MySQL 关键表**
- 集群/资源：`clusters`、`resource_snapshots`、`pod_metrics`、`k8s_events`
- 告警/自愈：`alerts`、`alert_policies`、`alert_silences`、`self_heal_rules`、`repair_plans`、`executions`
- 审批：`approvals`、`approval_flows`、`db_approval_policies`、`db_approval_requests`
- 工单：`tickets`、`ticket_comments`
- 项目/权限：`projects`、`project_cluster_ns`、`project_db_connections`、`project_hosts`、`project_app_env`、`user_cluster_permissions`、`user_db_connections`、`user_project_permissions`
- 数据库：`db_connections`、`slow_sql_*`
- 主机：`hosts`、`host_groups`、`host_credentials`、`host_sessions`、`host_audits`
- 日志：`log_sources`、`log_alert_rules`
- 发布：`jenkins_instances`、`release_mappings`、`release_builds`
- AI：`ai_model_configs`、`ai_call_logs`、`knowledge_entries`、`prompt_*`
- 审计：`audit_records`

**Redis**：分布式锁、仪表盘缓存、登录防爆破、会话/Token 黑名单、限流。

**ES/Prometheus**：外部日志/指标。

**Agent 侧**：`db.json`、`hosts.json`、SSH 私钥、CA 证书（不出集群）。

**Evidence Store（目标）**：`Finding` 结构化证据。

## 5.9 接口架构

| 接口 | 协议 | 说明 |
|---|---|---|
| `/api/v1/**` | HTTP/WS | 业务 API；WS 终端/日志/状态 |
| `/mcp` | HTTP | MCP Streamable HTTP |
| `9095` | TCP/mTLS | cluster-agent 隧道 |
| `8000` | HTTP | 统一入口 |
| executor 9090 | gRPC | `x-internal-token` |
| agent-tunnel 9096 | gRPC | `x-internal-token` |
| ai 9000 / logs 9099 | HTTP | 内网 |

响应：`{code, message, data}`；trace_id 贯穿。

## 5.10 安全架构

- **边缘**：JWT、限流、路由清单、安全头、隐藏 `/docs` `/metrics`。
- **身份/权限**：JWT、角色、项目 ACL、行级过滤。
- **服务间**：内部令牌、gRPC 鉴权、mTLS。
- **执行**：Action Gateway、审批、参数哈希、审计。
- **网络**：NetworkPolicy、ClusterIP。
- **密钥**：AES-256-GCM、K8s Secret、密钥分离、轮换。
- **规则**：读/写分离、四眼、最小权限。

## 5.11 四个闭环

**环境闭环**
```
检测 → 诊断（App/DB/Host/Log）→ 审批 → 执行 → 验证 → 沉淀
```

**数据库闭环**
```
采集 → 诊断（DB Agent）→ 审核/审批 → 执行 → 验证 → 沉淀
```

**代码闭环**
```
代码变更 → 构建 → 部署 → 告警 → Code Agent 关联变更/堆栈 → 修复
```

**安全闭环**
```
扫描 → Security Agent 风险评估 → 工单/审批 → 修复 → 复扫 → 关闭
```

---

# 6. 非功能设计

## 6.1 高可用

- gateway/frontend/api-server/ai-service 无状态多副本；
- executor 单副本（watcher）；agent-tunnel 单副本（内存连接表）；
- MySQL/Redis 需 HA 或备份演练；
- 网关路由清单去环（构建期 manifest）。

## 6.2 性能

- DB 索引/分区/归档；避免 N+1；
- RAG 引入向量索引；
- 网关限流共享桶；
- 大表分页/游标。

## 6.3 安全

- SSRF 全量 allowlist；
- 密钥轮换/KMS；
- LLM 数据脱敏；
- 供应链扫描/SBOM；
- 证书生命周期；
- exec 审批；
- 审计全覆盖。

## 6.4 可观测

- 指标：gateway/api-server/executor/agent-tunnel/agent 连接；
- 追踪：OpenTelemetry；
- 日志：ES + 平台日志；
- SLO + 自告警。

## 6.5 成本

- 每事件/项目 token 预算；
- 模型路由（便宜模型优先）；
- 诊断结果缓存/复用。

---

# 7. 演进路线

## P1：地基

- 统一 Agent 接入（runtime_type + 安装模板）
- Application 模型 + ProjectHost
- 统一审批引擎（ApprovalRequest + biz_type）
- 多 Agent 骨架 + Evidence Bus
- 深度诊断报告格式
- 项目权限（K8s/VM/DB 统一）

## P2：运行时扩展 + 日志/工单

- Docker 单机、Host/JAR、Swarm
- Log Agent
- 工单与审批双向打通
- 跨地域 ES/Jenkins/Web 隧道

## P3：代码/安全 + 跨域闭环

- Code Agent（仓库/构建/堆栈）
- Security Agent（SAST/SCA/镜像/配置/暴露面）
- 发布审批
- 代码变更 → 构建 → 部署 → 告警 → 安全风险

---

# 8. 架构加固 Backlog

> 只列目标/改动点/风险/验收，不含实现。

## 8.1 资源中心 / 应用中心 + 跨域时间线（P0）

**目标**：一个页面按项目/环境看所有资源；点任一对象看完整时间线。

**改动点**：`api/catalog.py`、`Application` 模型、`trace_service` 扩展、前端 `ResourceCenter`/`ApplicationCenter`/`TraceTimeline`、权限过滤。

**验收**：资源中心/应用中心/时间线可用；无权限不可见。

## 8.2 统一审批中心 + 权限感知 UI（P0）

**目标**：一套审批覆盖告警修复、DB、K8s/VM、工单、发布；前端按权限渲染。

**改动点**：`ApprovalRequest`、统一 `approval_engine`、执行分发、`ApprovalCenter`、PDP 能力集。

**验收**：一个收件箱；四眼；参数哈希；按钮按能力显示；旧单据兼容。

## 8.3 一致性与幂等（P0）

**目标**：重试/并发/崩溃不产生重复告警/工单/审批/执行。

**改动点**：唯一键/幂等键、条件更新、Redis 锁续期、outbox/DLQ、Action Gateway 幂等。

**验收**：重复上报/提交/审批/执行均幂等；崩溃可补发；压测无重复。

## 8.4 安全覆盖面（P0）

**目标**：补齐 SSRF/脱敏/密钥/供应链/证书/exec 审计。

**改动点**：URL allowlist、PII/secret redaction、密钥轮换/KMS、镜像/依赖扫描、证书绑定/吊销、exec 审批、审计覆盖。

**验收**：URL 白名单；脱敏测试；证书吊销踢线；exec 审批；审计哈希链通过。

## 8.5 可观测 / 测试 / 交付（P1）

**目标**：平台自身可观测、可测试、可回滚。

**改动点**：SLO/指标、OpenTelemetry、自告警、e2e/前端/契约测试、混沌/压测、镜像 digest/GitOps。

**验收**：SLO 看板；e2e 全绿；镜像可复现；混沌后自动恢复。

---

# 9. 关键决策 / 待确认

1. **审批单模型**：扩展现有 `approvals`（A）还是新建 `approval_requests`（B）？
2. **Agent 形态**：一个二进制多 adapter（`AGENT_RUNTIME`）是否确认？一个实例管一种运行时，还是允许一个实例多运行时？
3. **多 Agent 协议**：Orchestrator 中心调度（推荐）还是 Agent 点对点？
4. **跨地域隧道**：扩展 agent 做通用 TCP 隧道，还是先用 frp/专线？
5. **代码/安全工具链**：是否允许引入 SAST/SCA/镜像扫描工具？
6. **P1 优先级**：先做“统一 Agent + 应用模型”，还是先做“统一审批 + 项目权限”？

---

# 10. 附录

## 10.1 术语

| 术语 | 含义 |
|---|---|
| cluster-agent | 被管集群里的接入 agent（Go，隧道） |
| diagnosis-agent | 诊断角色（App/DB/Host/Log/Code/Security） |
| security-scanner | 安全扫描 agent |
| runtime adapter | 运行时适配器（k8s/docker/swarm/host） |
| Evidence Bus | 结构化证据总线 |
| Action Gateway | 变更执行统一闸门 |

## 10.2 关键接口

- 外部：`/api/v1/**`、`/mcp`、WS、agent 9095。
- 内部：executor 9090、agent-tunnel 9096、ai 9000、logs 9099。
- 路由清单：`/internal/routes`。
- 响应：`{code,message,data}`。

## 10.3 参考文档

- `docs/DEPLOYMENT.md` — 部署/备份/恢复
- `docs/ACCESS-CONTROL.md` — 角色与资源级授权
- `docs/DECISION-BOUNDARY.md` — 决策与审批边界
- `docs/PROJECT-LEVEL-APPROVAL-REQUIREMENT.md` — 项目级审批
- `docs/DIAGNOSIS-CENTER.md` — 诊断中心
- `docs/ENCRYPTION.md` — 跨语言加密
- `gateway/README.md` — 统一网关

---

*本文是单一事实源；实现状态以代码为准，后续变更需同步更新本文。*
