# 开发需求规格说明书（SRS）

> 依据：`docs/ARCHITECTURE.md`（架构与业务全景）。
> 本文是**需求基线**：只描述“做什么、做到什么程度”，不含实现代码、不含人力估算。
> 变更规则见第 7 节：需求变更必须改本文 + 验收标准，禁止实现时自行改需求。

---

## 0. 文档约定

### 0.1 需求标识

- `A1`、`B3` 等为需求 ID；子任务用 `A2-1`。
- 优先级：`P0`（必须先做）/ `P1`（核心）/ `P2`（扩展）/ `P3`（远期）。
- 复杂度：`S`（小）/ `M`（中）/ `L`（大）/ `XL`（很大）。
- 状态：`✅ 已实现` / `🟡 部分实现` / `🟠 未实现`。

### 0.2 需求用语

- **MUST**：必须满足，验收必查。
- **SHOULD**：应该满足，除非有明确理由。
- **MUST NOT**：禁止行为。
- **MAY**：可选。

### 0.3 通用验收格式

每条需求至少包含：
1. 功能需求（FR）
2. 数据/接口/UI 变化
3. 权限/审计/安全
4. 边界与异常
5. 验收标准（AC）
6. 依赖
7. 影响文件

---

## 1. 背景与目标

当前平台是“单 AI Agent + 工具 + 审批 + 执行闭环”。目标演进为：

1. 统一入口 + 统一权限 + 统一审批。
2. 一个 Agent 接入，多运行时（K8s/Docker/Swarm/VM/JAR）。
3. 多专业 Agent 协同诊断 + 深度根因。
4. 环境/数据库/代码/安全四类闭环。
5. 可观测、可测试、可回滚。

---

## 2. 范围与非目标

### 2.1 范围

- 统一 Agent 接入（K8s/Docker/Swarm/VM-JAR）
- 应用/资源中心
- 统一审批 + 项目权限
- 多 Agent 诊断（App/DB/Host/Log/Code/Security）
- 数据库/主机/容器/Swarm/JAR 管理
- 工单/发布/审批打通
- 跨地域通道
- 安全加固、可观测、测试、交付

### 2.2 非目标（本阶段不做）

- 不做通用 CI/CD 平台（复用 Jenkins）。
- 不自行存储全量日志/指标（复用 ES/Prometheus）。
- 不替代专业 ITSM/SOC。
- 不做微服务全面拆分（保持模块化单体，按需拆）。
- 不引入消息队列，除非 DB 轮询成为瓶颈（优先 Redis Streams）。
- 不做多租户 SaaS 计费。

---

## 3. 角色与权限

| 角色 | 权限 |
|---|---|
| admin | 全量 |
| project manager | 项目内管理/审批 |
| operator | 项目/资源内操作/审批 |
| developer | 只读 + 诊断（默认不修复） |
| viewer | 只读 |

权限判定：`(用户, 项目, 资源, 动作) → 允许/拒绝`。
资源：集群+namespace、数据库连接、主机、应用/环境、工单、审批。
动作：read / operate / manage。

---

## 4. 通用规则

### 4.1 API 约定

- 业务响应：`{code, message, data}`。
- HTTP 状态码：401 未认证、403 无权限、404 不存在、409 冲突、422 参数错误、429 限流、500 内部错误。
- 列表：`page`、`page_size`（默认 20，最大 200），返回 `{items, total, page, page_size}`。
- 时间：`YYYY-MM-DD HH:MM:SS`（本地时区），API 可接受 ISO8601。
- 幂等：写接口支持 `Idempotency-Key` 头（可选，见 A4）。
- 审计：所有写操作必须记录 `trace_id`、操作者、目标、结果。

### 4.2 权限

- 后端必须校验；前端按能力集隐藏/禁用按钮。
- admin 隐式全量。
- 项目资源必须校验 `project_id`。
- 禁止只靠前端隐藏。

### 4.3 审批

- 四眼：申请人 ≠ 审批人。
- 高风险动作必须审批；低风险只校验权限。
- 审批单绑定 `params_hash`；执行前重算，不一致拒绝。
- 超时按流程节点升级；最后一节点只加急，不判超时。
- 审批/拒绝/执行/超时全审计。

### 4.4 审计

- 记录：谁、何时、对什么、做了什么、参数摘要、结果。
- 哈希链：`hash = SHA256(previous_hash + data)`。
- 敏感参数打码（密码/token/密钥）。
- 审计不可修改；只追加。

### 4.5 幂等

- 告警：同 cluster+fault_type+服务+资源 去重/合并。
- 工单：同来源+业务键幂等。
- 审批：同 biz_type+biz_id 只允许一个进行中审批（除非显式重新发起）。
- 执行：同审批单+参数哈希只执行一次。

### 4.6 安全

- 所有用户可填 URL 必须有 allowlist/内网校验（SSRF）。
- 发给 LLM 的内容必须脱敏 secret/PII。
- 密钥/凭据不得明文落库/落日志。
- Docker/Swarm socket 必须经 socket proxy + 目标白名单。
- exec/高危命令必须审批/审计。

---

## 5. 详细需求

---

## 5.1 A1 网关路由清单去环

**优先级**：P0　**复杂度**：M　**状态**：🟡

### 背景/目标
gateway 启动依赖 api-server `/internal/routes`；api-server 未启动时回退“前缀放行”，路由白名单失效。目标：启动时用**静态 manifest**，运行期热更新。

### 范围
- In：构建期生成路由清单；gateway 启动加载；api-server 热更新；fail-closed 策略。
- Out：不改路由业务逻辑；不改 api-server 路由定义方式。

### 功能需求
- **FR-1**：构建/发布阶段 MUST 生成 `routes.json`，内容为 `[{path, methods}]`，来源为 `app.routes` 中 `/api/**` + `/mcp`。
- **FR-2**：gateway 启动 MUST 优先读取本地 `routes.json`；读取成功则立即启用白名单。
- **FR-3**：gateway MUST 在启动后每 60s 从 api-server `/internal/routes` 拉取热更新；失败保留上一版。
- **FR-4**：生产环境（`GATEWAY_ROUTE_STRICT=true`）下，manifest 缺失/为空 MUST 拒绝启动，MUST NOT 回退前缀放行。
- **FR-5**：开发环境可回退前缀放行，但 MUST 打 WARN 日志。
- **FR-6**：未注册 path 或 method MUST 返回 404；`OPTIONS` 放行；`HEAD` 按 GET 处理。

### 数据/接口
- `routes.json` schema：`{"version":1,"routes":[{"path":"/api/v1/...","methods":["GET"]}]}`。
- api-server `/internal/routes` 保持（X-Internal-Token）。
- gateway 环境变量：`GATEWAY_ROUTES_FILE`、`GATEWAY_ROUTE_STRICT`、`GATEWAY_MANIFEST_URL`。

### 边界与异常
- path 参数 `{id}`、catch-all `{path:path}`、末尾斜杠、URL 编码斜杠。
- 多 method 合并；重复 path 合并 methods。
- api-server 不可达：保留上一版；无上一版则按 FR-4/FR-5。

### 验收标准
- **AC-1**：api-server 未启动时，gateway 用 `routes.json` 仍能 404 未知路由。
- **AC-2**：新增后端路由后 60s 内 gateway 自动放行；无需重启。
- **AC-3**：`GET /api/v1/auth/login`（只允许 POST）返回 404。
- **AC-4**：生产 strict 模式下 manifest 缺失，gateway 启动失败并给出明确日志。

### 依赖
无。

### 影响文件
`gateway/main.go`、`gateway/routes.go`、`scripts/gen_gateway_routes.py`（新增）、`api-server/app/main.py`、K8s/Compose 挂载/镜像。

---

## 5.2 A2 统一审批引擎

**优先级**：P0　**复杂度**：L　**状态**：🟡

### 背景/目标
审批目前三套：AI 修复计划 `approvals`、数据库 `db_approval_requests`、工单状态。目标：**一套审批单 + 一套流程模板 + 按 biz_type 分发执行**。

### 范围
- In：`approvals` 泛化；biz_type；项目绑定流程；四眼；参数哈希；执行分发；审批中心。
- Out：不改审批流程节点类型（duty/group_all/admin/user/manager）；不改通知渠道。

### 数据模型
在 `approvals` 增加（nullable，兼容旧数据）：
- `biz_type`：`alert_repair` / `db_change` / `k8s_change` / `vm_change` / `ticket` / `app_release` / `manual_assist`
- `biz_id`：业务对象 ID
- `project_id`：所属项目（可空）
- `target_json`：`{cluster_id, namespace, resource_type, resource_name, host_id, db_conn_id, app_id...}`
- `action`：动作（apply/delete/scale/restart/db_write/db_ddl/release...）
- `params_hash`：已有
- `risk`：low/medium/high/critical
- `requested_by`：申请人（已有 created_by? 若无则加）
- `status`：pending/approved/rejected/cancelled/executed/failed
- `result`：执行结果摘要

兼容：
- 旧数据回填 `biz_type='alert_repair'`、`biz_id=plan_id`、`project_id`（按 alert→cluster→项目）。
- `DbApprovalRequest` 保留为执行记录；创建 DB 审批时 MUST 同步创建 `approvals(biz_type='db_change', biz_id=db_request.id)`。
- 旧 DB 审批接口保留，内部改为走统一审批。

### 功能需求
- **FR-1**：创建审批时 MUST 校验申请人有该资源 `operate` 权限。
- **FR-2**：审批流程 MUST 按 `(project_id, biz_type)` 选择：项目 `approval_flow_id` → 默认流程。
- **FR-3**：审批人 MUST 在本单审批人列表；管理员放行规则与现有 `approve/reject` 一致。
- **FR-4**：MUST 禁止申请人审批自己的单（四眼），管理员也不例外（除非流程显式允许 `self_approve=true`，默认禁止）。
- **FR-5**：审批通过时 MUST 记录 `params_hash`；执行前 MUST 重算并比对。
- **FR-6**：状态变更 MUST 条件更新（`WHERE status='pending'`），防并发重复。
- **FR-7**：审批通过后 MUST 按 `biz_type` 分发执行；执行结果回写 `result`/`status`。
- **FR-8**：超时/提醒 MUST 复用现有流程节点配置。
- **FR-9**：所有状态变更 MUST 审计。

### API
- `POST /api/v1/approvals` 创建（biz_type/biz_id/project_id/target/action/params/risk）
- `GET /api/v1/approvals` 列表（biz_type/status/project/时间/关键词）
- `GET /api/v1/approvals/{id}` 详情（含 target/params 摘要/流程节点/审批记录）
- `POST /api/v1/approvals/{id}/decide`（approve/reject/comment）
- `POST /api/v1/approvals/{id}/cancel`（申请人/admin）
- 旧接口 `/approvals/{id}/approve|reject` 兼容保留，内部转 decide。
- 旧 DB 审批接口兼容，内部创建统一审批。

### UI
- 审批中心：tabs（全部/告警修复/数据库/K8s/VM/工单/发布）、项目筛选、状态筛选、批量审批。
- 详情：目标、动作、参数摘要、风险、流程节点、审批记录、执行结果。
- 权限：无权限用户不显示审批按钮；申请人不能审批自己的单。

### 权限/审计/安全
- 审批详情/操作 MUST 校验项目/资源权限。
- 敏感参数（密码/token）MUST 打码。
- 审批记录 MUST 包含 `trace_id`。

### 边界与异常
- 并发审批：只有一个成功，其余返回“已处理”。
- 参数被改：执行拒绝并置 failed。
- 流程节点审批人不存在/为空：按 `on_empty=next` 或 admin 兜底。
- 旧审批单无 `biz_type`：按 `alert_repair` 处理。
- 审批中资源被删除：执行前校验目标存在，失败置 failed。

### 验收标准
- **AC-1**：DB/K8s/VM/工单/发布都能创建审批并在同一收件箱看到。
- **AC-2**：申请人审批自己的单被拒绝。
- **AC-3**：两人并发审批，只执行一次。
- **AC-4**：审批后修改参数，执行被拒绝。
- **AC-5**：旧审批单可正常审批/执行。
- **AC-6**：所有状态变更有审计。

### 依赖
A3（项目权限）、A4（幂等）、`approval_flows`（已有）。

### 影响文件
`models/approval.py`、`services/approval_service.py`、`services/db_approval_service.py`、`api/approvals.py`、`api/db_approvals.py`、`api/tickets.py`、迁移、前端 `ApprovalList.tsx`。

---

## 5.3 A3 项目权限 PDP + 资源归属

**优先级**：P0　**复杂度**：L　**状态**：🟡

### 背景/目标
项目隔离不完整：主机/应用无项目归属；权限判定分散；新增路由容易漏。

### 范围
- In：`ProjectHost`、`ProjectAppEnv`；统一 PDP；行级过滤；K8s/VM/DB/应用接入。
- Out：不改现有角色定义；不改项目/成员模型。

### 数据模型
- `project_hosts`：id, project_id, host_id, permission(read/operate/manage), created_at；unique(project_id, host_id)。
- `project_app_env`：id, project_id, application_id, environment, permission, created_at；unique(project_id, application_id, environment)。
- 现有 `project_cluster_ns`、`project_db_connections` 保留。

### 功能需求
- **FR-1**：MUST 提供统一 `check_permission(user, project_id, resource_type, resource_id, action)`。
- **FR-2**：资源类型 MUST 支持 cluster_ns / host / db / app，后续可扩展。
- **FR-3**：列表接口 MUST 按用户可见资源过滤（行级）。
- **FR-4**：详情/操作接口 MUST 校验资源归属；未授权返回 403。
- **FR-5**：admin 隐式全量；project manager 项目内全量；operator/developer/viewer 按 ACL。
- **FR-6**：新增资源 MUST 能绑定项目；admin 可批量绑定主机/应用。
- **FR-7**：K8s 空 namespace 语义 MUST 与现有 K8S-02 修复一致（集群级只认集群级授权）。

### API
- `POST/DELETE /api/v1/projects/{id}/hosts`
- `POST/DELETE /api/v1/projects/{id}/apps`
- `GET /api/v1/projects/{id}/resources`（聚合）
- 现有 K8s/DB 接口接入 PDP。

### UI
- 项目详情增加「主机」「应用/环境」tab。
- 主机/应用列表支持按项目筛选。
- 无权限按钮隐藏/禁用。

### 边界与异常
- 主机/应用未绑定项目：仅 admin 可见。
- 资源删除：权限记录级联清理。
- 多项目绑定同一资源：取最高权限；MUST 明确是否允许（建议允许，取最高）。
- namespace 为空：集群级授权。

### 验收标准
- **AC-1**：项目 A 用户看不到项目 B 的主机/应用/DB/集群。
- **AC-2**：未绑定项目的主机仅 admin 可见。
- **AC-3**：新增 K8s/VM/DB 路由默认走 PDP，越权用例失败。
- **AC-4**：项目管理员可管理项目内资源，不能跨项目。

### 依赖
C1（Application 模型）。

### 影响文件
`models/project.py`、`models/permission.py`、`services/user_permission_service.py`、`api/projects.py`、`api/hosts.py`、`api/resources.py`、`api/db_connections.py`、迁移、前端 `ProjectManagement.tsx`。

---

## 5.4 A4 一致性与幂等

**优先级**：P0　**复杂度**：M　**状态**：🟡

### 目标
重试/并发/崩溃不产生重复告警、工单、审批、执行、通知。

### 功能需求
- **FR-1** 告警：MUST 有幂等键（cluster_id+fault_type+resource_type+resource_name+namespace）；重复上报合并计数，不新增。
- **FR-2** 工单：MUST 支持 `Idempotency-Key`；同 key 只建一张。
- **FR-3** 审批：同 `biz_type+biz_id` 只允许一个 pending；条件更新。
- **FR-4** 执行：同审批单+params_hash 只执行一次；执行记录唯一约束。
- **FR-5** 通知/回调：MUST 落 outbox 表，消费者重试；失败进 DLQ（或标记 failed 可重放）。
- **FR-6** Redis 锁：MUST 续期；释放用 Lua 校验 value。
- **FR-7** 所有唯一约束 MUST 有迁移前脏数据清理方案。

### 数据模型
- `idempotency_keys`：key, scope, response_json, created_at, expires_at；unique(key,scope)。
- `outbox_events`：id, topic, payload, status(pending/sent/failed), retries, next_retry_at, created_at。
- 告警/工单/执行唯一索引。

### 验收标准
- **AC-1**：同一告警重复上报 10 次，只 1 条（或合并计数）。
- **AC-2**：同一 Idempotency-Key 建单 10 次，只 1 张。
- **AC-3**：并发审批只执行 1 次。
- **AC-4**：kill 服务后 outbox 能补发。
- **AC-5**：压测无重复。

### 依赖
无。

### 影响文件
`services/alert_auto_service.py`、`services/ticket_service.py`、`services/approval_service.py`、`services/notification_service.py`、`services/batch_service.py`、迁移。

---

## 5.5 C1 Application 模型

**优先级**：P0　**复杂度**：M　**状态**：🟠

### 目标
把“应用”从集群/主机中独立出来，统一 K8s/Docker/Swarm/JAR。

### 数据模型
`applications`：
- id, project_id, environment, name, runtime_type(k8s/docker/swarm/jar)
- target_json
- health_check_json（url/command/interval/timeout）
- log_path, config_json, status(running/stopped/degraded/unknown)
- created_by, created_at, updated_at
- unique(project_id, name, runtime_type)

`target_json`：
- k8s: `{cluster_id, namespace, kind, name}`
- docker: `{endpoint_id, container_name}`
- swarm: `{endpoint_id, service_name}`
- jar: `{host_id, unit_name}` 或 `{host_id, jar_path}`

### 功能需求
- **FR-1** CRUD；创建/修改校验项目权限。
- **FR-2** target 必须存在且与 runtime_type 匹配。
- **FR-3** 列表按项目/环境/运行时/状态筛选。
- **FR-4** 健康检查：手动刷新 + 定时刷新（可选）。
- **FR-5** 目标删除/失联 → status=unknown，不自动删除应用。
- **FR-6** 改名/迁移项目需审计。

### API
- `GET/POST/PUT/DELETE /api/v1/applications`
- `POST /api/v1/applications/{id}/refresh`
- `GET /api/v1/applications/{id}/health`

### UI
- 应用列表（项目/环境/运行时筛选）
- 应用详情（目标、健康、日志入口、操作）
- 创建/编辑表单按 runtime_type 动态字段

### 验收标准
- **AC-1** 4 种 runtime 应用可创建/查询。
- **AC-2** 目标不存在时创建失败并提示。
- **AC-3** 跨项目不可见。
- **AC-4** 目标删除后状态变 unknown。

### 依赖
A3（项目权限）。

### 影响文件
`models/application.py`（新增）、`api/applications.py`（新增）、迁移、前端新页面。

---

## 5.6 B1 AgentEndpoint 模型

**优先级**：P0　**复杂度**：S　**状态**：🟠

### 目标
统一承载 K8s/Docker/Swarm/Host 四类 agent 接入。

### 数据模型
`agent_endpoints`：
- id, name, runtime_type(k8s/docker/swarm/host)
- project_id, environment
- status(pending/connected/disconnected/revoked/expired)
- token_hash, token_expires_at
- version, last_seen_at
- target_json
- labels_json
- created_at, updated_at
- unique(project_id, name)

### 功能需求
- **FR-1** 创建时生成一次性 token（只显示一次）。
- **FR-2** 心跳/连接更新 status/last_seen/version。
- **FR-3** 支持吊销/重新生成 token。
- **FR-4** K8s 可与现有 `clusters` 1:1 关联（`cluster_id` 字段）。
- **FR-5** 列表按项目/运行时/状态筛选。

### 验收标准
- **AC-1** 4 种 runtime 可创建 endpoint。
- **AC-2** token 吊销后 agent 断开且不能重连。
- **AC-3** 状态/版本可见。
- **AC-4** K8s endpoint 与 cluster 关联正确。

### 影响文件
`models/agent_endpoint.py`（新增）、`api/agent_endpoints.py`（新增）、迁移、前端。

---

## 5.7 B2 接入向导

**优先级**：P0　**复杂度**：M　**状态**：🟠

### 目标
创建 agent 时选运行时，平台生成对应安装命令/清单。

### 流程
1. 选择运行时（K8s/Docker/Swarm/Host）
2. 填项目/环境/名称/目标信息
3. 生成 token
4. 展示安装命令/清单
5. 等待 agent 连接（轮询/WS）
6. 成功 → 跳转资源页

### 功能需求
- **FR-1** 每种运行时 MUST 有安装模板：
  - K8s：`kubectl apply -f install.yaml`（含 `AGENT_RUNTIME=k8s`）
  - Docker：`docker run ... -v /var/run/docker.sock ... -e AGENT_RUNTIME=docker`
  - Swarm：`docker service create ... --mount ... -e AGENT_RUNTIME=swarm`
  - Host：systemd unit + 二进制 + env
- **FR-2** 安装命令 MUST 包含平台地址、token、CA。
- **FR-3** token MUST 一次性显示；过期可重新生成。
- **FR-4** 向导 MUST 显示连接状态。
- **FR-5** 平台 MUST 校验目标信息（主机地址/socket/manager）。

### 验收标准
- **AC-1** 4 种运行时都能生成可执行安装命令。
- **AC-2** agent 执行后平台状态变 connected。
- **AC-3** token 过期/吊销后不能接入。
- **AC-4** 安装命令不泄露长期密钥（token 可轮换）。

### 依赖
B1、B3。

### 影响文件
`api/agent_endpoints.py`、`services/agent_onboard_service.py`、前端向导、模板文件。

---

## 5.8 B3 Agent runtime 抽象

**优先级**：P0　**复杂度**：L　**状态**：🟠

### 目标
同一个 agent 二进制，通过 `--runtime` / `AGENT_RUNTIME` 选择适配器。

### 功能需求
- **FR-1** `AGENT_RUNTIME`：`k8s`（默认）/`docker`/`swarm`/`host`。
- **FR-2** 适配器接口统一：`Name/Capabilities/Health/Handle(method,payload)`。
- **FR-3** K8s adapter MUST 复用现有能力，行为不回归。
- **FR-4** Docker/Host adapter MAY 先实现最小能力（列表/启停/日志/状态）。
- **FR-5** 未识别 runtime MUST 启动失败并提示。
- **FR-6** 一个实例 SHOULD 只启用一种 runtime；多 runtime 需显式配置。
- **FR-7** Docker/Swarm MUST 经 socket proxy，禁止直接暴露裸 socket。

### 验收标准
- **AC-1** `--runtime k8s` 与现有 agent 行为一致。
- **AC-2** `--runtime docker` 能列容器/启停/日志。
- **AC-3** `--runtime host` 能列 systemd 服务/启停。
- **AC-4** 非法 runtime 启动失败。

### 依赖
B1。

### 影响文件
`k8s-executor/cmd/agent/**`、`internal/runtime/**`（新增）、Dockerfile、安装模板。

---

## 5.9 E1 Docker 单机 adapter

**优先级**：P1　**复杂度**：L　**状态**：🟠

### 目标
管理一台 VM 上的所有 Docker 容器。

### 功能需求
- **FR-1** 容器列表（名称/镜像/状态/端口/CPU/内存）。
- **FR-2** start/stop/restart/remove（remove 需审批）。
- **FR-3** 日志（tail/follow）。
- **FR-4** stats（CPU/内存/网络/IO）。
- **FR-5** exec（需审批/审计）。
- **FR-6** inspect。
- **FR-7** MUST 只允许 proxy 白名单 API；禁止 swarm/secret/plugin（除非明确授权）。
- **FR-8** 所有写操作 MUST 审计；高危操作走审批。

### 验收标准
- **AC-1** 能列出/启停/重启/看日志/看 stats。
- **AC-2** remove/exec 需审批/审计。
- **AC-3** socket 不可直接暴露。
- **AC-4** 容器不存在/权限不足有明确错误。

### 依赖
B3、C1。

### 影响文件
`internal/runtime/docker/**`、`api/docker.py`（新增）、前端 Docker 页。

---

## 5.10 E2 Host/JAR adapter

**优先级**：P1　**复杂度**：L　**状态**：🟠

### 目标
管理 VM 上的 systemd/进程/JAR 应用。

### 功能需求
- **FR-1** systemd 服务列表/状态/启停/重启。
- **FR-2** 日志（journalctl / 文件 tail）。
- **FR-3** JAR 应用模型：jar_path/java_opts/start_command/work_dir/health_url/log_path/port。
- **FR-4** JVM 指标（JMX/jattach）。
- **FR-5** 无 systemd 时用 supervisord/agent 托管；不直接管裸 PID。
- **FR-6** 写操作审计；高危审批。

### 验收标准
- **AC-1** 能列/启停 systemd 服务。
- **AC-2** 能看 JAR 日志/JVM 指标。
- **AC-3** 应用模型能关联到 host+unit/jar。
- **AC-4** 无 systemd 场景有明确降级方案。

### 影响文件
`internal/runtime/host/**`、`api/hosts.py`、`api/applications.py`、前端。

---

## 5.11 C2 资源中心 / 应用中心

**优先级**：P0　**复杂度**：M　**状态**：🟠

### 目标
一个页面按项目/环境看所有资源；一个页面看所有应用。

### 功能需求
- **FR-1** 资源中心：集群/namespace、DB、主机、应用、Docker/Swarm 资源统一列表。
- **FR-2** 筛选：项目、环境、运行时、状态、关键词。
- **FR-3** 应用中心：按 runtime_type 展示；操作入口（详情/日志/诊断）。
- **FR-4** 权限过滤。
- **FR-5** 分页/排序。

### 验收标准
- **AC-1** 资源中心能看到四类资源。
- **AC-2** 筛选/分页正确。
- **AC-3** 无权限资源不可见。
- **AC-4** 应用中心能跳转到详情/诊断。

### 依赖
C1、A3。

---

## 5.12 C3 跨域时间线

**优先级**：P0　**复杂度**：M　**状态**：🟠

### 目标
任一对象（告警/工单/审批/应用/主机/DB）能看到同一 trace 的完整时间线。

### 功能需求
- **FR-1** 时间线 API：按 trace_id / 对象 ID 聚合 alert/diagnosis/approval/execution/ticket/audit。
- **FR-2** 事件字段：时间、类型、标题、操作者、结果、链接。
- **FR-3** UI 时间线组件，支持过滤/展开。
- **FR-4** 权限过滤。

### 验收标准
- **AC-1** 告警→诊断→审批→执行→工单串起来。
- **AC-2** 审计事件可见。
- **AC-3** 无权限事件隐藏。

### 依赖
A2、C2。

---

## 5.13 D1 Orchestrator

**优先级**：P1　**复杂度**：L　**状态**：🟠

### 目标
诊断总控：选择 Agent、合并证据、控制预算、输出根因。

### 功能需求
- **FR-1** 输入：告警/事件/用户发起诊断。
- **FR-2** 按故障类型选择 Agent（App/DB/Host/Log/Code/Security）。
- **FR-3** 读取 Evidence Bus，判断证据缺口，继续调度。
- **FR-4** 预算：步数（默认 8）、时间（默认 90s）、token 上限。
- **FR-5** 输出：根因报告（D4）。
- **FR-6** 超预算：输出“证据不足 + 补采清单”。
- **FR-7** 不直接执行；执行走 Action Gateway。

### 验收标准
- **AC-1** 一起事件能调用多个 Agent。
- **AC-2** 预算生效，不无限循环。
- **AC-3** 证据不足有明确输出。

### 依赖
D2、D3。

---

## 5.14 D2 Evidence Bus + Finding schema

**优先级**：P1　**复杂度**：M　**状态**：🟠

### 数据模型
`findings`：
- id, incident_id, trace_id, agent, source, target_json
- query, result_summary, result_ref
- confidence(0-1), hypothesis, next_queries_json
- risk, created_at

### 功能需求
- **FR-1** Agent 只读写 Evidence Bus，不直接互调。
- **FR-2** Finding MUST 可引用（query/result_ref）。
- **FR-3** 支持按 incident/trace/agent 查询。
- **FR-4** 保留期可配。

### 验收标准
- **AC-1** 多个 Agent 的 Finding 能按 incident 聚合。
- **AC-2** 证据可追溯到原始查询/结果。

### 依赖
A2。

---

## 5.15 D3 App Agent / DB Agent

**优先级**：P1　**复杂度**：L　**状态**：🟠

### 功能需求
- **FR-1** App Agent：封装现有 K8s 工具（pod/deploy/logs/events/metrics/exec），输出 Finding。
- **FR-2** DB Agent：封装 DB 健康/慢 SQL/执行计划/连接，输出 Finding。
- **FR-3** 每个 Agent MUST 有超时/重试/预算。
- **FR-4** 只读；写操作交给 Action Gateway。

### 验收标准
- **AC-1** App/DB Agent 能独立产出 Finding。
- **AC-2** 超时/失败不影响其他 Agent。

### 依赖
D2。

---

## 5.16 D4 深度诊断报告

**优先级**：P1　**复杂度**：M　**状态**：🟠

### 报告结构
```
{
  incident_id, trace_id,
  root_cause, confidence,
  evidence: [{source, query, result, confidence}],
  impact, fix_plan, rollback, risks,
  next_steps, insufficient: bool
}
```

### 判定
- 根因 ≥2 条独立证据
- 能解释告警
- 有修复+回滚
- 置信度 ≥ 阈值
- 否则 `insufficient=true` + 补采清单

### 验收标准
- **AC-1** 报告字段完整。
- **AC-2** 不满足判定不出结论。
- **AC-3** 报告可导出/可审计。

### 依赖
D1、D3。

---

## 5.17 F2 工单与审批双向打通

**优先级**：P1　**复杂度**：M　**状态**：🟠

### 功能需求
- **FR-1** 工单可发起审批（biz_type=ticket）。
- **FR-2** 审批通过/拒绝回写工单状态。
- **FR-3** 工单关闭联动告警/审批。
- **FR-4** 审批详情显示工单信息。

### 验收标准
- **AC-1** 工单发起审批 → 审批结果回写。
- **AC-2** 工单关闭后关联告警/审批收敛。
- **AC-3** 权限/审计正确。

### 依赖
A2。

---

## 5.18 E3 Swarm adapter

**优先级**：P2　**复杂度**：L　**状态**：🟠

- FR：service 列表/扩缩/更新镜像/回滚；task/node 列表；manager 连接；白名单。
- 验收：整个 Swarm 可管理；高危操作审批/审计。

## 5.19 F1 Log Agent

**优先级**：P2　**复杂度**：L　**状态**：🟠

- FR：日志模式挖掘、异常聚类、与告警关联；输出 Finding；只读。
- 验收：能输出日志异常证据；不误报为结论。

## 5.20 G1 Code Agent

**优先级**：P3　**复杂度**：XL　**状态**：🟠

- FR：仓库索引、构建产物、堆栈→代码、变更关联；只读。
- 验收：告警能关联到变更/代码行；证据可引用。

## 5.21 G2 Security Agent

**优先级**：P3　**复杂度**：XL　**状态**：🟠

- FR：SAST/SCA/镜像/配置/暴露面；风险分级；工单/审批；只读扫描。
- 验收：能输出风险 Finding；修复走审批。

## 5.22 H1 通用 TCP 隧道

**优先级**：P2　**复杂度**：L　**状态**：🟠

- FR：agent 增加 TcpTunnel；目标白名单；平台本地端口映射；mTLS。
- 验收：ES/Jenkins/Web 可经隧道访问；未授权目标拒绝。

## 5.23 F3 发布审批

**优先级**：P2　**复杂度**：M　**状态**：🟠

- FR：Jenkins/K8s 发布接入统一审批；参数哈希；回滚。
- 验收：发布单可审批/执行/回滚；审计完整。

## 5.24 A5 安全覆盖面

**优先级**：P0　**复杂度**：L　**状态**：🟡

- FR：SSRF allowlist、PII 脱敏、密钥轮换/KMS、供应链扫描、证书生命周期、exec 审批。
- 验收：URL 白名单、脱敏测试、吊销踢线、exec 审计、审计链通过。

## 5.25 A6/I 可观测/测试/交付

**优先级**：P1　**复杂度**：L　**状态**：🟡

- FR：SLO/指标、OTel、自告警、e2e/前端/契约测试、混沌/压测、镜像 digest/GitOps。
- 验收：SLO 看板、e2e 全绿、镜像可复现、混沌恢复。

---

## 6. 开发顺序（依赖驱动）

> 不含人力估算；只按依赖排序。可并行的任务见第 6.2。

### Phase 0：基线（先做）
- A2/A3/A4 的模型与接口 RFC
- A1 设计
- I2 CI 门禁
- 产出：需求基线确认、迁移方案

### Phase 1：地基（必须先完成）
- A2 统一审批引擎
- A3 项目权限 PDP + ProjectHost/ProjectAppEnv
- A4 一致性与幂等
- C1 Application 模型
- 产出：审批/权限/幂等/应用模型

### Phase 2：统一 Agent + 资源中心
- A1 网关清单去环
- B1/B2/B3 统一 Agent 接入
- E1 Docker、E2 Host/JAR
- C2/C3 资源中心/应用中心/时间线
- 产出：一个 Agent 接 4 种运行时；统一视图

### Phase 3：多 Agent + 工单
- D1/D2/D3/D4
- F2 工单审批
- 产出：多 Agent 骨架 + 深度根因 + 工单闭环

### Phase 4：Swarm + 日志 + 跨地域
- E3 Swarm
- F1 Log Agent
- H1/H2 隧道
- 产出：Swarm/日志/跨地域

### Phase 5：代码/安全 + 发布
- G1/G2/G3
- F3 发布审批
- 产出：代码/安全闭环

### 6.2 可并行（文件边界）
- B3（Go）与 C2（前端）
- D2 与 E1
- F1 与 E3
- A5 与 A6/I

### 6.3 不可并行
- `main.py`、`models/__init__.py`、迁移链
- `App.tsx`、`MainLayout.tsx`、`services/api.ts`
- 审批/权限/告警核心服务（同批表）
- 公共接线由单一 owner 收口

---

## 7. 需求变更控制

1. **基线**：本文是需求基线；实现必须对照 FR/AC。
2. **变更**：任何需求变化 MUST 先改本文（新增/修改 FR/AC），再改代码。
3. **禁止**：实现时“顺手扩大范围”或“省略验收”。
4. **评审**：每个 Phase 开始前确认该 Phase 的需求条目；Phase 内不新增需求（除非紧急缺陷）。
5. **记录**：变更记录写在本节末尾（日期/条目/原因）。

---

## 8. 验收与 DoD

每个需求完成必须满足：

1. FR 全部满足；AC 全部通过。
2. 单元/集成测试；关键链路 e2e。
3. 数据库迁移 + 回滚方案（如涉及）。
4. 接口/模型文档更新。
5. 权限/审计/错误处理完整。
6. 不影响现有功能（回归）。
7. 部署/回滚步骤。

---

*本文为需求基线；实现状态以代码为准，变更需更新本文。*
