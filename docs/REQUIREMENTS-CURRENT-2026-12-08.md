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
| 安装入口 | B2 向导 vs 集群 Agent 接入 | 统一到集群/节点接入接口 |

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
| A-4 | 安装入口合并：B2 向导统一到集群/节点接入接口（消掉 `/install` 404） | 现在向导命令是死的，属于假功能 |

### 阶段 B：P0 可用性（每项都能独立验收）

| 顺序 | 任务 | 验收 |
|---|---|---|
| B-1 | 应用健康探测（K8s ready / docker ps / systemd active） | 应用中心状态不再恒为 unknown |
| B-2 | outbox 接真实 topic（ticket_created → 通知） | 建单后能收到通知，outbox 有消费记录 |
| B-3 | A1 网关 strict 上线验证 | 测试环境缺路由启动失败、正常路由 200 |
| B-4 | A2-3 审批执行器真机联调（k8s/vm/release 各一单） | 审批通过后真实执行成功并有审计 |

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
