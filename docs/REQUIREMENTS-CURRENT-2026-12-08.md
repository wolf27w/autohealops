# AutoHealOps 当前需求总表（2026-12-08）

> 原则：**同一对象只有一个入口/一套模型**。新增需求先查重，能合并到现有功能就不新开。
> 状态：done / in_progress / pending / 挂账（卡外部条件）。

## 一、本轮已完成（可直接验收）

| 需求 | 结果 |
|---|---|
| R1 故障处理 Run 模型 | `diagnosis_runs` / `agent_steps` + 服务/API |
| R2 告警自动建 Run | dedup_key 去重 + 30 分钟冷却 + 告警恢复自动收口 |
| R3 手动 Run | 描述自动识别资源类型、解析 namespace/name |
| R4 Run 列表/详情 | `/runs`、`/runs/:id`、5s 轮询 |
| R5 报告内追问 | 会话绑定 run_id，详情页追问抽屉 |
| R6 重跑/重建 | rerun 克隆新 Run；rebuild 生成 k8s_change 审批单 |
| R7 下线旧助手 | 导航下线 + 旧地址重定向；历史会话迁移归档（默认隐藏） |
| P1 Agent 消息协议 | AgentCall + `/runs/{id}/agent-calls` |
| P2 预算护栏 | 深度≤2 / 调用≤10 / 300s / 80k Token |
| P3 IncidentContext + 证据去重 | `/runs/{id}/context` + findings dedup_key |
| P4 Lead 收敛 | 证据充分性评分（默认阈值 80%）+ 缺口标注 |
| A2-3 审批执行器 | k8s_change / vm_change / app_release 全接 |

## 二、待开发（去重后）

### P0 收尾（影响可用性）

| 项 | 缺口 | 处理口径 |
|---|---|---|
| C1-2 应用健康探测 | 应用中心状态恒为 unknown | 按 runtime 探测：K8s ready / docker ps / systemd active |
| B2 安装产物 | `/install/agent.yaml`、`/install/agent.sh` 404 | **合并**到 `/api/v1/clusters/{id}/agent/install.yaml` 与节点接入，不新开路径 |
| A4-3 outbox | 零业务 topic | 先接 `ticket_created → 通知` 一个真实 topic |
| A1 网关上线验证 | 静态清单已落地，真实环境未验 | 测试环境验证 strict/fail-closed |
| A2-3 联调 | 执行器已接，未真机跑 | 测试环境各跑一单审批 |

### P1 核心能力

| ID | 需求 | 备注 |
|---|---|---|
| P5 | 全链路 trace（调用树/参数/返回/耗时/Token） | 与 `agent_steps`、`trace_id` 合并，不新建模型 |
| P6 | 类型驱动能力路由（K8s exec / docker exec / journalctl / JDBC / SSH） | 作为统一 Tool 路由层 |
| B3 | Agent runtime 抽象 | E1/E2/E3 前置 |
| E1 | Docker adapter | 容器列表/启停/日志/stats/exec |
| E2 | Host/JAR adapter | systemd 生命周期 + JAR 进程 |
| E3 | Swarm adapter | service/task/node |
| E4 | 应用生命周期 | 跨 runtime 启停/发布/回滚 |
| B4 | 证书/版本管理 | 90 天续期 + CRL |
| D3 | App/DB Agent 封装 | 工具已齐，封装成 Agent |
| D4 | 深度诊断报告 | 根因/证据/回滚 |
| F1 | 日志模式挖掘/异常聚类 | 采集与告警已有 |
| H1 | TCP 隧道 hub/API 侧 | agent 侧已完成 |
| A5 | 凭据轮换 / 供应链 | 脱敏已做 |
| A6 | SLO / OTel / 平台自告警 | — |
| F3 | 发布前检查/回滚联动 | 审批执行器已接 |

### P2/P3 远期

D5 Host/Docker/Log Agent｜D6 Code/Security Agent｜G1 Code Agent｜G2 Security Agent｜G3 跨域闭环｜H2 跨地域验证｜I1 e2e/混沌｜I2 CI lint/安全扫描

## 三、必须合并的重复项（先合并再开发）

| 重复点 | 现状 | 合并方案 |
|---|---|---|
| 巡检 | 巡检报告 + 旧主动巡检会话 | 已停用主动巡检；只保留巡检报告，异常走告警→Run |
| 审批入口 | 自愈规则与审批 / 审批中心 / 执行明细 | 合并为「审批」一个入口，内部 Tab（待办/规则/执行记录） |
| 资源列表 | 资源中心 vs 平台→项目资源 | 项目资源只做授权绑定，不再重复列表 |
| 诊断入口 | 故障处理 / 诊断质量评估 / Agent 轨迹 | 故障处理已并入「告警处理」Tab；诊断质量评估、Agent 轨迹收进详情或平台报表 |
| 安装入口 | B2 向导 vs 集群 Agent 接入 | ✅ 已统一（2026-12-08）：K8s 走集群接入接口；Host 无脚本时明确提示，不再输出 404 命令 |

## 四、挂账（卡外部条件）

- R17 库 CDC 同步（先同步后迁移）
- R41 vm-app 方向未定
- R49 / A6 / P4 卡部署窗口
- Oracle 全链路无实机验证
- `/install` 产物与真实 agent 联调需要目标环境

## 五、建议顺序

1. 合并重复入口（审批、资源、安装）
2. P5 trace + P6 能力路由（Run 真正可编排）
3. B3 + E1/E2（Docker/Host 接入）
4. 其余按 P1 → P2/P3

## 六、需求变更规则

- 新需求先查：是否已有对象/入口/模型可承载；能合并不新建。
- 同一对象只保留一个列表页；监控/诊断/配置进详情 Tab。
- 配置项跟随对象，不设“配置大杂烩”。
- 需求定稿后再写代码；变更记录在本文件。


---

## 七、开发顺序（2026-12-08 定稿）

排序原则：**先消重复入口 → 再补可用性硬伤 → 再做 Agent 编排 → 再扩多运行时 → 最后远期能力**。
同一阶段内按「依赖少、能立刻验收」优先。

### 阶段 A：合并收口（不新增功能，先把入口收干净）

| 顺序 | 任务 | 为什么先做 |
|---|---|---|
| A-1 | 审批入口合并：自愈规则与审批 / 审批中心 / 执行明细 → 一个「审批」入口 + Tab | 三个入口同一对象，先合并不然后面每加功能都要改三处 |
| A-2 | 资源入口去重：平台→项目资源只保留授权绑定，不再重复列表 | 同一对象一个列表页 |
| A-3 | 诊断类入口收口：诊断质量评估 / Agent 轨迹 → 告警处理或 Run 详情 | 减少「这边一个那边一个」 |
| A-4 | 安装入口合并：B2 向导统一到集群/节点接入接口（消掉 `/install` 404） | ✅ 已完成：K8s 用 `/api/v1/clusters/{id}/agent/install.yaml`；Host 明确提示暂不支持 |

### 阶段 B：P0 可用性（每项都能独立验收）

| 顺序 | 任务 | 验收 |
|---|---|---|
| B-1 | 应用健康探测（K8s ready / docker ps / systemd active） | 应用中心状态不再恒为 unknown |
| B-2 | outbox 接真实 topic（ticket_created → 通知） | 建单后能收到通知，outbox 有消费记录 |
| B-3 | A1 网关 strict 上线验证 | 测试环境缺路由启动失败、正常路由 200 |
| B-4 | A2-3 审批执行器真机联调（k8s/vm/release 各一单） | 审批通过后真实执行成功并有审计 |
| B-5 | DB 双账号按环境分流（见第八节） | 生产强制采集/执行分离；测试允许单账号 |

### 阶段 C：Agent 编排收口（让 Run 真正会处理）

| 顺序 | 任务 | 依赖 |
|---|---|---|
| C-1 | P5 全链路 trace（调用树/参数/耗时/Token） | P1/P2 已就绪 |
| C-2 | P6 类型驱动能力路由（K8s/docker/journalctl/JDBC/SSH） | P3/P4 已就绪 |
| C-3 | D3 App/DB Agent 封装 | C-2 |
| C-4 | D4 深度诊断报告（根因/证据/回滚） | C-3 + P3 |

### 阶段 D：多运行时（B3 是总前置）

| 顺序 | 任务 | 依赖 |
|---|---|---|
| D-1 | B3 Agent runtime 抽象（`internal/runtime`） | 无 |
| D-2 | E1 Docker adapter | D-1 |
| D-3 | E2 Host/JAR adapter | D-1 |
| D-4 | E3 Swarm adapter | D-1 |
| D-5 | E4 应用生命周期（跨 runtime 启停/发布/回滚） | D-2/D-3/D-4 |

### 阶段 E：安全与稳定性

| 顺序 | 任务 |
|---|---|
| E-1 | B4 证书 90 天续期 + CRL |
| E-2 | A5 凭据轮换 / 镜像扫描 / SBOM / 签名 |
| E-3 | A6 SLO 看板 / OTel / 平台自告警 |
| E-4 | F3 发布前检查 + 回滚联动 |

### 阶段 F：远期

H1 隧道 hub 侧 → H2 跨地域验证 → F1 日志模式挖掘 → D5/D6 Agent → G1–G3 代码/安全闭环 → I1 e2e/混沌 → I2 CI 安全扫描。

### 不排期（挂账，卡外部条件）

R17 库 CDC、R41 vm-app 方向、R49/A6/P4 部署窗口、Oracle 无实机验证、真实 agent 联调环境。


---

## 八、需求：统一资源模型 + DB 双账号按环境分流（2026-12-08 定，待开发）

### 8.1 统一资源模型（替代“按资源分家”）

**口径**：告警、处理（Run）、审批都只有一套列表，资源类型是单据字段，不是入口。

| 要求 | 说明 |
|---|---|
| FR-8.1.1 | 告警/处理/审批列表统一展示 `resource_type`（k8s/docker/vm/db）+ 资源对象 + 项目 |
| FR-8.1.2 | 不再保留“K8s 诊断 / 数据库诊断 / 主机诊断”独立入口；诊断均为 Run 详情内的能力 |
| FR-8.1.3 | 能力按资源类型收敛（K8s delete/restart/rollback；Docker restart/stop；VM systemctl；DB 只读查询/审批写） |
| FR-8.1.4 | 权限仍按项目 + 资源范围校验，不因合并列表而放宽 |

**AC**：同一故障在告警、处理、审批三处都能按 `resource_id` 互跳；列表可按资源类型筛选；不存在按资源类型分裂的重复列表页。

### 8.2 DB 双账号设计

**模型**：一个 `db_connections` 资源，两套凭据（复用现有字段）：

| 角色 | 字段 | 用途 |
|---|---|---|
| collector（只读） | `readonly_username` / `readonly_password_encrypted` | 采集、慢 SQL、诊断、EXPLAIN、锁等待 |
| executor（执行） | `username` / `password_encrypted` | 仅审批通过后的写/DDL 执行 |

**关键规则**：

- FR-8.2.1：采集/诊断路径**只能**取 collector；连接建立后设置会话只读（MySQL: `SET SESSION TRANSACTION READ ONLY`）
- FR-8.2.2：审批执行路径**只能**取 executor；执行前校验审批状态 + `params_hash`
- FR-8.2.3：采集/诊断路径永远不允许回退到 executor
- FR-8.2.4：**生产环境**（`env_tag` 为 prod/production/生产）必须配置两套账号；缺 executor 时：DB 写审批**创建即拒绝**，只允许出「变更建议单」
- FR-8.2.5：**测试/UAT 环境**允许单账号：未配置 executor 时，审批执行可回退到 collector 账号（需显式允许，默认允许）
- FR-8.2.6：非生产环境回退必须写审计（`db.execute.fallback`），并在审批结果里标注“使用单账号执行”
- FR-8.2.7：executor 账号最小权限：只给目标库/表 DML，DDL 单独授权；禁止 GRANT/FILE/`*.*`
- FR-8.2.8：两套密码均 AES-GCM 加密、永不下发前端；只回显用户名和 `has_password`
- FR-8.2.9：数据库详情页分别提供「采集账号 / 执行账号」的测试连接与轮换
- FR-8.2.10：executor 认证失败 → 审批 failed，不自动重试、不回退 collector（生产）；测试环境也不得静默回退，需显式开关

**环境判定**：以连接 `env_tag` 为准；为空时按“非生产”处理但需在 UI 提示补全。

**AC**：

1. 生产连接只配一个账号时，DB 写审批创建失败并提示“生产需配置执行账号”
2. 测试连接只配一个账号时，审批可执行，审计记录 `fallback`
3. 采集/诊断全部走 collector；即使 executor 有写权限也碰不到采集路径
4. 审批执行走 executor；executor 失败时审批 failed，数据无变更
5. 两套凭据可独立测试、独立轮换

### 8.3 现状与改造点

- 现状：模型已有 `readonly_username/password`；`db_collector`、`db_slow_event_service`、MySQL/PG/Oracle 方言已按 `readonly` 参数取账号；缺“生产强制分离 + 审批执行显式取 executor + 测试回退开关 + 审计”
- 改造：
  1. 统一 `get_db_connection(conn_id, purpose)`（collect/diagnose/execute）
  2. 生产校验：保存连接/创建 DB 审批时检查 executor 是否存在
  3. 审批执行器改为 `purpose=execute`；测试环境按开关回退
  4. 审计增加 `db.execute` / `db.execute.fallback`
  5. 前端数据库详情页双账号区（状态/测试/轮换）


---

## 九、需求台账（按域，2026-12-08 整理）

状态：done / partial / pending / 挂账。
优先级：P0 影响可用性；P1 核心能力；P2 完善；P3 远期。

### 9.1 资源与入口

| ID | 需求 | 优先级 | 状态 | 验收 |
|---|---|---|---|---|
| RES-01 | 告警/处理/审批统一列表，`resource_type` 为字段 | P0 | pending | 三处可按资源类型筛选、可按 resource_id 互跳 |
| RES-02 | 审批三入口合并（自愈规则审批/审批中心/执行明细） | P1 | done | 只剩一个「审批」入口 + Tab（2026-12-08） |
| RES-03 | 项目资源只做授权绑定，不重复列表 | P1 | done | 已核实：左侧项目、右侧概览/主机/应用绑定，无重复资源管理列表 |
| RES-04 | 诊断质量评估/Agent 轨迹收进详情或报表 | P2 | done | 已合并为「诊断分析」一个入口（轨迹/质量/时间线 Tab） |
| RES-05 | 应用健康探测（K8s/docker/systemd） | P0 | partial | K8s（Deployment/Pod）与 JAR（systemd）已接；docker/swarm 待 adapter |
| RES-06 | 资源中心/应用中心 CRUD、时间线 | P1 | done | 已有页面与 API |

### 9.2 告警与处理

| ID | 需求 | 优先级 | 状态 | 验收 |
|---|---|---|---|---|
| ALR-01 | 告警去重/合并/冷却/恢复收敛 | P0 | done | 同故障不刷屏，恢复自动关闭 |
| ALR-02 | 告警自动建 Run（dedup_key + 冷却 + 收口） | P0 | done | 告警进入后生成 Run，恢复后 Run resolved |
| ALR-03 | 日志告警扫描与规则优先级 | P1 | done | 日志命中可建告警/工单 |
| RUN-01 | Run/Step 模型与状态机 | P0 | done | diagnosis_runs/agent_steps |
| RUN-02 | 手动 Run + 资源类型识别 | P1 | done | 描述可自动识别并解析对象 |
| RUN-03 | Run 列表/详情/追问/重跑/重建 | P1 | done | 页面与接口可用 |
| RUN-04 | P5 全链路 trace（调用树/参数/耗时/Token） | P1 | done | `GET /runs/{id}/trace`：parent_step_id 树 + 参数/返回/耗时/Token 汇总（2026-12-08） |
| RUN-05 | P6 类型驱动能力路由（k8s/docker/journalctl/JDBC/SSH） | P1 | done | `/runs/{id}/capabilities` + `check`；docker 标 unavailable（等 E1）（2026-12-08） |
| RUN-06 | D3 App/DB Agent 封装 | P1 | done | `POST /runs/{id}/agents/{app|db}/collect`：只读工具→Step+findings（2026-12-08） |
| RUN-07 | D4 深度诊断报告（根因/证据/回滚） | P1 | done | `GET /runs/{id}/report`：根因/证据/时间线/缺口/回滚 + Markdown（2026-12-08） |

### 9.3 审批与数据库

| ID | 需求 | 优先级 | 状态 | 验收 |
|---|---|---|---|---|
| APR-01 | 统一审批引擎（biz_type/四眼/params_hash/执行分发） | P0 | done | 七类 biz_type 全注册 |
| APR-02 | k8s/vm/release 执行器 | P0 | done | 三类动作可执行 |
| APR-03 | 执行器真机联调（各一单） | P0 | pending | 审批通过后真实执行成功 + 审计 |
| APR-04 | F3 发布前检查 + 回滚联动 | P1 | partial | 发布审批含检查项与回滚 |
| DB-01 | 采集/执行双账号按环境分流 | P0 | done | 生产强制分离（审批创建/执行双重校验）；测试可单账号 + fallback 审计（2026-12-08） |
| DB-02 | DB 只读模式下出「变更建议单」 | P1 | pending | 无执行账号时不产生可执行审批 |
| DB-03 | 慢 SQL / 巡检 / 诊断 | P1 | done | 采集、报告、逐条优化可用 |
| DB-04 | Oracle 全链路验证 | P2 | 挂账 | 需实机 |

### 9.4 Agent 运行时与基础设施

| ID | 需求 | 优先级 | 状态 | 验收 |
|---|---|---|---|---|
| RT-01 | B3 Agent runtime 抽象 | P1 | pending | `internal/runtime` 可切 k8s/docker/host |
| RT-02 | E1 Docker adapter | P1 | pending | 容器列表/启停/日志/stats/exec |
| RT-03 | E2 Host/JAR adapter | P1 | pending | systemd/JAR 生命周期 |
| RT-04 | E3 Swarm adapter | P2 | pending | service/task/node |
| RT-05 | E4 应用生命周期 | P1 | pending | 跨 runtime 启停/发布/回滚 |
| RT-06 | B4 证书 90 天续期 + CRL | P1 | pending | 到期前自动续期，可吊销 |
| RT-07 | H1 TCP 隧道 hub/API 侧 | P2 | partial | 平台侧可发起隧道连接 |
| INF-01 | A4-3 outbox 接真实 topic | P0 | done | `approval.finished` → 站内通知发起人，已冒烟（sent=1） |
| INF-02 | A1 网关 strict 上线验证 | P0 | pending | 缺路由拒绝启动 |
| INF-03 | A5 凭据轮换/镜像扫描/SBOM/签名 | P1 | partial | 供应链检查接入 CI |
| INF-04 | A6 SLO/OTel/平台自告警 | P1 | pending | SLO 看板与自监控 |
| INF-05 | I2 CI lint/依赖漏洞扫描 | P2 | partial | CI 有 eslint/漏洞扫描 |
| INF-06 | I3 Runbook 补全 | P2 | partial | 升级/回滚/故障手册齐全 |

### 9.5 远期

| ID | 需求 | 优先级 | 状态 |
|---|---|---|---|
| FAR-01 | D5/D6 Host/Docker/Log/Code/Security Agent | P2 | pending |
| FAR-02 | G1–G3 代码/安全/跨域闭环 | P2 | pending |
| FAR-03 | H2 北京/上海跨地域验证 | P2 | 挂账 |
| FAR-04 | I1 e2e/混沌/压测 | P2 | pending |
| FAR-05 | F1 日志模式挖掘/异常聚类 | P2 | pending |

### 9.6 挂账（不排期）

R17 库 CDC、R41 vm-app 方向、R49/A6/P4 部署窗口、Oracle 实机、真实 agent 联调环境。
