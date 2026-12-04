# 架构加固 Backlog（P0/P1）

> 来源：`docs/ARCHITECTURE.md` 的架构评审 + `docs/VISION-AND-ROADMAP-2026-12-04.md` 的差距分析。
> 目标：把架构从“能跑”提升到“能长期演进”。每项含：目标、改动点、风险、验收。

---

## 1. 资源中心 / 应用中心 + 跨域时间线

**优先级**：P0（产品价值最大）
**目标**：一个页面按项目/环境看所有资源；点进任一对象能看到完整时间线。

**改动点**
- 后端：新增 `api/catalog.py`（统一资源目录：集群/namespace、DB、主机、应用、Docker/Swarm 资源）
- 后端：`Application` 模型（runtime_type + target_json + project_id + env）
- 后端：`trace_service` 扩展为“跨域时间线”（alert / diagnosis / approval / execution / ticket / audit）
- 前端：`ResourceCenter.tsx`、`ApplicationCenter.tsx`、`TraceTimeline.tsx`
- 权限：所有列表按项目/环境/用户权限过滤

**风险**
- 各域分页/字段不一致，统一视图需要适配层
- 时间线数据量大，需要分页/索引

**验收**
1. 资源中心可按项目/环境筛选，展示集群、DB、主机、应用
2. 应用中心展示 K8s/Docker/Swarm/JAR 应用（runtime_type 区分）
3. 点任一应用/告警/工单，能看到同一 trace_id 的完整时间线
4. 无权限用户看不到未授权资源

---

## 2. 统一审批中心 + 权限感知 UI

**优先级**：P0（审批复用 + 项目权限）
**目标**：一套审批引擎覆盖告警修复、DB 变更、K8s/VM 变更、工单、发布；前端按权限渲染。

**改动点**
- 模型：`ApprovalRequest`（biz_type / biz_id / project_id / target_json / action / params_hash / risk）
- 复用：`ApprovalFlow`（已有）+ 项目 `approval_flow_id`（已有）
- 服务：`approval_engine`（统一状态机 + 四眼 + 参数哈希 + 超时升级）
- 执行分发：db_change → db_approval_service；k8s_change → executor_client；vm_change → host agent；ticket → ticket_service；app_release → release/Jenkins
- 前端：`ApprovalCenter.tsx`（biz_type tabs + 项目筛选 + 批量审批）
- PDP：统一权限判定，返回能力集给前端

**风险**
- 现有 `Approval` / `DbApprovalRequest` / ticket 状态迁移，在途单据兼容
- 四眼/参数哈希要覆盖所有 biz_type，不能只覆盖 AI 修复计划

**验收**
1. 一个审批收件箱看到所有 biz_type
2. 申请≠审批（四眼）在所有 biz_type 生效
3. 审批后改参数 → 执行被拒绝（params_hash）
4. 前端按钮按能力集显示/隐藏
5. 在途旧单据可正常审批/执行

---

## 3. 一致性与幂等

**优先级**：P0（正确性）
**目标**：重试/并发/崩溃不产生重复告警、重复工单、重复审批、重复执行。

**改动点**
- 告警：`alerts` 加唯一键（cluster_id+fault_type+service+resource）或幂等键；`alert_auto_service` 条件插入
- 工单：建单幂等键；告警转单唯一约束；关闭联动
- 审批：条件更新 `WHERE status='pending'`；参数哈希；并发审批幂等
- 批量/定时任务：Redis 锁续期 + 执行幂等键
- 通知：outbox 表 + 重试/DLQ（或 Redis Streams）
- 执行：Action Gateway 幂等键 + 执行记录唯一约束

**风险**
- 唯一索引可能影响历史脏数据，需要先清理/兼容
- outbox 需要消费者和重试策略

**验收**
1. 同一告警重复上报只产生一条（或合并计数）
2. 同一建单请求重复提交只建一张工单
3. 两个审批人并发审批不会重复执行
4. 服务崩溃后 outbox 能补发通知/回调
5. 压测下无重复执行

---

## 4. 安全覆盖面

**优先级**：P0（安全）
**目标**：把已知安全缺口补齐，并为 Docker/Swarm/Host 扩展建立边界。

**改动点**
- **SSRF 全量 allowlist**：Jenkins URL、ES URL、Prometheus URL、Webhook URL、镜像仓库（已做一部分）
- **LLM 数据脱敏**：日志/配置/DB 结果进模型前做 secret/PII redaction
- **密钥轮换/KMS**：JWT/内部令牌/加密密钥/仓库凭据支持轮换；K8s Secret/外部 KMS
- **供应链**：镜像/依赖漏洞扫描、SBOM、镜像签名
- **证书生命周期**：agent 证书绑定 cluster_id、吊销踢线、到期提醒
- **pull 模式**：禁止空 token；token/端口白名单
- **exec 审批**：容器内 exec 按风险走审批/审计；限制高危命令（awk/find -exec 绕过）
- **审计覆盖**：授权变更/配置变更/密钥操作全部审计；哈希链并发修复

**风险**
- 脱敏可能影响诊断质量（需要保留必要上下文）
- 密钥轮换涉及所有服务重启/兼容
- 供应链扫描引入新工具/资源（需老板批准）

**验收**
1. 所有用户可填 URL 都有白名单/内网校验
2. 发给 LLM 的内容有脱敏日志/测试
3. 证书吊销后 agent 立即断开
4. exec 高危命令有审批/审计
5. 审计覆盖率显著提升，哈希链校验通过

---

## 5. 可观测 / 测试 / 交付

**优先级**：P1（长期演进）
**目标**：平台自身可观测、可测试、可回滚。

**改动点**
- **SLO/指标**：gateway、api-server、executor、agent-tunnel、agent 连接数/重连/RPC 延迟/失败率
- **追踪**：OpenTelemetry/Jaeger（至少 trace_id + span）
- **自监控**：平台自身告警（DB/Redis/队列/证书/磁盘）
- **测试**：审批/权限/危险动作/DB 审核/工单闭环 e2e；前端组件测试；契约测试
- **混沌/压测**：agent 断连、DB 慢、Redis 挂、网关重启
- **交付**：镜像固定 digest、GitOps、多环境 promote、回滚演练

**风险**
- e2e/混沌需要测试环境和时间
- OpenTelemetry 引入依赖/存储

**验收**
1. 有平台自身 SLO 看板 + 告警
2. 关键链路 e2e 全绿
3. 镜像可复现（digest），回滚演练通过
4. 混沌演练后自动恢复

---

## 建议执行顺序

1. **第 1 周**：审批模型统一（2）+ 幂等/唯一键（3）——先把正确性打牢
2. **第 2 周**：资源/应用中心 + 时间线（1）——产品价值最快体现
3. **第 3 周**：安全覆盖面（4）——Docker/Swarm 扩展前必须完成
4. **第 4 周**：可观测/测试/交付（5）——长期保障

> 1 和 2 可以并行（不同文件边界）；3 和 4 建议串行，避免同时改审批/告警核心链路。
