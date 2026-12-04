# AutoHealOps 愿景与现状对齐（2026-12-04）

> 本文是「老板构想 + 现有功能 + 差距 + 目标架构 + 路线图」的单一事实源。
> 目的：避免后续开发各做各的，所有新功能都对照本文的“目标架构”和“分阶段路线图”落地。

---

## 1. 一句话愿景

**一个平台**统一纳管 K8s / Docker / Swarm / 虚拟机 / 数据库 / 中间件 / Web / 日志 / 代码 / 安全；用**多个专业诊断 Agent 协同**，完成“环境、应用、数据库、代码、安全”的**深度诊断 + 自动闭环**。

不是“一个 AI 给一句结论”，而是：
- 多 Agent 各查各的证据
- 证据汇总后给根因
- 能自动处理的自动处理
- 处理不了的给出根因、证据链、下一步和人工方案

---

## 2. 老板的核心诉求（原话归纳）

1. **深度诊断**：Agent 诊断并自动处理；处理不了要诊断出原因，不能只给一个简单问题、不深挖。
2. **纳管范围扩展**：数据库、虚拟机、Docker 部署的服务、Docker Swarm、JAR 包。
3. **后续加入**：日志监控、数据库代码、安全。
4. **一个平台完成所有查看**。
5. **多 Agent 交互**：应用环境 Agent、数据库 Agent、代码 Agent、安全 Agent 相互交互，实现环境/代码/安全的自动完整闭环。
6. **项目维度权限**：数据库审核、K8s/VM 管理都按项目划分权限。
7. **审批流程复用**：数据管理、工单管理、应用/环境管理复用同一套审批流程。
8. **一个 Agent**：创建时选择虚拟机 / Docker / Swarm / 其他运行时，平台自动生成接入方式，Agent 自动连回平台。
9. **跨地域**：北京平台 + 上海集群/中间件/Jenkins/Web，通过通道接入，不要每个服务单独打洞。

---

## 3. 现状：已经实现的能力

### 3.1 平台服务拓扑（当前）

```
浏览器 ──8000(HTTP)──▶ gateway（Go 网关）
                         ├── /api/v1/**、/mcp ──▶ api-server:8080
                         │                              ├── ai-service:9000
                         │                              ├── k8s-executor:9090
                         │                              ├── k8s-executor-logs:9099
                         │                              └── agent-tunnel:9096
                         └── / ──▶ frontend:80（静态）

被管集群 agent ──9095(TCP/mTLS)──▶ gateway ──TCP 透传──▶ agent-tunnel:9095
```

- `gateway`：Go 网关，路由转发 + JWT 边缘鉴权 + 限流 + 安全头 + X-Trace-Id + 逐条路由清单（拉取 api-server `/internal/routes`，503 条）。
- `api-server`：控制面，业务 API/认证/RBAC/审批/审计。
- `ai-service`：AI 诊断/方案/RAG/多模型。
- `k8s-executor`：K8s 执行器（gRPC）。
- `k8s-executor-logs`：日志流（单端口拆分实例）。
- `agent-tunnel`：平台侧 agent 隧道接收（9095/9096 同进程）。

### 3.2 领域能力清单

| 领域 | 已实现能力 | 关键落点 |
|---|---|---|
| **K8s 多集群** | 多集群接入（kubeconfig/agent）、集群列表/健康、命名空间、Pod/Deployment/StatefulSet/DaemonSet/CronJob、Service/Ingress/ConfigMap/Secret/PVC、HPA、YAML 查看/apply、重启/扩缩/回滚、exec、日志/事件、Web 终端、批量操作、资源治理、巡检 | `api/clusters.py`、`api/resources.py`、`api/terminal.py`、`api/logs.py`、`k8s-executor/**` |
| **AI 诊断** | ReAct 循环、工具注册表（exec_in_pod/describe_pod/search_logs/get_pod_metrics/query_db_health/rag_search/get_hpa/get_deployment）、多模型适配/降级、诊断中心、故障分类、知识库 RAG、Prompt 模板/版本、评估、Trace | `ai-service/**`、`api/diagnostic.py`、`api/fault_diagnosis.py`、`services/tool_registry.py` |
| **自愈闭环** | 告警采集/合并/抑制、告警策略、自愈规则、决策引擎、审批流、IM 通知、修复计划、执行、验证、回滚、知识沉淀 | `api/alerts.py`、`api/self_heal_rules.py`、`services/approval_service.py`、`services/decision_engine.py` |
| **数据库** | MySQL/PG/Oracle 连接、慢 SQL、健康、诊断、SQL 终端、导出/导入、备份、数据库审核（query/write/ddl/export 策略）、执行计划 | `api/db_connections.py`、`api/db_diagnosis.py`、`api/db_approvals.py`、`services/dialects/**` |
| **主机/VM** | 主机/分组/凭据、SSH Web 终端、会话录制/回放、主机审计、agent 侧 hostagent 指标代采 | `api/hosts.py`、`api/host_terminal.py`、`api/host_sessions.py`、`k8s-executor/internal/hostagent` |
| **日志** | 日志源（ES）管理、日志查询、日志告警规则、工作负载日志、实时日志 WS、僵尸服务检测 | `api/log_sources.py`、`api/logs.py`、`api/log_alert_rules.py`、`api/zombie.py` |
| **发布/Jenkins** | Jenkins 实例、服务↔Job 映射、触发构建、构建状态/阶段/日志、回滚 | `api/release.py`、`services/jenkins_client.py` |
| **工单** | 平台内部工单、外部系统接入（token）、告警转单、审批转单、手动建单、工单统计 | `api/tickets.py`、`services/ticket_service.py` |
| **项目/权限** | 项目、项目↔集群+namespace、项目↔数据库连接、用户资源授权、admin/operator/viewer/developer | `api/projects.py`、`api/permissions.py`、`services/user_permission_service.py` |
| **监控/大屏** | Prometheus 查询、仪表盘、大屏、统计、资源治理、巡检报告、报告计划、值班 | `api/monitoring.py`、`api/stats.py`、`api/screens.py`、`api/inspections.py` |
| **安全/审计** | JWT/RBAC、审计哈希链、审批、Action Gateway、网关鉴权/限流、内部令牌、gRPC 鉴权 | `core/security.py`、`services/audit_service.py`、`services/action_gateway.py`、`gateway/**` |

### 3.3 近期已完成的架构/安全改造（2026-12-04）

- 新增统一入口 `gateway`（Go）：80→8000，HTTP + agent TCP；逐条路由清单；JWT 边缘鉴权；限流；安全头。
- 一服务一端口：api-server remote（仅 8080）；executor 拆 grpc 9090 / logs 9099；agent-tunnel 独立 9095/9096。
- 内部令牌与 JWT 分离；executor/agent-tunnel gRPC 鉴权；MCP/批量/定时任务/审批加签/转办越权收敛。
- K8S-01/02/03、DB-01/03、registry SSRF、审批参数哈希。
- 本地启动脚本切到新拓扑（agent-tunnel 独立 + executor 双角色 + Go 网关 8000）。
- 环境标签补齐 UAT（集群/Agent/批量/告警/风控）；`CLUSTER_ENV_TAG` 支持 in-cluster 自动接入。

---

## 4. 愿景 vs 现状：差距

| 愿景 | 现状 | 差距 |
|---|---|---|
| 多专业 Agent 协同诊断（应用/DB/代码/安全） | 单 Agent ReAct + 工具 | 缺编排层、证据总线、专业 Agent 化 |
| 深度诊断，不能只给简单答案 | 有证据护栏，但受步数/时间预算限制 | 缺“证据充分性判定 + 根因报告格式 + 补采清单” |
| 数据库 Agent | DB 诊断/慢 SQL/审核已有 | 未独立成 Agent，未参与多 Agent 协同 |
| VM/Docker/Swarm/JAR 管理 | 只有主机指标/SSH 终端；无 Docker/Swarm/JAR 适配器 | 缺运行时适配层 + 应用模型 |
| 日志 Agent | 有日志源/查询 | 缺日志模式挖掘/异常聚类/跨域关联 |
| 代码 Agent | 只有 Jenkins 构建/发布 | 缺代码索引、堆栈→代码、变更关联 |
| 安全 Agent | 平台有 RBAC/审计/审批 | 平台内无安全扫描/漏洞/配置/暴露面 Agent |
| 统一一个 Agent 接入 | agent 是 K8s 专用 | 缺 runtime_type 选择、安装模板、Docker/Swarm/Host adapter |
| 项目维度权限 | 集群+ns、DB 已有；Host/App 无 | 缺 ProjectHost、ProjectApp/Env；K8s/VM 写操作审批未统一 |
| 审批流程复用 | ApprovalFlow 模板 + 项目绑定已有；但 DB 审批/工单/计划各一套 | 缺统一 ApprovalRequest + biz_type + 执行分发 |
| 跨地域接入 ES/Jenkins/Web | agent 只支持固定 RPC | 缺通用 TCP/HTTP 隧道或独立隧道方案 |

---

## 5. 目标架构

### 5.1 分层

```
接入层    gateway（HTTP + agent TCP）
控制面    api-server（认证/授权/审批/审计/编排）
诊断面    Orchestrator + 专业诊断 Agent + Evidence Bus
执行面    agent runtime adapters（k8s / docker / swarm / host）+ k8s-executor
数据面    MySQL / Redis / ES / Prometheus
```

### 5.2 多 Agent 诊断网

```
告警/事件
   │
   ▼
Orchestrator（诊断总控）
   ├── App Agent（K8s/容器/应用）
   ├── DB Agent（MySQL/PG/Oracle）
   ├── Host/Docker Agent（VM/宿主机/容器运行时）
   ├── Log Agent（ES/Loki/日志模式）
   ├── Code Agent（仓库/构建/堆栈→代码/变更）
   └── Security Agent（CVE/SAST/配置/暴露面）
        │
        ▼
Evidence Bus（结构化证据总线）
   - 每条证据：来源/时间/查询/结果/置信度/trace_id
   - Agent 不直接互调，统一读写证据
        │
        ▼
根因报告 + 修复方案（证据链/风险/置信度）
        │
        ▼
Action Gateway（权限/审批/审计/参数哈希）
        │
        ▼
执行 → 验证 → 知识库沉淀
```

**深度诊断判定（必须满足才结束）：**
1. 根因有至少 2 条独立证据；
2. 能解释告警现象；
3. 有可执行修复方案 + 回滚；
4. 置信度 ≥ 阈值；
5. 达不到 → 输出“证据不足 + 补采清单”，不是一句简单结论。

### 5.3 统一 Agent 接入（一个二进制）

```
平台「接入 Agent」向导
  1. 选择运行时：K8s / Docker / Swarm / VM(host)
  2. 填目标信息
  3. 平台生成安装命令/清单
  4. agent 主动连平台（mTLS + token）
```

| 运行时 | 安装 | `AGENT_RUNTIME` | 能力 |
|---|---|---|---|
| K8s | install.yaml | `k8s` | 现有 K8s 能力 |
| Docker | docker run + docker.sock | `docker` | 本机容器管理 |
| Swarm | manager 上的 service + socket | `swarm` | 整个 Swarm 管理 |
| VM/JAR | systemd + 二进制 | `host` | systemd/进程/JAR/主机指标 |

同一个二进制，运行时适配器不同；建议“一个 agent 实例管一种运行时”，避免权限边界混杂。

### 5.4 统一审批引擎

```
ApprovalFlow（流程模板，已有）
   ↑ 项目绑定 approval_flow_id（已有）

ApprovalRequest（通用审批单，目标）
   - biz_type: db_change | k8s_change | vm_change | ticket | app_release | alert_repair
   - biz_id / project_id / target_json
   - action / params_hash / risk
   - status / flow_id / current_node / approvers / approved_by

执行分发
   db_change   → db_approval_service
   k8s_change  → executor_client
   vm_change   → host agent / SSH
   ticket      → ticket_service
   app_release → release / Jenkins
```

原则：
- 流程模板只一套；
- 审批单只一套；
- 参数哈希绑定（审批后改参数直接拒绝）；
- 四眼原则（申请≠审批）；
- 所有状态变更有审计。

### 5.5 项目权限模型

```
Project
  ├── ProjectClusterNS   （已有：项目 ↔ 集群 + namespace）
  ├── ProjectDBConnection（已有：项目 ↔ 数据库连接）
  ├── ProjectHost        （目标：项目 ↔ 主机/VM）
  └── ProjectApp/Env     （目标：项目 ↔ 应用/环境）
```

统一判定：`(用户, 项目, 资源, 动作) → 允许/拒绝`。
角色：manager / operator / developer / viewer；动作：read / operate / manage。

### 5.6 应用模型（跨运行时）

```
Application
  id, project_id, name, env
  runtime_type: k8s | docker | swarm | jar
  target_json:
    k8s:   {cluster_id, namespace, kind, name}
    docker:{host_id, container_name}
    swarm: {swarm_id, service_name}
    jar:   {host_id, unit_name | jar_path}
  health_check, log_path, config, dependencies
```

管理口径：
- **VM/主机层** = 基础设施（CPU/内存/磁盘/网络/OS/Docker 运行时）。
- **应用层** = 业务单元（JAR/容器/Swarm service/K8s workload）。
- 用户日常操作在“应用”层；VM 是底座。

### 5.7 JAR 管理口径

- 首选 **systemd**：一个 JAR 一个 unit，agent 执行 `systemctl`，日志走 journald。
- 无 systemd：supervisord 或 agent 托管进程（pidfile + 启动脚本），**不直接管裸 PID**。
- 应用模型存：`jar_path`、`java_opts`、`start_command`、`work_dir`、`health_url`、`log_path`、`port`。
- JVM 指标：JMX exporter / jattach，agent 采集。

---

## 6. 分阶段路线图

### P1：地基（建议优先）

1. **统一 Agent 接入**
   - `AgentEndpoint`（runtime_type/status/token/version/target_json）
   - 接入向导：K8s / Docker / VM(host)
   - 安装命令模板
   - agent 增加 `--runtime docker` / `--runtime host`
2. **Application 模型 + ProjectHost**
   - 应用中心（按项目/环境）
   - 主机项目归属
3. **统一审批引擎**
   - `ApprovalRequest`（biz_type）+ 执行分发
   - 数据库审核接入统一审批中心
   - K8s/VM 写操作按策略生成审批
4. **多 Agent 骨架**
   - Orchestrator + Evidence Bus + Finding schema
   - App Agent + DB Agent 先接入
   - 深度诊断报告格式 + 证据充分性判定
5. **项目权限**
   - K8s/VM/DB 读写操作统一走项目权限
   - 高风险动作走 Action Gateway

### P2：运行时扩展 + 日志/工单

- Docker 单机完整管理（容器/镜像/日志/stats/exec）
- Host/JAR（systemd/JVM）
- Swarm（manager service，service/task/node）
- Log Agent（模式挖掘/异常聚类/告警关联）
- 工单与审批双向打通（工单发起审批、审批回写工单）
- 跨地域：ES/Jenkins/Web 的 TCP 隧道或独立隧道方案

### P3：代码/安全 + 跨域闭环

- Code Agent：代码索引、构建产物、堆栈→代码、最近变更
- Security Agent：SAST/SCA/镜像扫描/配置基线/暴露面
- 发布审批：代码变更/漏洞证据进入发布审批
- 跨域闭环：代码变更 → 构建 → 部署 → 告警 → 安全风险

---

## 7. 跨地域（北京 ↔ 上海）接入口径

| 能力 | 方式 |
|---|---|
| K8s 操作 | agent 反向隧道（上海 agent 出站 9095） |
| 数据库 | agent `QueryDatabaseByKey`（凭据留在上海 agent） |
| K8s 内 Prometheus | agent 自动发现 / PromRange |
| VM 指标 | agent hostagent（集群内 SSH 私钥代采） |
| ES / Jenkins / Web / VM SSH | 默认不通；需专线/VPN，或在上海做反向代理/TCP 隧道 |

若要“一条 agent 通道全接”：给 agent 增加 **通用 TCP 隧道 + 目标白名单**（ES/Jenkins/Web 都走它），平台侧本地端口映射。agent 隧道本身是 gRPC/HTTP2/mTLS over TCP；ES/Jenkins/Web 是 HTTP/HTTPS over TCP，用 L4 隧道承载最通用。

---

## 8. 待确认的关键决策

1. **审批单模型**：扩展现有 `approvals`（A）还是新建 `approval_requests`（B）？
2. **Agent 形态**：一个二进制多 adapter（按 `AGENT_RUNTIME`）是否确认？一个实例管一种运行时，还是允许一个实例多运行时？
3. **多 Agent 协议**：Orchestrator 中心调度（推荐）还是 Agent 点对点？
4. **跨地域隧道**：扩展 agent 做通用 TCP 隧道，还是先用 frp/专线？
5. **代码/安全工具链**：是否允许引入 SAST/SCA/镜像扫描工具？（涉及新依赖/资源）
6. **优先级**：P1 先做“统一 Agent + 应用模型”，还是先做“统一审批 + 项目权限”？

---

## 9. 现有文档索引

- `docs/ARCHITECTURE.md`：三服务架构
- `docs/ACCESS-CONTROL.md`：角色/资源级授权
- `docs/DECISION-BOUNDARY.md`：决策与审批边界
- `docs/PROJECT-LEVEL-APPROVAL-REQUIREMENT.md`：项目级审批流程
- `docs/DIAGNOSIS-CENTER.md`：诊断中心
- `docs/AGENT-*.md`：Agent 架构/路线/需求
- `docs/SECURITY-TASKS.md`、`docs/CODE-AUDIT.md`：安全审计
- `docs/DEPLOYMENT.md`：部署
- `gateway/README.md`：统一网关

---

*本文只做“对齐”，不代表全部已实现；P1/P2/P3 的具体拆解在对应开发计划中细化。*
