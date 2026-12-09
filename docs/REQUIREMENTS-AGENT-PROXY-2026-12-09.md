# Agent 代理私有资源 — 需求与开发顺序

> 2026-12-09 · 背景：平台部署到生产后，agent 通过公网 IP:9095 接入，目标是平台不再需要访问被管集群的私有网段。
> 本文只覆盖「平台 → 被管集群私有资源」的代理能力；平台自身 MySQL/Redis、AI 出站、通知 webhook 等不在此范围。

## 1. 现状矩阵

| 能力 | 当前链路 | 是否走 agent | 缺口 |
|---|---|---|---|
| K8s 管理（Pod/Deploy/日志/终端等） | 平台 → 隧道 → agent | ✅ | 无 |
| 业务数据库（查询/健康/DDL/导入导出/备份） | `source=agent` → 隧道 → agent 连库 | ✅ | 直连库仍走平台直连（预期） |
| 主机指标 | agent 定时 `HostMetrics` 上报 | ✅ | 无 |
| Prometheus 趋势查询（range） | agent `PromRange`（hub 已连接时） | ✅ | 即时查询（instant）仍走 executor |
| ES 日志查询/告警/测试连接 | 平台按 `es_url` 直接 HTTP | ❌ | 无 agent 分支 |
| 主机 SSH 终端/健康检查/变更执行 | 平台 `host_ssh` 直连 | ❌ | 仅指标代采，命令不代理 |
| 平台自身 MySQL/Redis | 平台直连 | ❌（不可代理） | 必须保证平台可达 |

## 2. 需求清单

### R1 统一接入模型与能力上报（P0，前置）

- `LogSource`、`MonitorSource` 增加 `source`（direct/agent）+ `cluster_id`（+ agent key，如采用 agent 本地凭据）；`Host`、`DBConnection` 已有同类字段。
- agent 注册/心跳上报 `capabilities` 与版本号；平台按能力灰掉不可用入口，旧 agent 给出「请升级 agent」明确提示。
- 统一隧道调用封装：超时、错误码、响应大小上限、审计埋点（记录谁查了什么，不记录敏感内容）。
- 验收：旧 agent 调新方法返回可读错误；新 agent 能力可见；direct 模式行为不变。

### R2 ES 日志源 agent 代理（P0，核心）

- agent 新增 `ESQuery`（unary）：支持 search / count / ping；HTTP 客户端在 agent 内执行，带超时与响应大小限制。
- 平台 `es_client` 增加 `source=agent` 分支；日志查询、日志告警计数、日志源测试连接、僵尸服务等全部复用。
- `log_sources` 迁移：增加 `source`、`cluster_id`（及凭据引用字段，视决策）；日志源页面增加「接入方式」与集群选择。
- 凭据方案（需拍板）：
  - A. 沿用平台加密存储，查询时随请求经 mTLS 下发（快，平台仍持有 ES 密码）。
  - B. ES 凭据只存 agent 本地配置，平台只存 key（与 DB 口径一致，推荐生产最终态，多 1–2 天）。
- 验收：阻断平台到 ES 私网后，日志查询、告警计数、测试连接仍可用；典型查询 p95 < 2s；错误可读。

### R3 主机 SSH 非交互代理（P1）

- agent 新增 `ExecHostCommand`：按 host key 在 agent 侧 SSH 执行命令，返回 stdout/stderr/exit code。
- 平台 `host_monitor_service`、`application_health_service`、`vm_change_service` 在 `host.source=agent` 时走隧道，否则回退直连。
- 凭据与 DB 同口径：优先 agent 本地凭据；平台不下发明文私钥/密码。
- 验收：平台不可达主机私网时，健康检查、变更脚本、巡检仍可用；超时/退出码/错误透传正确。

### R4 主机交互式终端代理（P2）

- agent 新增 `HostTerminalStream`（双向流）：SSH PTY、窗口 resize、stdin/stdout、退出码、断线通知。
- 平台 `host_terminal` WebSocket 在 `source=agent` 时改走隧道；会话录制继续由平台按流录制，回放格式不变。
- 验收：阻断私网后 Web 终端可登录/交互/录屏回放；断线有明确提示；并发会话不串流。

### R5 Prometheus 即时查询代理（P1，快赢）

- agent 新增 `PromQuery`（instant），或扩展现有 `PromRange` 支持 `start=end`。
- `prometheus_service.query()` 在 hub 已连接且无显式外部数据源时走 agent；显式 `monitor_sources.url` 仍按配置直连。
- 验收：agent-only 集群的仪表盘/即时指标可用；range 查询不回归。

### R6 安全与运维收口（P1）

- 生产强制 mTLS，禁止明文回退；9095 仅放行 agent 出口 IP。
- 隧道调用限流、超时、最大响应；审计记录调用方/方法/目标/耗时，敏感字段脱敏。
- agent 最低版本约束与升级路径；不满足版本时 UI 明确提示。
- 验收：无证书被拒；审计可查；大响应不拖垮 api-server；升级后能力自动出现。

## 3. 开发顺序（建议）

| 阶段 | 内容 | 粗估 | 说明 |
|---|---|---|---|
| P0 | R1 统一模型 + 能力上报 + 隧道封装 | 0.5–1d | 先做，避免每个功能各写一套 |
| P1 | R2 ES agent 代理 | 1.5–2d | 日志/告警是核心，优先 |
| P2 | R5 Prometheus 即时查询 | 0.5d | 可与 R2 并行，收口仪表盘 |
| P3 | R3 主机非交互命令 | 1d | 覆盖健康检查/变更/巡检 |
| P4 | R4 主机交互式终端 | 1.5–2d | 流式最复杂，放后面 |
| P5 | R6 安全收口 + E2E 验收 | 1d | 安全项在 P0 就要开始，不是最后才做 |

合计约 6–8 人日；两人并行可按「R2 + R5」「R3 + R4」拆分，但 R1 必须先落地。

**顺序理由：**
1. R1 是公共底座，先统一 `source` 语义和能力探测，后面每个功能只加一个 method。
2. ES 影响日志查询、日志告警、故障诊断，收益最大。
3. Prometheus 即时查询改动小，能快速补齐仪表盘。
4. 主机命令代理先做 unary，再做交互式流；风险递增。
5. 安全/审计/版本兼容贯穿始终，最后做集中验收。

## 4. 需老板拍板

1. **ES 凭据放哪**：A 平台加密存储 + 隧道下发（快） / B agent 本地配置 + 平台只存 key（与 DB 一致，推荐）。
2. **主机 SSH 凭据放哪**：平台下发 / agent 本地凭据（推荐与 DB 一致）。
3. **是否保留混合模式**：同一平台允许部分资源直连、部分走 agent（建议保留，用 `source` 字段区分）。
4. **9095 公网暴露方式**：LB / NodePort / SamWaf 四层，以及源 IP 白名单范围。

## 5. 验收环境与方法

- 测试集群 `999025`（agent-only，测试环境）先做；生产前在预发复验。
- 用安全组/iptables 阻断平台 → 集群私网，逐项验证 R2–R5 仍可用。
- 回归 direct 模式：原有直连 ES/DB/主机功能不受影响。
- 旧 agent 兼容：不支持的方法返回「请升级 agent」，不出现超时/500。
