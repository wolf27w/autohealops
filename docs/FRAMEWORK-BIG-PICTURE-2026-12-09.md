# AutoHealOps 大框架（业务对象 / 状态 / 边界）

> 2026-12-09 · 目的：先把业务框架定清楚，再改代码。  
> 一句话：**一个异常 = 一个 Alert；一个诊断 = 一个 Run；一个决策 = 一个 Approval；一个人工处理 = 一个 Ticket；一个动作 = 一个 Execution；全链路一个 Audit。**

---

## 1. 分层

```
治理层     Project / Permission / Audit / Notification
              ↑
处置层     Approval（决策门） / Ticket（人工处理） / Execution（执行） / Verification（验证）
              ↑
诊断层     DiagnosisRun（诊断主对象） / AgentStep（步骤） / Finding（证据）
              ↑
感知层     Alert（异常事件）
              ↑
资源层     Cluster / Host / Database / Application
```

---

## 2. 核心对象（10 个）

| # | 对象 | 职责 | 不应该做什么 |
|---|---|---|---|
| 1 | Project | 资源归属、权限边界 | 不直接承载告警/诊断 |
| 2 | Resource | Cluster / Host / DB / Application 的统一资源引用 | 不各自维护一套诊断 |
| 3 | Alert | 一次异常事件（现象 + 对象 + 严重度） | 不自己存完整诊断过程 |
| 4 | DiagnosisRun | 一次诊断任务（过程 + 结论 + 业务结果） | 不直接执行写操作 |
| 5 | AgentStep / Finding | 诊断步骤与证据 | 不作为对外主对象 |
| 6 | Approval | 平台动作的决策门（谁审、几级、通过/驳回） | 不负责人工处理过程 |
| 7 | Ticket | 平台干不了、需要人/别的团队处理的工单 | 不再套一层“工单审批” |
| 8 | Execution | 一次真实动作（k8s/vm/db/release/命令） | 不自己决定是否该执行 |
| 9 | Verification | 执行后的验证（是否恢复/是否复发） | 不替代诊断结论 |
| 10 | Audit / Notification | 全链路留痕与通知 | 不参与业务状态判断 |

---

## 3. 每个对象只允许一套状态机

### Alert

```
pending
  ├─ 诊断完成、可自动修 → awaiting_approval（需要放行）
  │        └─ approved → executing → healed
  ├─ 诊断完成、平台不能修 → ticketed（转工单）
  ├─ 诊断失败/证据不足 → manual_required
  └─ 故障自行恢复 → recovered
```

> 对外展示用业务结果：`healed / recovered / awaiting_approval / ticketed / manual_required / diagnosis_failed`。  
> `pending/running` 只是内部处理态，不作为最终反馈。

### DiagnosisRun

```
status: pending → running → resolved / failed
outcome: in_progress / healed / recovered / awaiting_approval / ticketed / manual_required / diagnosis_failed
```

- `status` 表示“诊断任务是否跑完”；
- `outcome` 表示“业务上是什么结果”；
- 不允许用 `status=resolved` 冒充 `healed`。

### Approval

```
pending → approved / rejected / cancelled
approved → executed / failed
```

- 只维护审批流程状态；
- 不直接写 Ticket 的独立状态（Ticket 状态由“处理状态 + 最新审批状态”派生）。

### Ticket

```
open → processing → resolved → closed
```

- 需要审批时，**只挂一个 Approval 流程实例**，Ticket 不单独存 `pending_approval`；
- 审批通过 → 显示“处理中”；驳回 → 回到 `open`；
- 关闭工单 → 反哺关联 Alert / Run。

### Execution / Verification

```
pending → running → success / failed / rolled_back
verification: passed / failed / unknown
```

---

## 4. 主链路（唯一闭环）

```
资源异常
  ↓
Alert（异常事件）
  ↓
DiagnosisRun（诊断：异常 → 取证 → 分析 → 结论）
  ├─ 平台能修 → Approval（如需放行）→ Execution → Verification → healed
  ├─ 平台不能修 → Ticket（人工/外部处理）→ 关闭 → 反哺 Alert/Run
  └─ 诊断失败 → diagnosis_failed / manual_required
  ↓
Audit / Notification（全链路留痕与通知）
```

**原则：**

1. 一个异常只对应一个当前主 Run；
2. 一个 Run 只对应一个当前结论；
3. 一个平台动作只对应一个 Approval；
4. 一个人工处理只对应一个 Ticket；
5. 不允许 Ticket 再创建“工单审批”形成第二套决策链。

---

## 5. 当前代码与框架的偏差

| 偏差 | 现状 | 框架要求 |
|---|---|---|
| 两套诊断 | `ai_diagnosis_results`（告警） + `diagnosis_runs`（Run） | 统一以 Run 为主；旧结果只做历史回填 |
| 旧巡检链路 | `proactive_diagnosis_service` 仍写 `DiagnosisSession` | 已改为创建 Run（2026-12-09 落地） |
| 旁路告警 | 资源阈值 / Pod 重启曾不建 Run | 已补建 Run + 结果回填 |
| 双状态 | `Approval.status` 与 `Ticket.status` 各写一份 | Ticket 状态由处理状态 + 审批状态派生 |
| 工单审批 | `biz_type=ticket` + callback 直接改工单状态 | 删除通用工单审批；如需复核只做 `ticket_close` |
| 模型失败 | 402 降级结果曾被 Run 收口为 resolved | 统一 `diagnosis_failed`，不伪装治愈 |
| 入口重复 | 告警/诊断/审批/工单各自一套入口 | 一个对象一个入口，其余只做关联视图 |

---

## 6. 保留 / 删除 / 暂缓

### 保留

- Alert、DiagnosisRun、AgentStep、Finding、Approval、Ticket、Execution、Verification、Audit。
- `approval → ticket` 单向升级（平台不能执行时转人工）。

### 删除 / 退役

- `biz_type=ticket` 的通用工单审批（当前 0 条记录、UI 无入口）。
- `ticket_approval_callback` 直接改 Ticket 状态。
- `DiagnosisSession` 作为新诊断入口（只保留历史归档）。
- 告警页自己维护的第二套诊断详情（改为引用 Run 摘要 + 跳转）。

### 暂缓

- 多运行时 adapter（Docker/Host-JAR/Swarm）。
- Code/Security Agent、跨地域、e2e/混沌。
- 这些等主链路稳定后再做。

---

## 7. 第一条端到端验收链路

只验收这一条，其他先不动：

```
Alert（异常）
 → DiagnosisRun（过程 + 结论）
 → 如果平台能修：Approval → Execution → Verification → outcome=healed
 → 如果平台不能修：Ticket → 关闭 → Alert/Run 自动收口
 → 如果模型失败：outcome=diagnosis_failed，不显示“已治愈”
```

验收标准：

1. 告警页能看到业务结果 + 跳转诊断过程；
2. 诊断分析能看到异常 → 分析 → 结果 → 步骤/调用链；
3. 治愈/恢复/待审批/工单/需人工/失败 六种结果不混；
4. 不存在同一个异常两条诊断结论；
5. 工单关闭能反哺告警/Run。

---

## 8. 每个新需求先过 5 个问题

1. 它属于哪个对象？
2. 它改哪个状态机？
3. 它的唯一入口在哪？
4. 谁创建它、谁关闭它？
5. 是否和现有对象/入口重复？

**答不清这 5 个问题，就先不写代码。**
