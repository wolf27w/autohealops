# AutoHealOps 开发需求与任务拆解

> 依据：`docs/ARCHITECTURE.md`（架构与业务全景）。
> 本文只做需求整理、任务拆解、依赖与开发顺序，不含实现。
> 估算口径：按 1–2 名开发 + AI 辅助估算，单位「人日」；实际按团队调整。

---

## 1. 开发目标

把当前平台从“单 Agent + 工具 + 执行闭环”演进为：

1. **统一入口 + 统一权限 + 统一审批**
2. **一个 Agent 接入，多运行时（K8s/Docker/Swarm/VM/JAR）**
3. **多专业 Agent 协同诊断 + 深度根因**
4. **环境/数据库/代码/安全四类闭环**
5. **可观测、可测试、可回滚**

---

## 2. 工作包（Workstream）

| 代号 | 工作包 | 目标 |
|---|---|---|
| A | 架构加固 | 路由清单、审批、权限、幂等、安全、可观测 |
| B | 统一 Agent 接入 | 一个二进制 + runtime_type + 安装向导 |
| C | 应用/资源中心 | Application 模型、统一视图、跨域时间线 |
| D | 多 Agent 诊断 | Orchestrator + Evidence Bus + 专业 Agent |
| E | 运行时扩展 | Docker / Host-JAR / Swarm |
| F | 日志/工单/发布 | Log Agent、工单审批、发布审批 |
| G | 代码/安全 | Code Agent、Security Agent、跨域闭环 |
| H | 跨地域 | 通用 TCP 隧道 + 目标白名单 |
| I | 测试/交付 | e2e、混沌、CI、镜像、文档 |

---

## 3. 需求清单

> 优先级：P0（必须先做）/ P1（核心）/ P2（扩展）/ P3（远期）
> 状态：✅ 已有 / 🟡 部分 / 🟠 新增

### A. 架构加固

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| A1 | 网关路由清单去环 | gateway 启动加载构建期 manifest；api-server `/internal/routes` 作为热更新 | 无 | api-server 未启动时 gateway 仍按静态清单拒绝未知路由，不回退前缀放行 | P0 | 3 |
| A2 | 统一审批引擎 | `ApprovalRequest`(biz_type) + `ApprovalFlow` + 执行分发；DB 审批迁移 | A3、A4 | 告警/DB/K8s/VM/工单/发布同一收件箱；四眼+参数哈希 | P0 | 8 |
| A3 | 项目权限 PDP + 资源归属 | `ProjectHost`、`ProjectAppEnv`；统一 `(用户,项目,资源,动作)`；行级过滤 | C1 | K8s/VM/DB/应用读写都按项目权限；越权用例全失败 | P0 | 8 |
| A4 | 一致性与幂等 | 唯一键、幂等键、条件更新、Redis 锁续期、outbox/DLQ | 无 | 重复告警/建单/审批/执行均幂等；崩溃可补发 | P0 | 6 |
| A5 | 安全覆盖面 | SSRF allowlist、PII 脱敏、密钥轮换、供应链扫描、证书生命周期、exec 审批 | 无 | URL 白名单；脱敏测试；证书吊销踢线；exec 审计 | P0 | 10 |
| A6 | 可观测/测试/交付 | SLO、OTel、自告警、e2e、镜像 digest/GitOps | I1 | 有 SLO 看板、e2e 全绿、镜像可复现 | P1 | 10 |

### B. 统一 Agent 接入

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| B1 | AgentEndpoint 模型 | runtime_type(k8s/docker/swarm/host)、project/env/status/token/version/target_json | A3 | 一个模型承载所有运行时接入 | P0 | 3 |
| B2 | 接入向导 | 选择运行时 → 生成安装命令/清单（K8s/Docker/Swarm/Host） | B1 | 向导可生成 4 种安装方式；agent 能连回 | P0 | 5 |
| B3 | agent runtime 抽象 | 同一二进制 `--runtime`；k8s/docker/host 适配器 | B1 | 一个二进制可起 4 种角色；K8s 现有能力不回归 | P0 | 8 |
| B4 | 证书/版本管理 | 证书绑定 cluster_id、吊销踢线、版本上报/升级 | B1 | 吊销后 agent 立即断开；版本可见 | P1 | 5 |

### C. 应用/资源中心

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| C1 | Application 模型 | runtime_type + target_json + project_id + env + health/log/config | A3 | 4 种 runtime 的应用可登记/查询 | P0 | 5 |
| C2 | 资源中心/应用中心 | 统一列表 + 筛选（项目/环境/运行时） | C1 | 一个页面看集群/DB/主机/应用 | P0 | 6 |
| C3 | 跨域时间线 | alert→diagnosis→approval→execution→ticket→audit | C2 | 任一对象可看完整 trace 时间线 | P0 | 5 |

### D. 多 Agent 诊断

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| D1 | Orchestrator | 调度专业 Agent、合并证据、控制预算 | D2 | 一起事件能按需调用多个 Agent | P1 | 8 |
| D2 | Evidence Bus + Finding schema | 结构化证据存储/读写/置信度 | A2 | Agent 只读写证据，不互调 | P1 | 6 |
| D3 | App Agent / DB Agent | 把现有工具封装为专业 Agent | D2 | 两个 Agent 能独立产出 Finding | P1 | 8 |
| D4 | 深度诊断报告 | 根因+证据链+方案+风险；证据不足补采清单 | D3 | 不满足判定不出结论 | P1 | 6 |
| D5 | Host/Docker Agent、Log Agent | 运行时/日志证据 | E1、F1 | 能把容器/主机/日志证据汇入 | P2 | 10 |
| D6 | Code Agent、Security Agent | 代码/安全证据 | G1、G2 | 能把变更/漏洞证据汇入 | P3 | 15 |

### E. 运行时扩展

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| E1 | Docker 单机 adapter | 容器列表/启停/重启/日志/stats/exec；socket proxy 白名单 | B3 | 一台 VM 的容器可管理 | P1 | 8 |
| E2 | Host/JAR adapter | systemd/进程启停、状态、日志、JVM 指标 | B3 | JAR 应用可启停/看日志/看 JVM | P1 | 8 |
| E3 | Swarm adapter | manager 上 service/task/node、扩缩/更新/回滚 | E1 | 整个 Swarm 可管理 | P2 | 10 |
| E4 | 应用生命周期 | 应用级启停/发布/回滚（跨 runtime） | C1、E1/E2/E3 | 应用页可执行生命周期操作 | P2 | 8 |

### F. 日志/工单/发布

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| F1 | Log Agent | 日志模式挖掘、异常聚类、告警关联 | 现有日志源 | 能输出日志异常 Finding | P2 | 8 |
| F2 | 工单与审批双向打通 | 工单发起审批、审批回写、关闭联动 | A2 | 工单/审批状态一致 | P1 | 6 |
| F3 | 发布审批 | Jenkins/K8s 发布接入统一审批 | A2 | 发布单可审批/执行/回滚 | P2 | 6 |

### G. 代码/安全

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| G1 | Code Agent | 仓库索引、构建产物、堆栈→代码、变更关联 | 代码仓访问 | 告警能关联到变更/代码行 | P3 | 15 |
| G2 | Security Agent | SAST/SCA/镜像/配置/暴露面 | 扫描工具 | 能输出风险 Finding/工单 | P3 | 15 |
| G3 | 跨域闭环 | 代码变更→构建→部署→告警→安全 | G1、G2 | 一条链路串起来 | P3 | 10 |

### H. 跨地域

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| H1 | 通用 TCP 隧道 | agent 加 TcpTunnel + 目标白名单；平台本地端口映射 | B3 | ES/Jenkins/Web 可经隧道访问 | P2 | 10 |
| H2 | 北京/上海部署验证 | 隧道/专线二选一；延迟/断线重连 | H1 | 上海服务在平台可用 | P2 | 5 |

### I. 测试/交付

| ID | 需求 | 范围 | 依赖 | 验收 | 优先级 | 估算 |
|---|---|---|---|---|---|---|
| I1 | e2e/集成/混沌/压测 | 审批/权限/危险动作/DB/工单/agent 断连 | 各功能 | 关键链路 e2e 全绿；混沌可恢复 | P1 | 12 |
| I2 | CI 门禁 | lint/type/test/security scan | 无 | PR 必须过门禁 | P1 | 3 |
| I3 | 文档/Runbook | 部署/故障/回滚/值班 | 无 | 关键故障有手册 | P1 | 4 |

---

## 4. 任务拆解（按工作包）

### A1 网关路由清单去环
- A1-1 生成脚本：从 `app.routes` 生成 `routes.json`（构建期）
- A1-2 gateway 启动加载 `routes.json`；失败时 fail-closed（不是前缀放行）
- A1-3 api-server `/internal/routes` 保留为热更新，60s 刷新
- A1-4 测试：api-server 未启动、路由新增、method 不匹配

### A2 统一审批引擎
- A2-1 `ApprovalRequest` 模型 + 迁移（biz_type/biz_id/project_id/params_hash）
- A2-2 `approval_engine`：状态机、四眼、参数哈希、超时升级
- A2-3 执行分发：db/k8s/vm/ticket/release
- A2-4 DB 审批迁移/兼容（旧 `db_approval_requests`）
- A2-5 审批中心 UI（biz_type tabs、项目筛选、批量）
- A2-6 测试：并发审批、参数篡改、旧单据

### A3 项目权限 PDP
- A3-1 `ProjectHost`、`ProjectAppEnv` 模型 + 迁移
- A3-2 统一 `permission_service`（资源+动作+项目）
- A3-3 行级过滤中间件/查询封装
- A3-4 K8s/VM/DB/应用路由接入
- A3-5 测试：跨项目越权、空 namespace、项目用户

### A4 一致性与幂等
- A4-1 告警唯一键/幂等键
- A4-2 工单建单幂等
- A4-3 审批条件更新 + 幂等
- A4-4 outbox 表 + 消费者/重试
- A4-5 压测/并发测试

### A5 安全覆盖面
- A5-1 URL allowlist（Jenkins/ES/Prometheus/Webhook）
- A5-2 LLM 输入脱敏（secret/PII）
- A5-3 密钥轮换/KMS 接入
- A5-4 供应链扫描/SBOM
- A5-5 证书绑定/吊销/到期
- A5-6 exec 审批/审计

### B 统一 Agent
- B1-1 `AgentEndpoint` 模型 + 迁移
- B2-1 接入向导（4 种运行时）
- B2-2 安装命令模板（K8s/Docker/Swarm/Host）
- B3-1 agent `--runtime` 抽象
- B3-2 docker adapter 骨架
- B3-3 host adapter 骨架
- B4-1 证书绑定/吊销/版本

### C 应用/资源中心
- C1-1 Application 模型 + 迁移
- C1-2 应用登记/查询 API
- C2-1 资源中心 UI
- C2-2 应用中心 UI
- C3-1 时间线 API
- C3-2 时间线 UI

### D 多 Agent
- D1-1 Orchestrator 骨架
- D2-1 Evidence Bus 模型/存储
- D2-2 Finding schema
- D3-1 App Agent
- D3-2 DB Agent
- D4-1 深度诊断报告格式
- D4-2 证据充分性判定

### E 运行时
- E1-1 Docker API client（socket proxy）
- E1-2 容器操作/日志/stats/exec
- E2-1 systemd/进程管理
- E2-2 JVM 指标
- E3-1 Swarm API client
- E3-2 service/task/node
- E4-1 应用生命周期

### F/G/H/I
- 按需求清单逐项拆，原则同上：模型→服务→API→UI→测试。

---

## 5. 开发先后顺序（里程碑）

> 依赖原则：先地基（权限/审批/幂等/Agent 模型），再运行时/多 Agent，最后代码/安全。

### Phase 0：启动（1 周）
- 冻结架构（`docs/ARCHITECTURE.md`）
- 建任务板（本文）
- A1 设计、A2/A3 RFC、I2 CI 基础
- 产出：任务拆解确认、接口/模型草案

### Phase 1：地基（3–4 周）
- A2 统一审批引擎
- A3 项目权限 PDP + ProjectHost/ProjectAppEnv
- A4 一致性与幂等
- C1 Application 模型
- 产出：统一审批 + 项目权限 + 幂等 + 应用模型

### Phase 2：统一 Agent + 资源中心（3–4 周）
- B1/B2/B3 统一 Agent 接入 + K8s/Docker/Host adapter
- E1 Docker、E2 Host/JAR
- C2/C3 资源中心/应用中心/时间线
- A1 网关清单去环（可与 B 并行）
- 产出：一个 Agent 接 4 种运行时；统一资源/应用视图

### Phase 3：多 Agent 诊断 + 工单（3–4 周）
- D1 Orchestrator、D2 Evidence Bus、D3 App/DB Agent、D4 深度诊断
- F2 工单与审批打通
- 产出：多 Agent 骨架 + 深度根因 + 工单闭环

### Phase 4：Swarm + 日志 + 跨地域（3–4 周）
- E3 Swarm
- F1 Log Agent
- H1/H2 通用隧道 + 部署验证
- 产出：Swarm/日志/跨地域可用

### Phase 5：代码/安全 + 发布（4–6 周）
- G1 Code Agent、G2 Security Agent、G3 跨域闭环
- F3 发布审批
- 产出：代码/安全闭环

### 持续
- A5 安全覆盖面（Phase 1 起穿插）
- A6/I1/I3 可观测/测试/文档（全程）

---

## 6. 并行策略（文件边界）

**可并行**
- B3（agent Go）与 C2（前端）
- D2（Evidence Bus）与 E1（Docker adapter）
- F1（Log Agent）与 E3（Swarm）
- A5（安全）与 A6/I（测试/交付）

**不要并行（同一文件/迁移链）**
- `api-server/app/main.py`、`models/__init__.py`、迁移链
- `frontend/src/App.tsx`、`MainLayout.tsx`、`services/api.ts`
- 审批/权限/告警核心服务（同一批表）
- 公共接线由父会话/单一 owner 收口

---

## 7. 风险与前置条件

| 风险 | 影响 | 应对 |
|---|---|---|
| 审批/权限迁移影响在途单据 | 业务中断 | 双写/兼容期 + 回滚开关 |
| Docker/Swarm socket 安全 | 主机/集群被接管 | socket proxy + 目标白名单 + 审批 |
| 多 Agent 成本/延迟 | 费用/超时 | 事件预算、模型路由、缓存 |
| 代码/安全 Agent 依赖外部工具 | 供应链/资源 | 先只读、后自动修复；工具选型先评审 |
| 跨地域隧道 | 网络/安全 | 先专线/VPN，后通用隧道 |
| 并行改同一文件 | 静默覆盖 | 文件边界 + 单一 owner |

---

## 8. Definition of Done

每个任务完成必须满足：

1. 代码 + 单元/集成测试
2. 数据库迁移（如涉及）+ 回滚方案
3. 接口/模型文档更新
4. 权限/审计/错误处理
5. 不影响现有功能（回归）
6. 关键链路 e2e/冒烟
7. 部署/回滚步骤

---

## 9. 建议的第一批任务（可直接开工）

1. **A2 统一审批引擎**（先做模型 + 状态机 + DB 审批迁移）
2. **A3 项目权限 PDP + ProjectHost/ProjectAppEnv**
3. **A4 幂等/唯一键**
4. **C1 Application 模型**
5. **A1 网关清单去环**

> 这 5 项是后续所有工作的地基；建议 Phase 1 一次做完。

---

*本文是开发计划基线；任务状态以任务板为准。*
