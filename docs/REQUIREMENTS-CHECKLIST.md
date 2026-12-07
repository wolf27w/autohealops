# AutoHealOps 需求清单（可执行版）

> 基线：`docs/DEVELOPMENT-REQUIREMENTS.md`（SRS）。
> 本文件是**索引/清单**，不替代 FR/AC；实现前仍以 SRS + 对应 Phase 规格为准。
> 更新：2026-12-04。

---

## 0. 状态图例

| 标记 | 含义 |
|---|---|
| ✅ | 已实现并通过验收 |
| 🟡 | 部分实现，缺项明确 |
| 🟠 | 未实现 |
| 📄 | 只有文档/设计，未落代码 |
| ⏸ | 候选/待定，未纳入基线 |

优先级：`P0` 地基 / `P1` 核心 / `P2` 扩展 / `P3` 远期。
阶段：Phase 0–5，见 SRS 第 6 节。

---

## 1. 基线需求（A–I）

### A. 架构地基

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| A1 | 网关路由清单去环（静态 manifest + strict） | P0 | 2 | 🟡 75% | — | 静态清单/strict 完成；上线验证待做 |
| A2 | 统一审批引擎（biz_type + 执行分发） | P0 | 1 | 🟡 65% | A3/A4 | 创建/decide/cancel/execute 完成；k8s/vm/release 执行器待接 |
| A3 | 项目权限 PDP + `project_hosts`/`project_app_env` | P0 | 1 | 🟡 90% | C1 | ACL + 绑定 UI 完成；集群侧沿用原 namespace 授权 |
| A4 | 一致性与幂等（幂等键/outbox/告警 active key） | P0 | 1 | 🟡 60% | — | 工单/审批创建已接幂等键；outbox 待业务 topic 接入 |
| A5 | 安全覆盖面（SSRF/脱敏/轮换/供应链/证书） | P0 | 持续 | 🟡 55% | — | URL 白名单 + LLM 出站脱敏已接；轮换/供应链待做 |
| A6 | 可观测/测试/交付（SLO/OTel/e2e/镜像） | P1 | 持续 | 🟡 30% | I1 | SLO 看板、OTel、自告警 |

### B. 统一 Agent 接入

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| B1 | AgentEndpoint 统一模型 | P0 | 2 | 🟡 70% | A3 | 表/迁移/API/K8s 同步完成；B2 安装向导待做 |
| B2 | 接入向导（K8s/Docker/Swarm/Host） | P0 | 2 | 🟡 90% | B1/B3 | 命令 + 5 步向导完成；真实接入联调待做 |
| B3 | Agent runtime 抽象（`--runtime`） | P0 | 2 | 🟡 15% | B1 | `internal/runtime` + k8s/docker/host 适配器 |
| B4 | 证书/版本管理（90 天 + 自动续期 + 吊销） | P1 | 2 | 🟡 10% | B1 | `RenewAgentCert`、CRL、证书字段 |

### C. 应用/资源中心

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| C1 | Application 模型（4 runtime） | P0 | 1 | 🟡 80% | A3 | 后端 + 应用中心 UI 完成；健康探测占位 |
| C2 | 资源中心/应用中心 | P0 | 2 | 🟡 75% | C1/A3 | 资源总览 + 应用中心页面完成 |
| C3 | 跨域时间线（告警→诊断→审批→执行→工单） | P0 | 2 | 🟡 95% | C2 | API + 组件/页面 + 应用详情嵌入 |

### D. 多 Agent 诊断

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| D1 | Orchestrator（调度/预算/合并） | P1 | 3 | 🟡 20% | D2/D3 | 总控服务 + 预算 |
| D2 | Evidence Bus + Finding schema | P1 | 3 | 🟡 85% | A2 | 表/API/聚合/清理完成；Agent 写入待接 |
| D3 | App Agent / DB Agent | P1 | 3 | 🟡 40% | D2 | 封装现有工具为 Agent |
| D4 | 深度诊断报告（根因/证据/回滚） | P1 | 3 | 🟡 45% | D1/D3 | 判定 + 证据不足补采 |
| D5 | Host/Docker/Log Agent | P2 | 4 | 🟠 0% | E1/F1 | 运行时/日志证据 |
| D6 | Code/Security Agent | P3 | 5 | 🟠 0% | G1/G2 | 代码/安全证据 |

### E. 运行时扩展

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| E1 | Docker 单机 adapter | P1 | 2 | 🟠 0% | B3/C1 | 容器列表/启停/日志/stats/exec |
| E2 | Host/JAR adapter | P1 | 2 | 🟡 30% | B3/C1 | systemd/JAR 生命周期 |
| E3 | Swarm adapter | P2 | 4 | 🟠 0% | E1 | service/task/node |
| E4 | 应用生命周期（启停/发布/回滚） | P2 | 4 | 🟠 0% | C1/E1–E3 | 跨 runtime 操作 |

### F. 日志/工单/发布

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| F1 | Log Agent（模式/异常/告警关联） | P2 | 4 | 🟡 35% | D2 | 日志模式挖掘 + Finding |
| F2 | 工单与审批双向打通 | P1 | 3 | 🟡 85% | A2 | 工单发起审批 + 状态回写 + 关联列表已完成 |
| F3 | 发布审批（Jenkins/K8s） | P2 | 5 | 🟡 55% | A2 | `app_release` 审批 + 回滚 |

### G. 代码/安全

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| G1 | Code Agent（仓库/堆栈/变更关联） | P3 | 5 | 🟠 0% | D2 | 代码索引 + 堆栈映射 |
| G2 | Security Agent（SAST/SCA/镜像/配置） | P3 | 5 | 🟠 0% | D2 | 扫描 + 风险工单 |
| G3 | 跨域闭环（代码→构建→发布→告警→安全） | P3 | 5 | 🟠 0% | G1/G2 | 统一 trace |

### H. 跨地域

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| H1 | 通用 TCP 隧道 + 目标白名单 | P2 | 4 | 🟡 35% | B3 | agent 侧核心完成；hub/API 待接 |
| H2 | 北京/上海部署验证 | P2 | 4 | 🟠 0% | H1 | 延迟/断线重连验证 |

### I. 测试/交付

| ID | 需求 | 优先级 | Phase | 状态 | 依赖 | 下一步/缺口 |
|---|---|---|---|---|---|---|
| I1 | e2e/集成/混沌/压测 | P1 | 持续 | 🟡 30% | 各功能 | 关键链路 e2e、混沌恢复 |
| I2 | CI 门禁（lint/type/test/security） | P1 | 持续 | 🟡 60% | — | 补 lint/security scan |
| I3 | 文档/Runbook（部署/故障/回滚） | P1 | 持续 | 🟡 65% | — | 升级/回滚/故障手册已补 |

---

## 2. 已完成/已落地的基础设施（非需求基线）

| 项 | 状态 | 说明 |
|---|---|---|
| 服务命名切换 | ✅ | `edge/api/ai/hub/executor/executor-logs/console`；旧名保留 alias |
| 本地目录重命名 | ✅ | `edge/ api/ ai/ executor/ console/` |
| Hub 服务端文件重命名 | ✅ | `hub.py / hub_main.py / hub_service.py`；proto `hub_internal.proto` |
| Agent 运行对象统一 | ✅ | Deployment/容器/Service/镜像统一 `autohealops-agent` |
| 测试环境 Agent 0.2.21 | ✅ | 已重建，平台连接 `cluster=999025 version=0.2.21` |
| 本地平台 | ✅ | edge/api/ai/hub/executor/console 全部 UP |

> 这些是工程基础设施变更，不计入 A–I 产品需求进度。

---

## 3. 候选/待定（未纳入基线）

> 老板 2026-12-04 决定：先不并入需求基线，后续再定。

| 候选 | 现状 | 备注 |
|---|---|---|
| PKI 证书体系（Edge/Agent/内部 mTLS） | 📄 设计完成 | `docs/PKI-DESIGN.md`；有效期/双根轮换已定 |
| K8s/应用安全加固 | 📄 清单完成 | `docs/SECURITY-HARDENING.md`；NetworkPolicy/Pod 安全/镜像签名等 |
| Agent 证书自动续期 | 🟡 需求 B4 | 当前证书 5 年、无续期；要并入 B4 需确认优先级 |
| 用户客户端证书/WebAuthn | ⏸ 候选 | 管理后台 mTLS 可选 |
| 代码混淆/防逆向 | ⏸ 候选 | 证书不解决；核心逻辑服务端化优先 |

---

## 4. 建议下一步（按依赖）

1. ~~**A3-1** `project_hosts` / `project_app_env` 迁移~~ ✅
2. ~~**C1-1** `applications` 表/模型~~ ✅
3. **A2-2** 审批状态机/四眼/参数哈希收口
4. **A2-3** 按 biz_type 执行分发
5. **A4-2** 工单/审批/执行接入幂等键
6. **A3-2** 主机/数据库/资源中心接入 PDP（行级过滤）
4. **A4-3** `idempotency_keys` / `outbox_events`
5. **A2-2** 状态机/四眼/参数哈希
6. **A2-3** 执行分发
7. **A3-2** 主机/应用 ACL
8. **C1-2** 应用 API/UI
9. **A1-1** 静态 `routes.json`
10. **B1** 统一 AgentEndpoint

---

## 5. 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-12-04 | 初版需求清单 | 按 A–I 汇总，标注状态/依赖/下一步 |
| 2026-12-04 | 基础设施变更 | 服务/目录/Agent 命名统一；不计入需求进度 |
| 2026-12-04 | 候选区 | PKI/安全加固/证书续期暂不并入基线 |
| 2026-12-06 | Phase 1 地基落地 | A3-1/C1-1 迁移 `p1a3c1b2c3d4`；PDP 服务 + 项目绑定 API + 应用 CRUD |
| 2026-12-06 | Phase 1 第二批 | A2-1 迁移 `p1a2b2c3d4e5`；A4-3 迁移 `p1a4c3d4e5f6` + 幂等/outbox 服务；A4-1 复用 alerts.dedup_key |
| 2026-12-06 | B1 统一端点 | 迁移 `p2b1c2d3e4f5` agent_endpoints + K8s 回填；4 runtime 登记/轮换/吊销 API |
| 2026-12-06 | A2-2/2-3 + C1-2 | 审批统一引擎（decide/cancel/execute、四眼、params_hash、执行分发）；应用中心前端 |
| 2026-12-06 | A1 网关路由 | `gen_gateway_routes.py` + edge/routes.json + strict/fail-closed + CI 一致性检查 |
| 2026-12-06 | A3-2/A3-3 + A4-2 | 主机 ACL 并入项目绑定、列表行级过滤；工单/外部建单/审批创建支持 Idempotency-Key |
| 2026-12-06 | D2 Evidence Bus | 迁移 `p3d2e5f6a7b8` findings + 写入/查询/聚合/保留期 API |
| 2026-12-06 | A2-4 + F2 | 审批中心页面；工单发起审批/状态回写/关联审批列表 |
| 2026-12-06 | B2 安装命令 | `/agent-endpoints/{id}/install` 生成 4 runtime 安装命令（token 不落库） |
| 2026-12-06 | C3 时间线 | `GET /timeline` 支持 7 类对象，复用 trace 轨迹 + 主机审计/会话 |
| 2026-12-06 | C2/C3 前端 | 资源总览页（项目维度 4 类资源）、对象时间线组件 + 查询页 |
| 2026-12-06 | B2 向导 UI | 5 步接入向导（选 runtime → 信息 → token 一次性 → 安装命令 → 轮询连接） |
| 2026-12-06 | A3-2 绑定 UI + C3 嵌入 | 项目资源绑定页（主机/应用/概览）；应用中心接入时间线 Drawer；I3 Runbook |
| 2026-12-06 | A5 LLM 脱敏 | ai-service 三个模型适配器出站前统一脱敏（密码/token/私钥/URI 凭据/kubeconfig） |
| 2026-12-06 | H1 隧道核心 | executor/internal/tcptunnel：白名单解析/危险地址拦截/安全拨号/双向中继 + 回环测试 |
| 2026-12-07 | C2 口径调整 | 删除资源总览页（与项目资源重复）；资源中心聚焦集群/节点，项目维度归项目资源 |
| 2026-12-07 | B2 页面下线 | Agent 接入页下线；Docker/Swarm/主机 agent 归节点管理，运行时应用统一进应用中心；安装产物路由仍缺（404） |
| 2026-12-07 | 监控拆分 | 工作负载 CPU/内存按 Pod×容器逐实例；默认排除日志边车；悬停显示数值 |
| 2026-12-07 | 功能总览 | 新增 `docs/FEATURES-2026-12-07.md`（模块地图 + 已完成 + 缺口 + 排期） |

---

*清单是索引；详细 FR/AC 见 `DEVELOPMENT-REQUIREMENTS.md` 与 Phase 规格。*
