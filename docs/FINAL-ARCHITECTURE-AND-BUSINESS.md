# AutoHealOps 最终架构与业务逻辑（完整版）

> 本文是「最终架构 + 业务逻辑」的完整说明，纯设计文档，不含实现。
> 状态标记：✅ 已实现 / 🟡 部分实现 / 🟠 目标设计
> 相关文档：`docs/ARCHITECTURE.md`（系统架构）、`docs/VISION-AND-ROADMAP-2026-12-04.md`（愿景/路线图）、`docs/ARCHITECTURE-HARDENING-BACKLOG.md`（加固清单）。

---

# 第一部分：业务定位与目标

## 1.1 一句话定位

**一个平台**统一纳管 K8s / Docker / Swarm / 虚拟机 / 数据库 / 中间件 / Web / 日志 / 代码 / 安全；用**多个专业诊断 Agent 协同**，完成“环境、应用、数据库、代码、安全”的**深度诊断 + 自动闭环**。

## 1.2 业务目标

1. **统一入口**：一个平台完成查看、诊断、审批、执行、审计。
2. **统一纳管**：K8s、Docker、Swarm、VM、DB、中间件、Web。
3. **深度诊断**：不是一句话结论；要有证据链、根因、修复方案、风险。
4. **自动闭环**：能自动处理的自动处理；不能处理的转人工/工单。
5. **项目隔离**：资源按项目/环境划分权限。
6. **审批复用**：数据管理、K8s/VM 管理、工单、发布共用一套审批。
7. **多 Agent 协同**：应用/DB/主机/日志/代码/安全 Agent 互相提供证据。
8. **一个 Agent 接入**：创建时选运行时，平台自动生成安装方式。

## 1.3 业务边界

| 做 | 不做（当前阶段） |
|---|---|
| 多集群/多运行时纳管、诊断、审批、执行、审计 | 不做通用 CI/CD 平台（复用 Jenkins） |
| 复用现有 ES/Prometheus 做日志/指标 | 不自行存储全量日志/指标 |
| 平台内部工单 + 外部系统接入 | 不替代专业 ITSM |
| 安全扫描/风险建议 + 审批修复 | 不做完整 SOC/SIEM |

---

# 第二部分：业务角色与权限

## 2.1 角色

| 角色 | 定位 | 值班 | 审批 | 修复操作 | 诊断 | 数据可见 |
|---|---|---|---|---|---|---|
| **admin** | 全量管理 | 兜底 | 兜底 | ✅ | ✅ | 全部 |
| **project manager** | 项目管理员 | 可选 | ✅ 项目内 | ✅ 项目内 | ✅ | 项目 |
| **operator** | 运维操作 | ✅ | ✅ | 授权范围 | ✅ | 授权范围 |
| **developer** | 开发排查 | ❌ | ❌ | ❌（默认） | ✅ 核心 | 授权范围 |
| **viewer** | 只读观察 | ❌ | ❌ | ❌ | ✅ 发起 | 授权范围 |

## 2.2 权限模型

统一判定：

```
(用户, 项目, 资源, 动作) → 允许 / 拒绝
```

- **资源**：集群+namespace、数据库连接、主机/VM、应用/环境、工单、审批单。
- **动作**：`read` / `operate` / `manage`。
- **admin**：隐式全量。
- **项目成员**：按项目角色 + 资源 ACL。
- **数据层**：统一行级过滤（`project_id IN 用户可见项目`），不靠每个路由自觉。

## 2.3 资源归属

```
Project
  ├── ProjectClusterNS   项目 ↔ 集群 + namespace
  ├── ProjectDBConnection 项目 ↔ 数据库连接
  ├── ProjectHost        项目 ↔ 主机/VM
  └── ProjectAppEnv      项目 ↔ 应用/环境
```

---

# 第三部分：业务域与能力蓝图

| 业务域 | 能力 | 状态 |
|---|---|---|
| **集群管理** | 多 K8s 集群接入（kubeconfig/agent）、命名空间、工作负载、Service/Ingress/ConfigMap/Secret/PVC、HPA、YAML apply、重启/扩缩/回滚、exec、日志/事件、Web 终端、批量、资源治理、巡检 | ✅ |
| **应用管理** | 应用模型（K8s/Docker/Swarm/JAR）、健康、日志、配置、依赖、启停/发布/回滚 | 🟠 |
| **数据库管理** | MySQL/PG/Oracle 接入、慢 SQL、健康、诊断、SQL 终端、导出/导入、备份、审核（query/write/ddl/export） | ✅/🟡 |
| **主机/VM** | 主机/分组/凭据、SSH 终端、会话录制/回放、审计、agent 指标代采 | ✅/🟡 |
| **Docker/Swarm** | 单机容器管理、Swarm service/task/node 管理、日志/stats/exec | 🟠 |
| **JAR 应用** | systemd/进程管理、JVM 指标、日志、启停/重启 | 🟠 |
| **日志** | 日志源（ES）、查询、告警规则、实时日志、僵尸服务 | ✅/🟡 |
| **监控** | Prometheus 查询、仪表盘、大屏、统计、资源治理、巡检报告、值班 | ✅ |
| **AI 诊断** | ReAct + 工具、多模型、RAG、Prompt、评估、Trace | ✅/🟡 |
| **多 Agent 诊断** | Orchestrator + App/DB/Host/Log/Code/Security Agent + Evidence Bus | 🟠 |
| **自愈** | 告警采集/合并/抑制、策略、决策、审批、执行、验证、回滚、知识沉淀 | ✅ |
| **审批** | ApprovalFlow 模板、项目绑定、单人/双人/多级、超时升级、参数哈希 | ✅/🟡 |
| **工单** | 内部工单、外部接入、告警转单、审批转单、手动建单、统计 | ✅/🟡 |
| **发布** | Jenkins 实例、服务↔Job、触发、状态/日志、回滚 | ✅ |
| **项目/权限** | 项目、集群/ns、DB、用户授权、角色 | ✅/🟡 |
| **安全** | JWT/RBAC、审计哈希链、Action Gateway、网关鉴权/限流、内部令牌、gRPC 鉴权 | ✅/🟡 |
| **通知** | 钉钉/企微/飞书、告警/审批/工单通知、项目群 | ✅ |

---

# 第四部分：领域模型

## 4.1 核心实体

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
Alert ──n:1── Ticket（告警转单）
Approval ──n:1── ApprovalFlow
Ticket ──n:1── Approval（可选）
AuditRecord ──trace_id── 全链路
AgentEndpoint ──runtime_type── k8s/docker/swarm/host
```

## 4.2 实体说明

| 实体 | 关键字段 | 说明 |
|---|---|---|
| **Project** | id, name, approval_flow_id, notify_config_id | 权限/审批/通知的归属单元 |
| **Environment** | id, project_id, name, env_tag | qa/uat/release/prod |
| **Cluster** | id, name, env_tag, source, kubeconfig | K8s 集群 |
| **Host** | id, name, address, project_id | VM/物理机 |
| **DBConnection** | id, name, db_type, source, project_id | 数据库连接 |
| **Application** | id, project_id, name, runtime_type, target_json, health, log_path | 跨运行时应用 |
| **AgentEndpoint** | id, runtime_type, project_id, status, token, version, target_json | 统一 Agent 接入 |
| **Alert** | id, fault_type, severity, status, cluster_id, namespace | 告警 |
| **Diagnosis** | id, alert_id, root_cause, confidence, evidence | 诊断 |
| **RepairPlan** | id, alert_id, plan_json, risk_level, status | 修复计划 |
| **Approval** | id, biz_type, biz_id, project_id, flow_id, params_hash, status | 审批单 |
| **ApprovalFlow** | id, name, nodes, is_default | 流程模板 |
| **Execution** | id, plan_id, status, output | 执行记录 |
| **Ticket** | id, title, status, source, approval_id | 工单 |
| **AuditRecord** | trace_id, hash, previous_hash | 审计哈希链 |

## 4.3 状态机

### Alert
```
pending → diagnosing → awaiting_approval → repairing → resolved
   ├→ ticketed（转工单）
   ├→ manual_required（需人工）
   └→ resolved（自愈/人工）
```

### Diagnosis
```
running → completed
      ├→ insufficient_evidence（证据不足，输出补采清单）
      └→ failed
```

### RepairPlan
```
pending → executing → completed
                  ├→ failed
                  └→ rolled_back
```

### Approval
```
pending → approved → executed
        ├→ rejected
        └→ timeout（按流程升级/加急）
```

### Ticket
```
open → in_progress → resolved → closed
```

### Application
```
running / stopped / degraded / unknown
```

---

# 第五部分：核心业务流程

## 5.1 接入流程（统一 Agent）

```
用户在平台选择运行时
  → K8s / Docker / Swarm / VM(host)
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

## 5.2 告警 → 诊断 → 审批 → 执行 → 验证

```
K8s/DB/日志/主机 告警
  → 告警合并/抑制/去重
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

**深度诊断判定**（必须满足才结束）：
1. 根因至少 2 条独立证据；
2. 能解释告警现象；
3. 有可执行修复方案 + 回滚；
4. 置信度 ≥ 阈值（默认 0.6）；
5. 否则输出“证据不足 + 补采清单”，不是简单结论。

## 5.3 数据库管理/审核

```
用户 → 项目/DB 权限校验
  → 读：只读事务 + SQL 守卫
  → 写/DDL：审核策略 → 审批 → 执行（参数哈希）
  → 导出：审批 → 一次性下载 token
```

规则：
- query 只能只读（`WITH...DELETE`、`INTO OUTFILE`、`FOR UPDATE` 拦截）；
- `import/create_db/drop_db` 必须走 `kind=ddl`；
- agent 接入的库凭据留在 agent（`db.json`），平台不持有。

## 5.4 主机/VM 管理

```
平台 → 项目/主机权限
  → 主机指标（agent hostagent 或直连）
  → SSH 终端（需要网络可达）
  → 会话录制/回放/审计
  → JAR 应用：systemd 启停/日志/JVM 指标
```

## 5.5 Docker/Swarm/JAR 应用管理

```
Docker：
  agent（docker.sock）→ 容器列表/启停/重启/日志/stats/exec

Swarm：
  agent（manager）→ service 列表/扩缩/更新镜像/回滚/节点

JAR：
  agent（host）→ systemd/进程 启停/重启/状态/日志/JVM
```

应用模型统一：
```
Application.runtime_type + target_json
  k8s:   {cluster_id, namespace, kind, name}
  docker:{host_id, container_name}
  swarm: {swarm_id, service_name}
  jar:   {host_id, unit_name | jar_path}
```

## 5.6 工单

```
告警 → 自动建单（平台解决不了）
审批 → 转单（需要别的团队）
手动 → 建单
工单需要审批 → Approval(biz_type=ticket)
审批结果 → 回写工单
工单关闭 → 联动告警/审批
```

## 5.7 发布/Jenkins

```
平台 → Jenkins 实例（HTTP）
  → 触发构建 → 状态/阶段日志 → 回滚
```

- Jenkins 必须对平台网络可达；
- 发布动作可走统一审批（app_release）；
- 无 Jenkins 时可直接走 K8s apply/rollout。

## 5.8 项目/环境

```
项目 → 关联集群/namespace、DB、主机、应用
环境 → qa/uat/release/prod（env_tag）
权限 → 项目成员 + 资源 ACL
审批 → 项目绑定 approval_flow_id
通知 → 项目绑定 notify_config_id
```

## 5.9 跨地域（北京 ↔ 上海）

| 能力 | 方式 |
|---|---|
| K8s | agent 反向隧道 |
| DB | agent `QueryDatabaseByKey` |
| Prometheus（K8s 内） | agent 自动发现 |
| VM 指标 | agent hostagent |
| ES / Jenkins / Web / SSH | 专线/VPN 或反向代理/TCP 隧道 |

若要一条通道全接：给 agent 加**通用 TCP 隧道 + 目标白名单**，平台侧本地端口映射。

---

# 第六部分：业务规则

## 6.1 风险与审批

| 风险 | 示例 | 审批 |
|---|---|---|
| low | 只读查询、查看日志 | 无（权限校验） |
| medium | 重启 Pod、扩容 | 单人/项目流程 |
| high | 删除工作负载、改配置、DB 写 | 单人/双人（按策略） |
| critical | 删 namespace、删库、drain 节点、批量删除 | 双人 + 四眼 + 管理员 |

## 6.2 审批规则

- **四眼**：`requested_by != approver`。
- **参数哈希**：审批时记录 `params_hash`，执行前重算；不一致拒绝。
- **超时升级**：按流程节点提醒/升级；最后一节点只加急，不判超时。
- **项目流程**：项目绑定 `approval_flow_id`；未绑定走默认流程。
- **审计**：创建/审批/执行/拒绝/超时全部记录。

## 6.3 环境标签

- `qa` / `uat` / `release` / `prod`。
- 集群创建/Agent 接入时选择；in-cluster 自动接入用 `CLUSTER_ENV_TAG`。
- 告警/工单/仪表盘/风控按环境维度过滤。

## 6.4 执行安全

- 只读/写分离；写操作走 Action Gateway。
- K8s 命令白名单 + dry-run + 熔断 + 回滚。
- DB 只读事务 + SQL 守卫。
- exec 等价 RCE：高风险动作审批 + 审计 + 最小权限。
- Docker socket / Swarm manager / host systemd：目标白名单 + socket proxy + 审批。

## 6.5 数据保留

- 告警/诊断/执行/审计按保留期清理；审计不可篡改。
- 日志/指标复用外部 ES/Prometheus，平台不长期存储。

---

# 第七部分：最终系统架构

## 7.1 分层

```
接入层    gateway（HTTP 8000 + agent TCP 9095）
控制面    api-server（认证/授权/审批/审计/编排）
诊断面    Orchestrator + App/DB/Host/Log/Code/Security Agent + Evidence Bus
执行面    k8s-executor / k8s-executor-logs / agent-tunnel / runtime adapters
数据面    MySQL / Redis / ES / Prometheus / Evidence Store
```

## 7.2 组件与端口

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

## 7.3 多 Agent 诊断网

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
- 每起事件有预算（步数/时间/token），防止成本和延迟失控。

## 7.4 统一审批引擎

```
ApprovalFlow（模板）
  ↑ 项目绑定
ApprovalRequest（biz_type/biz_id/project_id/params_hash/risk）
  → 执行分发（db/k8s/vm/ticket/release）
```

## 7.5 多运行时 Agent

```
一个二进制 + AGENT_RUNTIME
  k8s / docker / swarm / host
```

- 建议一个实例管一种运行时；
- Docker/Swarm 的 socket 做 API 白名单/代理；
- 证书绑定 cluster_id、吊销踢线。

## 7.6 网关

- 唯一入口；路由清单逐条匹配；
- JWT 边缘鉴权 + 限流 + 安全头；
- agent TCP 四层透传；
- `/internal/**` 不对外。

## 7.7 部署拓扑

- K8s：gateway 2、api-server 2+HPA、ai-service 2+HPA、executor 1、logs 1、agent-tunnel 1、frontend 2。
- Docker Compose：单机，只暴露 gateway 8000/9095。
- 本地：直进程，gateway 8000 + Vite 5173。
- 跨地域：agent 反向隧道；ES/Jenkins/Web 外部隧道。

---

# 第八部分：四个闭环

## 8.1 环境闭环

```
检测（K8s/DB/主机/日志）→ 诊断（App/DB/Host/Log Agent）
  → 审批 → 执行（K8s/Docker/Swarm/Host）→ 验证 → 知识沉淀
```

## 8.2 数据库闭环

```
采集（慢 SQL/健康/指标）→ 诊断（DB Agent）
  → 审核/审批 → 执行（只读/写/DDL）→ 验证 → 沉淀
```

## 8.3 代码闭环

```
代码变更 → 构建（Jenkins）→ 部署 → 告警
  → Code Agent 关联变更/堆栈 → 根因 → 修复
```

## 8.4 安全闭环

```
扫描（SAST/SCA/镜像/配置/暴露面）→ Security Agent 风险评估
  → 工单/审批 → 修复 → 复扫 → 关闭
```

## 8.5 工单闭环

```
告警/审批/手动 → 工单 → 处理/审批 → 执行 → 关闭
  → 告警/审批联动收敛
```

---

# 第九部分：非功能设计

## 9.1 高可用

- gateway/frontend/api-server/ai-service 无状态多副本；
- executor 单副本（watcher）；agent-tunnel 单副本（内存连接表）；
- MySQL/Redis 需 HA 或备份演练；
- 网关路由清单去环（构建期 manifest）。

## 9.2 性能

- DB 索引/分区/归档；避免 N+1；
- RAG 引入向量索引；
- 网关限流共享桶；
- 大表分页/游标。

## 9.3 安全

- SSRF 全量 allowlist；
- 密钥轮换/KMS；
- LLM 数据脱敏；
- 供应链扫描/SBOM；
- 证书生命周期；
- exec 审批；
- 审计全覆盖。

## 9.4 可观测

- 指标：gateway/api-server/executor/agent-tunnel/agent 连接；
- 追踪：OpenTelemetry；
- 日志：ES + 平台日志；
- SLO + 自告警。

## 9.5 成本

- 每事件/项目 token 预算；
- 模型路由（便宜模型优先）；
- 诊断结果缓存/复用。

---

# 第十部分：演进路线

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

> 加固项见 `docs/ARCHITECTURE-HARDENING-BACKLOG.md`。

---

# 第十一部分：附录

## 11.1 术语

| 术语 | 含义 |
|---|---|
| cluster-agent | 被管集群里的接入 agent（Go，隧道） |
| diagnosis-agent | 诊断角色（App/DB/Host/Log/Code/Security） |
| security-scanner | 安全扫描 agent |
| runtime adapter | 运行时适配器（k8s/docker/swarm/host） |
| Evidence Bus | 结构化证据总线 |
| Action Gateway | 变更执行统一闸门 |

## 11.2 关键表

`projects`、`project_cluster_ns`、`project_db_connections`、`project_hosts`、`project_app_env`、`clusters`、`hosts`、`db_connections`、`applications`、`alerts`、`diagnoses`、`repair_plans`、`approvals`、`approval_flows`、`tickets`、`audit_records`、`agent_endpoints`。

## 11.3 关键接口

- 外部：`/api/v1/**`、`/mcp`、WS、agent 9095。
- 内部：executor 9090、agent-tunnel 9096、ai 9000、logs 9099。
- 路由清单：`/internal/routes`。
- 响应：`{code,message,data}`。

## 11.4 状态机汇总

见第 4.3 节。

---

*本文是最终架构与业务逻辑的基线文档；实现状态以代码为准，后续变更需同步更新本文。*
