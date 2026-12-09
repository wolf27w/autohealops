# AutoHealOps 全量需求总表（2026-12-09）

> 合并来源：`REQUIREMENTS-CURRENT-2026-12-08.md`、`REQUIREMENTS-AGENT-PROXY-2026-12-09.md`、`DEVELOPMENT-TRACKER.md`、`REQUIREMENTS-CHECKLIST.md`、代码核对。
> 原则：同一对象只有一个入口/一套模型；能合并不新开。
> 状态：`done` 已完成 / `partial` 部分完成 / `pending` 待开发 / `blocked` 挂账。

---

## 一、总体结论

- **已完成主线**：Run 故障处理模型（R1–R7）、Agent 协议与护栏（P1–P5）、全链路 trace、审批引擎与 k8s/vm/release 执行器、DB 双账号、入口合并（审批/资源/诊断/安装）、Agent 隧道与 K8s 管理、业务 DB agent、主机指标、Prometheus range。
- **当前最大缺口**：
  1. **生产 Agent-only 接入**：ES 日志、主机 SSH 命令/终端、Prometheus 即时查询还没走 agent。
  2. **P0 可用性收尾**：应用健康 docker/swarm、网关 strict 真实验证、审批执行器真机联调、DB 只读建议单、统一资源列表。
  3. **多运行时**：B3 runtime 抽象 + Docker/Host-JAR/Swarm adapter + 应用生命周期。
  4. **安全/稳定/交付**：证书续期/CRL、凭据轮换/供应链、SLO/OTel、e2e/CI。
- **挂账**：库 CDC、vm-app 方向、部署窗口、Oracle 实机、真实 agent 联调环境。

---

## 二、已完成（2026-12-09 基线）

| 模块 | 已完成项 |
|---|---|
| 运行态势 | 仪表盘 v2、大屏同源、5s 级数据刷新、缓存预热 |
| 集群/资源 | K8s 多集群（kubeconfig/agent push·pull）、节点/工作负载/Pod/Service/Ingress/存储/配置、资源治理、僵尸服务、巡检 |
| 应用中心 | 4 runtime 应用登记、项目/环境/状态维度、绑定、对象时间线；K8s/JAR 健康探测已接 |
| 告警/工单 | 告警合并/去重/冷却/恢复收敛、自动建 Run、工单↔告警双向闭环、通知策略、值班 |
| 故障处理 | Run/Step 模型、告警自动建 Run、手动 Run、列表/详情/追问/重跑/重建、R7 旧助手下线 |
| Agent 协议 | P1 消息协议、P2 预算护栏、P3 IncidentContext + 证据去重、P4 Lead 收敛、P5 trace |
| 诊断 | D3 App/DB Agent 封装、D4 深度诊断报告、P6 类型驱动能力路由（docker 标不可用，等 adapter） |
| 审批/DB | 统一审批引擎、k8s_change/vm_change/app_release 执行器、DB 双账号按环境分流、慢 SQL/巡检/诊断 |
| 入口收口 | 审批三入口合并、项目资源去重、诊断类入口合并、安装入口合并（`/install` 404 已消） |
| 一致性 | 幂等键、outbox（`approval.finished` → 站内通知） |
| Agent 现状 | mTLS 隧道、HostMetrics 主机指标、业务 DB 全量 agent 方法、Prometheus range（`PromRange`）、agent 0.2.21 |
| 其他 | 登录「记住密码」修复（`c50af599`，2026-12-09） |

---

## 三、待开发需求（全量）

### 3.1 P0 — 可用性与生产落地

| ID | 需求 | 现状 | 验收 |
|---|---|---|---|
| RES-01 | 告警/处理/审批统一列表，`resource_type` 为字段，不按资源分入口 | pending | 三处可按资源类型筛选、按 `resource_id` 互跳；无重复列表页 |
| C1-2 | 应用健康探测补 docker/swarm | partial（K8s/JAR 已接） | 应用中心状态不再 unknown |
| A1 | 网关 strict/fail-closed 真实环境验证 | static 已落地，未验证 | 测试环境缺路由启动失败、正常路由 200 |
| A2-3 / APR-03 | 审批执行器真机联调（k8s/vm/release 各一单） | 执行器已接，未真跑 | 审批通过后真实执行成功 + 审计 |
| DB-02 | DB 只读模式下出「变更建议单」 | pending | 无执行账号时不产生可执行审批 |
| B2 | 安装产物与真实 agent 联调 | 路由已合并；联调待做 | 目标集群按生成命令接入成功 |
| A4-3 | outbox 接更多业务 topic | `approval.finished` 已接 | `ticket_created` 等至少一个 topic 真实消费 |
| **R1–R6** | **Agent 私有资源代理（见 3.2）** | pending | 阻断平台到私网后，ES/主机/Prom 仍可用 |

### 3.2 Agent 私有资源代理（生产 Agent-only 前置）

| ID | 需求 | 关键点 | 验收 |
|---|---|---|---|
| R1 | 统一接入模型 + 能力上报 | `source=direct/agent`、`cluster_id`、agent capabilities/版本、统一隧道封装（超时/限流/审计） | 旧 agent 调用新方法返回「请升级」；direct 模式不回归 |
| R2 | ES 日志源 agent 代理 | agent `ESQuery`（search/count/ping）；`es_client` 加 agent 分支；日志源表/页面加接入方式+集群；日志告警/测试连接复用 | 阻断 ES 私网后日志查询/告警/测试连接可用；p95 < 2s |
| R3 | 主机 SSH 非交互代理 | agent `ExecHostCommand`；健康检查/变更/巡检走隧道 | 阻断主机私网后命令仍可执行，退出码/超时正确 |
| R4 | 主机交互式终端代理 | agent `HostTerminalStream` 双向流；Web 终端 + 会话录制 | 阻断私网后终端可登录/交互/回放 |
| R5 | Prometheus 即时查询代理 | agent `PromQuery`（或扩展 `PromRange`）；仪表盘即时指标 | agent-only 集群仪表盘可用，range 不回归 |
| R6 | 安全与运维收口 | 生产强制 mTLS、9095 源 IP 白名单、限流/超时/响应上限、审计脱敏、最低 agent 版本 | 无证书被拒；审计可查；大响应不拖垮 api-server |

**部署前置（非开发项）**：公网 IP 映射到 edge Service（不要直接映射 Pod）、`AGENT_GATEWAY_PUBLIC_ADDR` 证书 SAN 对齐、NAT 回环、平台自身 MySQL/Redis 必须直连可达。

**待拍板**：ES/主机凭据放平台还是 agent 本地（推荐与 DB 一致：agent 本地，平台只存 key）。

### 3.3 P1 — 多运行时与平台能力

| ID | 需求 | 现状 | 依赖 |
|---|---|---|---|
| B3 | Agent runtime 抽象（`internal/runtime`） | partial 15% | 无 |
| E1 | Docker adapter（列表/启停/日志/stats/exec） | pending | B3/C1 |
| E2 | Host/JAR adapter（systemd/JAR 生命周期） | partial 30% | B3/C1 |
| E3 | Swarm adapter（service/task/node） | pending | E1/B3 |
| E4 | 应用生命周期（跨 runtime 启停/发布/回滚） | pending | E1–E3 |
| B4 | 证书 90 天续期 + CRL | partial 10% | B1 |
| D2 | Evidence Bus Agent 实际写入 | partial 90% | D3 |
| F1 | 日志模式挖掘/异常聚类 | partial 35% | D2 |
| F3 | 发布前检查 + 回滚联动 | partial 70% | A2 |
| H1 | TCP 通用隧道 hub/API 侧 | partial 35% | B3 |
| A5 | 凭据轮换 / 镜像扫描 / SBOM / 签名 | partial 55% | — |
| A6 | SLO 看板 / OTel / 平台自告警 | partial 30% | — |
| I1 | e2e / 混沌 / 压测 | partial 30% | 各功能 |
| I2 | CI lint / 依赖漏洞扫描 | partial 60% | — |
| I3 | 文档/Runbook 补全 | partial 65% | — |

> D1「传统多 Agent Orchestrator」按 2026-12-08 口径已由 Run 模型 + Lead 收敛替代，不再单列开发；若要独立编排器，需重新立项。

### 3.4 P2/P3 — 远期

| ID | 需求 | 状态 |
|---|---|---|
| D5 | Host/Docker/Log Agent | pending |
| D6 | Code/Security Agent | pending |
| G1 | Code Agent（仓库/堆栈/变更关联） | pending |
| G2 | Security Agent（SAST/SCA/镜像/配置） | pending |
| G3 | 跨域闭环（代码→构建→发布→告警→安全） | pending |
| H2 | 北京/上海跨地域部署验证 | blocked（需环境） |

### 3.5 挂账（卡外部条件，不排期）

- R17 库 CDC 同步（先同步后迁移）
- R41 vm-app 方向未定
- R49 / A6 / P4 卡部署窗口
- Oracle 全链路无实机验证
- 真实 agent 接入联调需要目标环境

---

## 四、重复项与合并口径

| 重复点 | 处理 |
|---|---|
| 审批三入口（自愈规则/审批中心/执行明细） | 已合并为一个「审批」入口 + Tab |
| 资源列表（资源中心 vs 项目资源） | 项目资源只做授权绑定，不重复列表 |
| 诊断入口（故障处理/质量评估/Agent 轨迹） | 已合并为「诊断分析」/ Run 详情 Tab |
| 安装入口（B2 向导 vs 集群 Agent 接入） | 已统一到集群/节点接入接口 |
| D1 多 Agent Orchestrator | 由 Run + Lead 收敛替代，不单独立项 |

---

## 五、开发顺序（2026-12-09 建议）

> 排序原则：先保证生产 Agent-only 能上线 → 再补 P0 可用性 → 再做多运行时 → 最后远期。
> 如果生产上线不急，可把「阶段 C（RES-01 统一列表）」提前；R1 仍应最先做。

### 阶段 A：生产 Agent-only 接入（6–8 人日）

| 顺序 | 任务 | 说明 |
|---|---|---|
| A-1 | R1 统一模型 + 能力上报 + 隧道封装 | 0.5–1d，所有代理功能的前置 |
| A-2 | R2 ES agent 代理 | 1.5–2d，日志/告警核心 |
| A-3 | R5 Prometheus 即时查询 | 0.5d，可与 R2 并行 |
| A-4 | R3 主机非交互命令 | 1d，健康检查/变更/巡检 |
| A-5 | R4 主机交互式终端 | 1.5–2d，流式最复杂 |
| A-6 | R6 安全收口 + 验收 | 1d，mTLS/白名单/审计/版本 |

### 阶段 B：P0 可用性收尾（2–4 人日）

| 顺序 | 任务 |
|---|---|
| B-1 | C1-2 应用健康 docker/swarm |
| B-2 | A1 网关 strict 真实验证 |
| B-3 | A2-3 / APR-03 审批执行器真机联调 |
| B-4 | DB-02 只读模式变更建议单 |
| B-5 | B2 安装产物 + 真实 agent 联调 |
| B-6 | A4-3 outbox 再接入一个业务 topic |

### 阶段 C：入口与模型收口（2–3 人日）

| 顺序 | 任务 |
|---|---|
| C-1 | RES-01 告警/处理/审批统一列表（`resource_type` 字段化） |
| C-2 | 复核重复入口/旧地址重定向，补回归 |

### 阶段 D：多运行时（8–12 人日）

| 顺序 | 任务 | 依赖 |
|---|---|---|
| D-1 | B3 Agent runtime 抽象 | 无 |
| D-2 | E1 Docker adapter | D-1 |
| D-3 | E2 Host/JAR adapter | D-1 |
| D-4 | E3 Swarm adapter | D-1/D-2 |
| D-5 | E4 应用生命周期 | D-2/D-3/D-4 |

### 阶段 E：诊断/日志/发布增强（4–6 人日）

| 顺序 | 任务 |
|---|---|
| E-1 | D2 Evidence Bus Agent 写入 |
| E-2 | F1 日志模式挖掘/异常聚类 |
| E-3 | F3 发布前检查 + 回滚联动 |
| E-4 | H1 TCP 隧道 hub/API 侧（如跨地域需要） |

### 阶段 F：安全/稳定/交付（4–6 人日）

| 顺序 | 任务 |
|---|---|
| F-1 | B4 证书 90 天续期 + CRL |
| F-2 | A5 凭据轮换 / 镜像扫描 / SBOM / 签名 |
| F-3 | A6 SLO / OTel / 平台自告警 |
| F-4 | I1 e2e/混沌/压测 |
| F-5 | I2 CI lint/依赖漏洞扫描 |
| F-6 | I3 Runbook/文档补全 |

### 阶段 G：远期（按需）

D5/D6 → G1/G2/G3 → H2。

---

## 六、近期建议（如果只做三件事）

1. **R1 + R2 + R3 + R5 + R6**：把生产 Agent-only 的 ES、主机命令、Prometheus 即时查询补齐，平台只需公网 9095。
2. **C1-2 + A1 + A2-3/APR-03**：把 P0 可用性硬伤收掉，应用状态和审批执行器真实可用。
3. **RES-01**：统一告警/处理/审批列表，避免后续每加资源类型改三处。

## 七、需要老板拍板

1. ES/主机 SSH 凭据：平台加密存储+隧道下发（快） vs agent 本地配置+平台只存 key（与 DB 一致，推荐生产）。
2. 生产上线优先级：先做 Agent-only 代理（阶段 A），还是先把 P0 可用性（阶段 B）补完。
3. RES-01 统一资源列表是否本轮做（改动面较大，涉及告警/处理/审批三处列表）。
4. 9095 公网暴露方式与源 IP 白名单范围。

---

## 八、进展（2026-12-09 12:15）

- **R1 / R2 / R5 代码已落地**：
  - agent 新增 `ESRequest`、`PromQuery` 扩展方法，能力上报包含这两个标记；
  - `log_sources` 增加 `source`/`cluster_id`（迁移 `p9es1a2b3c4d` 已执行）；
  - `es_client` 统一 `_request`（direct/agent 双路径）；`prometheus_service.query` 在 hub 已连接时走 `PromQuery`；
  - 日志源页面增加接入方式/集群选择；
  - 单测：`tests/test_es_agent_proxy.py`、`tests/test_prom_agent_query.py` 全过。
- **待真机验收**：agent `0.2.22` 镜像需构建/推送并升级测试集群 999025；完成前 R2/R5 只算代码完成。
- **未开工**：R3（主机非交互命令）、R4（主机交互式终端）、R6（安全收口）。

### 2026-12-09 12:20 追加进展

- **R3 主机非交互命令代理已落地**：agent 新增 `ExecHostCommand`（hosts.json + 挂载私钥在 agent 侧 SSH 执行），平台新增 `host_exec_service`，主机监控、应用 JAR 健康探测、vm_change systemctl 均按 `host.source` 分流。
- 单测：`tests/test_host_exec_agent.py` 3/3；`tests.test_host_monitor` / `tests.test_host_r8` 14/14 回归通过；Go `hostagent` 测试通过。
- **R4（主机交互式终端）/ R6（安全收口）仍未开工**；R4 需决定采用「agent 原始 TCP 转发 + 本地端口」还是「直接流式帧」。

### 2026-12-09 12:30 追加进展

- **R4 主机交互式终端代理已落地（代码）**：
  - agent 侧 `HostTerminalStream`：按 hosts.json key 建 SSH PTY，输入/输出/窗口 resize 走隧道；
  - 平台侧 `host_terminal_agent.AgentHostProcess` 包装成伪 asyncssh process，现有录屏、命令拦截、审计、空闲超时逻辑保持不变；
  - 凭据仍只在 agent 侧，平台不下发。
- **限制**：`AGENT_GATEWAY_MODE=remote` 下内部 gRPC 尚未支持双向流，交互终端会明确报错；当前只有 `inproc` 网关可用。若要生产多副本 + 主机终端，需要给 `hub_internal.proto` 增加 bidi RPC（后续项）。
- **R6 部分落地**：生产环境（`ENVIRONMENT=production/prod`）禁止明文 agent 网关；隧道单次请求上限 32MB。9095 源 IP 白名单、限流仍属部署/网络层配置。
- 验证：`tests/test_host_terminal_agent.py` 通过；Go `hostagent` / `cmd/agent` build 通过；api-server 已重启。

### 2026-12-09 12:35 更正（remote 双向流已补）

- 已给 `hub_internal.proto` 增加 `TunnelBidiCall`，`agent-tunnel` 内部 gRPC 支持双向流；`_gateway_bidi_call` 在 remote 模式走 `TunnelBidiCall`，不再拦截主机终端。
- 本地已用假 `hub.bidi_call` 做 gRPC 双向流冒烟：服务端收到首帧参数 + 输入帧，客户端收到 `hello/world` 两段输出，通过。
- R4 仍待 agent `0.2.22` 真机验收；R6 的 9095 源 IP 白名单/限流仍属部署层。
