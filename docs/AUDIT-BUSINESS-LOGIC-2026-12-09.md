# AutoHealOps 业务逻辑审计（2026-12-09）

> 目标：按「异常 → 诊断过程 → 诊断结果 → 治愈 / 人工审核 / 工单」的业务闭环，找出现有实现中不对齐的地方。
> 结论先行：**功能不少，但“诊断”目前是两条并行链路，不是一套对象；这是当前最大的业务逻辑问题。**

---

## 一、目标业务闭环（按老板口径）

```
异常来源（告警 / 巡检 / 手动）
        ↓
   一条诊断任务（唯一对象）
        ↓
诊断过程（异常 → 取证 → 分析 → 结论）
        ↓
结果判定
  ├─ 平台能修 → 自动执行 → 验证 → 治愈
  ├─ 不能修   → 转审批 / 转工单 → 人工审核 → 告诉人“哪里有问题、改什么”
  └─ 诊断失败 → 标记失败/补采 → 人工，不能伪装成“已解决”
```

对应页面职责：

- **诊断分析**：看诊断过程 + 详细步骤 + 结果 + 调用链；手动发起诊断也在这里。
- **告警处理**：看这条异常的最终反馈：已治愈 / 待审批 / 已转工单 + 根因和建议。

---

## 二、P0：业务逻辑不对齐（必须改）

### 1. 两套诊断链路并存，诊断分析并不是“所有诊断”

**现状**

- 告警诊断走 `ai_diagnosis_results` + `agent_service` / `agent_loop`，在告警行展开的 `DiagnosisPanel` 里展示（`console/src/pages/AlertList.tsx:325`）。
- 诊断分析走 `diagnosis_runs` + `agent_steps`（`console/src/pages/DiagnoseInsights.tsx` → `Runs`）。
- 主动巡检仍写旧 `DiagnosisSession`，不是 Run：
  - `api/app/services/proactive_diagnosis_service.py:207-218`
  - 文档注释还写着“在应用诊断助手展示”，但旧助手已下线（R7）。
- 资源阈值告警、Pod 重启诊断类告警明确**不建 Run**：
  - `api/app/services/run_bridge_service.py:107-112` 的 `_skip_fault_types()`
  - `run_bridge_service.py:115-126` 的 `ensure_run_for_alert()`

**后果**

- “诊断分析”里看不到巡检诊断、资源阈值诊断、Pod 重启诊断。
- 同一条异常在告警页和诊断分析页可能看到两套不同结论。
- 违反「同一对象只有一个入口/一套模型」的原则。

**建议**

- 统一成一个诊断对象：所有来源（告警 / 巡检 / 资源阈值 / Pod 重启 / 手动）都创建 `diagnosis_runs`，用 `source` 区分 `alert / proactive / manual / inspection`。
- 告警页不再自己维护一套诊断结果，只引用 Run 的结论（或显示 Run 摘要 + 跳转详情）。
- 旧 `DiagnosisSession` 只保留历史归档，不再产生新数据。

---

### 2. Run 状态不表达业务结果（治愈 / 待审批 / 工单 / 失败）

**现状**

- `DiagnosisRun.status` 只有 `pending / running / resolved / failed`：
  - `api/app/models/diagnosis_run.py:18`
- 告警有 `self_healed / awaiting_approval / ticketed / resolved`：
  - `api/app/services/alert_auto_service.py` 多处状态赋值
- Run 收口扫描只看告警是否 `resolved / self_healed`：
  - `api/app/services/run_bridge_service.py:189-235`
  - 告警 `ticketed` / `awaiting_approval` 时 Run 永远停在 `pending/running`。

**后果**

- 诊断分析里“需人工审核”的 Run 一直显示“处理中”。
- 诊断失败/模型不可用的 Run 可能因为告警恢复被标成 `resolved`，看起来像“已治愈”。
- 告警页说“已转工单”，诊断分析说“处理中/已解决”，两边对不上。

**建议**

- Run 增加结果字段（不必只靠 status）：
  - `outcome`: `healed`（平台修复并验证） / `recovered`（外部恢复） / `manual_required` / `awaiting_approval` / `ticketed` / `diagnosis_failed`
  - `outcome_reason`、`linked_ticket_id`、`linked_approval_id`
- 告警状态变化时同步 Run 的 outcome；不要只在 resolved/self_healed 时收口。
- 诊断分析列表按 outcome 展示，而不是只按 status。

---

### 3. 模型失败被当成“诊断结果”，且没有被结构化记录

**现状**

- `ai_call_logs` 最近 15 条全部失败，`token_usage=0`，错误为 DeepSeek `402 Payment Required`。
- 诊断降级结果仍写入 `ai_diagnosis_results`：
  - `root_cause = "ReAct 诊断降级（decide_error），已采集信息：无"`
  - `degraded=true`
- `diagnosis_failures` 最近记录几乎都是 `plan_error`，没有把 402/模型不可用作为失败原因统计：
  - `api/app/models/diagnosis.py` 的 `DiagnosisFailure`
- Run 收口仍可能把这类 Run 标成 `resolved`（见上一条）。

**后果**

- 用户看到“已解决/诊断完成”，实际模型根本没跑。
- 诊断质量统计、失败率、告警反馈都失真。
- 每次 402 都继续重试，没有熔断，浪费时间和日志。

**建议**

- 模型全部失败时：
  - Run/告警明确标记 `diagnosis_failed`，结论写“AI 不可用（402/余额不足），未完成诊断”；
  - 不写“根因”，不参与治愈判定；
  - `diagnosis_failures` 增加 `reason=ai_unavailable`，记录 provider/HTTP 状态/模型名。
- 增加全局模型健康熔断：连续 N 次 402/401 后，短时间内直接返回“AI 不可用”，不再逐条重试。
- 告警页反馈文案区分：`已治愈` / `已恢复（非平台修复）` / `诊断失败，待人工` / `已转审批` / `已转工单`。

---

### 4. “治愈”和“恢复”语义混在一起

**现状**

- `self_healed` 只在平台自动修复并验证成功时设置（`alert_auto_service.py`）。
- 告警自行恢复时是 `resolved`，Run 收口统一写“关联告警已恢复，Run 自动收口”（`run_bridge_service.py:224-228`）。
- 前端之前统一显示“已解决”，本次只把“已自愈”改成“已治愈”，但 Run 侧仍只有 resolved。

**建议**

- 结果口径固定为：
  - `治愈`：平台执行修复 + 验证成功；
  - `已恢复`：故障自行恢复，平台未执行修复；
  - `人工处理`：转审批/工单；
  - `诊断失败`：模型/证据不足，未形成结论。
- 告警页、诊断分析页、通知、报表统一用这套词。

---

## 三、P1：Agent / 私有资源链路问题

### 5. ES 凭据口径与 DB 不一致

- DB：凭据只在 agent 本地，平台不保存（`db_agent_service.py` 注释）。
- ES：平台仍保存加密密码，并通过 mTLS 隧道下发给 agent（`es_client.py` 的 `_request`）。
- 影响：平台被攻破时 ES 凭据仍会泄露；与“凭据不出集群”的安全口径不一致。
- 建议：选 B 方案（agent 本地 ES 配置 + 平台只存 key），或在文档中明确 A 方案的风险并限制平台权限。

### 6. 主机凭据只有全局一把 SSH key

- `executor/internal/hostagent/hostagent.go` 的 `HostConfig` 只有 `key/address/port/user/processes`，SSH 私钥是全局 `-ssh-key`。
- 影响：不同主机不同账号/不同私钥的场景无法支持；agent 主机命令/终端只能覆盖同一把 key 的主机。
- 建议：`HostConfig` 增加 `credential_key` 或每主机 key 路径；平台 Host 侧只存引用。

### 7. 新代理能力尚未真机验证

- agent `0.2.22` 已包含 `ESRequest / PromQuery / ExecHostCommand / HostTerminalStream`，但未推 harbor、未升级测试集群 999025。
- 影响：
  - agent-only 集群的 Prometheus 即时查询仍可能回退 executor 失败；
  - ES / 主机命令 / 主机终端无法真机验收；
  - 当前“诊断”本身不受影响（K8s 基础方法 0.2.21 支持），但新架构未闭环。
- 建议：先推 `0.2.22` 到测试集群，按四条链路逐一验收，再谈生产。

### 8. remote 双向流只做了假服务冒烟

- `hub_internal.proto` 新增 `TunnelBidiCall`，`hub_service.TunnelBidiCall` 用 `hub.bidi_call` 在后台线程消费 gRPC request iterator。
- 当前只用假 `hub.bidi_call` 验证过，真实 agent 终端未跑。
- 风险：gRPC 请求迭代器跨线程消费的稳定性、断线清理、并发会话。
- 建议：升级 0.2.22 后做真实 Web 终端 + 会话录制回归。

---

## 四、P2：安全 / 体验问题

### 9. 登录“记住密码”明文存 localStorage

- `console/src/pages/Login.tsx` 把 `{username,password}` 明文写入 `localStorage`。
- XSS 可直接读取；管理平台权限高，风险不低。
- 建议：只记用户名；密码交给浏览器密码管理器（`autoComplete` 已支持）。

### 10. 9095 公网暴露缺少代码侧白名单/限流

- 目前靠 mTLS + token；源 IP 白名单、限流、审计落库仍在部署层。
- 建议：生产 nginx/SamWaf 只放行 agent 出口 IP；应用层加每 agent 并发/速率限制。

### 11. 告警页与诊断分析页仍有重复展示

- 告警页 `DiagnosisPanel` 自己渲染现象/原因/证据/解决方法；诊断分析页渲染 Run 报告。
- 统一诊断对象后，建议告警页只显示 Run 摘要 + 跳转，不再维护第二套详情渲染，避免两边字段和文案漂移。

---

## 五、按业务逻辑重排后的目标状态机

```
DiagnosisRun
  status: pending → running → finished
  outcome:
    healed           平台自动修复并验证成功（治愈）
    recovered        故障自行恢复（非平台修复）
    awaiting_approval 等待人工审批
    ticketed         已转工单
    manual_required  需人工处理（无可用自动方案）
    diagnosis_failed 模型/证据不足，诊断未完成
```

告警只保留“当前异常状态 + 关联 Run 的 outcome”，不再自己计算一套诊断结果。

---

## 六、建议改造顺序

1. **统一诊断对象**：巡检/资源阈值/Pod 重启全部落 Run；告警页改为引用 Run。
2. **Run outcome 状态机**：治愈/恢复/待审批/工单/人工/失败；告警状态同步。
3. **模型失败熔断与失败留痕**：402/401 标 `diagnosis_failed`，写 `diagnosis_failures`，不参与治愈。
4. **新 agent 0.2.22 真机验收**：ES / 主机命令 / 主机终端 / PromQuery。
5. **凭据口径统一**：ES 与 DB 一致（agent 本地）或明确例外；主机支持每主机凭据。
6. **安全收口**：登录只记用户名、9095 白名单/限流。

---

## 七、已落地（2026-12-09 12:35，commit `fcd2fda4`）

- `diagnosis_runs` 增加 `outcome` / `outcome_reason`（迁移 `p10runoutcome1`，已执行）。
- `run_bridge_service` 统一结果映射：`healed / recovered / awaiting_approval / ticketed / manual_required / diagnosis_failed`；`sweep_closed_runs` 同步告警状态与诊断降级。
- 告警旁路补建：`ensure_runs_for_recent_alerts` 每 60 秒为最近 7 天没有 Run 的告警补建 Run（资源阈值/Pod 重启/巡检等）。
- 主动巡检 `_diagnose` 改为创建 `DiagnosisRun`，并把 `agent_service` 的最终结论 + tool_steps 回写 Run/AgentStep；旧 `DiagnosisSession` 仍保留会话记录。
- 前端 `Runs/RunDetail` 增加「业务结果」展示（已治愈/已恢复/待审批/已转工单/需人工/诊断失败），轮询按 outcome 判断。
- 历史数据已 backfill：当前 healed=14、recovered=56、diagnosis_failed=14、manual_required=758。

### 2026-12-09 13:30 补充

- 告警列表/详情接口返回关联 `run_id` / `run_outcome`；告警诊断面板增加「查看完整诊断过程（异常→分析→结果）」跳转。
- `run_bridge_service` 增加 `_apply_diag_to_run` / `_add_diag_step`：把 `ai_diagnosis_results` 的根因/证据/建议/置信度回填 Run，并补一条 `alert_diagnosis` AgentStep（旧服务没有 tool_steps 时至少保留一条分析步骤）。
- 已对最近 1500 条告警关联 Run 做一次详情回填，41 条有诊断结果的可展示结论/步骤。
- 仍是过渡态：资源阈值/Pod 重启旧诊断服务还没有把原始 tool_steps 写入 `agent_steps`；目前 Run 里是一条汇总步骤，后续可让旧服务直接写 Run。
