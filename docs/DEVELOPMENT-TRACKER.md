# AutoHealOps 开发进度跟踪

> 更新：2026-12-04
> 口径：进度 = 已通过的 FR/AC 覆盖比例（初评，按现有代码基线）；不是代码行数。
> 状态：`pending` 待开工 / `in_progress` 进行中 / `blocked` 阻塞 / `done` 完成。
> 说明：百分比为**基线初评**，代码评审/实现后校准；不要用来自我安慰。

---

## 1. 总体进度

| 阶段 | 进度 | 说明 |
|---|---|---|
| Phase 0 文档基线 | 100% | 需求/实现规格/流程已出 |
| Phase 1 地基（A2/A3/A4/C1） | ~29% | 审批/权限有基础，缺泛化/主机应用/幂等/Application |
| Phase 2 统一 Agent + 资源中心 | ~24% | K8s agent 可用；Docker/Host/运行时抽象/向导缺 |
| Phase 3 多 Agent + 工单 | ~30% | 单 Agent 诊断/证据守卫已有；多 Agent/Evidence Bus 缺 |
| Phase 4 Swarm/日志/跨地域 | ~9% | 日志源已有；Swarm/隧道缺 |
| Phase 5 代码/安全/发布 | ~14% | Jenkins 发布已有；代码/安全 Agent 缺 |
| 持续 A5/A6/I | ~40% | CI/审计/加密有基础；SLO/e2e/供应链缺 |

**整体（按任务加权初评）**：约 **27%**。
> 现阶段重点：Phase 1；Phase 2 可并行准备。

---

## 2. 任务进度明细

### Phase 0

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| P0-1 | 架构/需求/实现规格/流程文档 | done | 100% | — | 保持更新 |

### Phase 1

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| A2 | 统一审批引擎 | in_progress | 85% | A3/A4 | 泛化创建/decide/cancel/execute + 审批中心 UI；K8s/VM/发布执行器已接（2026-12-08），真实环境执行联调待做 |
| A2-1 | approvals 泛化模型/迁移 | done | 100% | — | 迁移 `p1a2b2c3d4e5` + 回填 |
| A2-2 | 状态机/四眼/参数哈希 | in_progress | 85% | A2-1 | 统一 decide + 自审批拦截 + params_hash 重算 |
| A2-3 | 执行分发（db/k8s/vm/ticket/release） | in_progress | 90% | A2-2 | 五类执行器全接（2026-12-08）；真实环境执行联调待做 |
| A2-4 | 审批中心 UI | done | 90% | A2-2 | 页面已完成；加签/转办沿用旧页 |
| A3 | 项目权限 PDP | in_progress | 80% | C1 | hosts/db/apps 已接；resources 集群侧沿用原逻辑 |
| A3-1 | `project_hosts`/`project_app_env` | done | 100% | — | 迁移 + 模型 + 绑定 API |
| A3-2 | 主机/应用 ACL | in_progress | 95% | A3-1 | ACL + 项目资源绑定 UI 完成；联调待做 |
| A3-3 | 行级过滤 | in_progress | 75% | A3-2 | hosts/db/applications/agent-endpoints 已过滤 |
| A4 | 一致性与幂等 | in_progress | 60% | — | 工单/审批创建已接 Idempotency-Key；执行幂等已由条件更新保证 |
| A4-1 | 告警 active key | done | 100% | — | 复用 `alerts.dedup_key` 生成列（实现偏差已记录） |
| A4-2 | 工单/审批/执行幂等 | in_progress | 65% | A2 | 工单/外部建单/审批创建已接幂等键 |
| A4-3 | outbox 重试 | in_progress | 90% | — | 首个真实 topic `approval.finished` → 站内通知发起人（2026-12-08）；更多 topic 待接 |
| C1 | Application 模型 | in_progress | 80% | A3 | 后端 + 前端应用中心完成；运行时探测待接 |
| C1-1 | applications 表/模型 | done | 100% | — | 迁移 + 模型 |
| C1-2 | 应用 API/UI | in_progress | 90% | C1-1 | CRUD + 4 runtime 表单；K8s/JAR 真实健康探测已接（2026-12-08），docker/swarm 待 adapter |

### Phase 2

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| A1 | 网关路由清单去环 | in_progress | 75% | — | 静态清单 + strict 已落地；comp发现待接 |
| A1-1 | 生成脚本/静态加载 | done | 100% | — | `scripts/gen_gateway_routes.py` + `edge/routes.json` |
| A1-2 | strict/fail-closed | done | 100% | A1-1 | `GATEWAY_ROUTE_STRICT` 启动即校验 |
| B1 | AgentEndpoint 模型 | in_progress | 70% | A3 | 表/API/K8s 同步已落地；B2 安装向导待做 |
| B2 | 接入向导 | in_progress | 75% | B1/B3 | 向导页面完成；K8s/Host 安装地址 404，需合并到集群/节点接入接口 |
| B3 | Agent runtime 抽象 | pending | 15% | B1 | `internal/runtime` + 适配器 |
| E1 | Docker adapter | pending | 0% | B3/C1 | 容器列表/启停/日志/stats |
| E2 | Host/JAR adapter | pending | 30% | B3/C1 | systemd/JAR 生命周期 |
| C2 | 资源/应用中心 | in_progress | 75% | C1/A3 | 资源总览页 + 应用中心已完成 |
| C3 | 跨域时间线 | in_progress | 95% | C2 | API + 组件/页面 + 应用详情嵌入完成 |

### Phase 3

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| D1 | Orchestrator | pending | 50% | D2/D3 | 调度/合并未做；P1 协议 + P2 护栏 + P3 Context/证据 + P4 收敛已完成（2026-12-08） |
| D2 | Evidence Bus | in_progress | 90% | A2 | 表/API/聚合/保留期 + 去重完成；Agent 实际写入待接 |
| D3 | App/DB Agent | pending | 40% | D2 | 封装现有工具 |
| D4 | 深度诊断报告 | pending | 45% | D1/D3 | 判定 + 补采清单 |
| F2 | 工单审批打通 | in_progress | 85% | A2 | 发起审批/回调/列表已接；关闭联动复用旧闭环 |

### Phase 4

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| E3 | Swarm adapter | pending | 0% | E1/B3 | service/task/node |
| F1 | Log Agent | pending | 35% | D2 | 日志模式/异常聚类 |
| H1 | TCP 隧道 | in_progress | 35% | B3 | agent 侧白名单/拨号/中继完成；hub 流 + API 待接 |
| H2 | 北京/上海验证 | pending | 0% | H1 | 部署/延迟验证 |

### Phase 5

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| G1 | Code Agent | pending | 0% | D2 | 仓库索引/堆栈映射 |
| G2 | Security Agent | pending | 0% | D2 | SAST/SCA/镜像 |
| G3 | 跨域闭环 | pending | 0% | G1/G2 | 统一 trace |
| F3 | 发布审批 | pending | 70% | A2 | `app_release` 执行器已接 Jenkins（2026-12-08）；发布前检查/回滚联动待做 |

### 持续

| ID | 任务 | 状态 | 进度 | 依赖 | 下一步 |
|---|---|---|---|---|---|
| A5 | 安全覆盖面 | in_progress | 55% | — | LLM 出站脱敏已接；轮换/供应链待做 |
| A6 | 可观测/SLO | pending | 30% | — | SLO/OTel/自告警 |
| I1 | e2e/混沌/压测 | pending | 30% | 各功能 | 关键链路 e2e |
| I2 | CI 门禁 | pending | 60% | — | 补 lint/security scan |
| I3 | 文档/Runbook | in_progress | 65% | — | 升级/回滚/故障 Runbook 已补 |

---

## 3. 下一步（按依赖）

### 第一周建议（Phase 1 开工）
1. ~~A3-1 project_hosts/app_env 迁移~~ ✅ 2026-12-06
2. ~~C1-1 applications 表~~ ✅ 2026-12-06
3. ~~A2-1 approvals 泛化迁移~~ ✅ 2026-12-06
4. ~~A4-3 idempotency/outbox 表 + 消费者~~ ✅ 2026-12-06
5. A2-2 状态机/四眼/参数哈希
6. A2-3 执行分发

> 迁移按 A3 → C1 → A2 → A4 顺序，避免字段依赖。
> 2026-12-06 已完成 A3-1 + C1-1（同一迁移 `p1a3c1b2c3d4`），并落地 A3-2 的服务与绑定 API、C1-2 的后端 CRUD。

### 第二周建议
6. A2-3 执行分发
7. A3-2 主机/应用 ACL
8. A4-1 告警 active key
9. C1-2 应用 API/UI
10. A1-1 静态 routes.json

---

## 4. 进度校准规则

- 每完成一个任务：按 AC 勾选，更新百分比。
- 百分比 = 已通过 AC 数 / 总 AC 数（没有 AC 的任务按 FR 拆）。
- 代码评审后校准；不接受“感觉差不多”。
- 阻塞任务标 `blocked`，写原因/需要谁。
- 每周/每 Phase 结束复盘一次。

---

## 5. 当前阻塞/风险

| 项 | 状态 | 说明 |
|---|---|---|
| 无阻塞 | — | 可以按 Phase 1 开工 |
| 迁移顺序 | 注意 | A3→C1→A2→A4，避免外键/字段依赖 |
| K8s 回归 | 注意 | B3 抽象必须保持现有 agent 行为 |
| 新依赖 | 红线 | Docker 用标准库 net/http，不引 SDK |

---

*进度是活的；每次提交后更新本文。*
