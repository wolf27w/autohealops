# Phase 3–5 实现级规格（D / F2 / E3 / F1 / H / G / F3 / A5 / A6）

> 依据：`docs/DEVELOPMENT-REQUIREMENTS.md` 的 Phase 3–5。
> 现有基线：已有诊断 Agent 循环、证据缺口/守卫、DB Agent 服务、日志源/日志告警、Jenkins 发布、工单/审批。
> 本文给出实现级规格；比 Phase 1/2 略粗，但字段/接口/验收可落地。

---

## Phase 3：多 Agent 诊断 + 工单

### 1. D1 Orchestrator

**目标**：诊断总控，选择 Agent、合并证据、控制预算、输出根因。

#### 数据/接口

`services/orchestrator_service.py`（新增）：

```python
async def run(incident: Incident, budget: Budget) -> DiagnosisReport:
    ...
```

`Incident`：
```json
{
  "incident_id": "alert-123",
  "trace_id": "tr-...",
  "source": "alert|manual|inspection",
  "target": {"cluster_id":1,"namespace":"default","pod":"app-xxx","host_id":null,"db_conn_id":null},
  "symptom": "...",
  "severity": "high",
  "started_at": "..."
}
```

`Budget`：`max_steps=8`、`max_seconds=90`、`max_tokens=...`。

#### 流程

1. 归一化 Incident。
2. 选择候选 Agent：App / DB / Host / Log / Code / Security。
3. 调用 Agent，写入 Evidence Bus。
4. 读取证据，判断缺口（复用 `evidence_gap_service`）。
5. 有缺口且预算允许 → 继续调度。
6. 满足 D4 判定 → 输出报告；否则输出“证据不足 + 补采清单”。
7. 全程写 `trace_id`。

#### 规则
- Agent 只读写 Evidence Bus，不互调。
- 同一 Agent 同一查询不重复调用（幂等键）。
- 超预算停止；不无限循环。
- 不直接执行修复。

#### API
- `POST /api/v1/orchestrator/run` `{incident, budget}`
- `GET /api/v1/orchestrator/runs/{id}`

#### 验收
- AC-D1-1：一起事件可调用 ≥2 个 Agent。
- AC-D1-2：预算生效。
- AC-D1-3：证据不足有明确输出。
- AC-D1-4：traces 完整。

---

### 2. D2 Evidence Bus + Finding

#### 表 `findings`

```sql
CREATE TABLE findings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  incident_id VARCHAR(64) NOT NULL,
  trace_id VARCHAR(64) NOT NULL,
  agent VARCHAR(32) NOT NULL,
  source VARCHAR(32) NOT NULL,
  target_json TEXT NULL,
  query_text TEXT NULL,
  result_summary TEXT NULL,
  result_ref VARCHAR(500) NULL,
  confidence DECIMAL(4,3) NOT NULL DEFAULT 0.000,
  hypothesis TEXT NULL,
  next_queries_json TEXT NULL,
  risk VARCHAR(16) NOT NULL DEFAULT 'low',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  KEY ix_findings_incident (incident_id),
  KEY ix_findings_trace (trace_id),
  KEY ix_findings_agent (agent)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

#### API
- `POST /api/v1/findings`（内部）
- `GET /api/v1/findings?incident_id=&trace_id=&agent=`
- `GET /api/v1/findings/{id}`

#### 规则
- `result_ref` 指向原始结果（日志/查询/文件），可追溯。
- 保留期可配（默认 30 天）。
- 敏感信息打码。

#### 验收
- AC-D2-1：多 Agent Finding 可按 incident 聚合。
- AC-D2-2：证据可追溯。
- AC-D2-3：保留期生效。

---

### 3. D3 App Agent / DB Agent

#### App Agent
- 封装现有工具：`get_pod`、`describe_pod`、`search_logs`、`get_pod_metrics`、`get_events`、`exec_in_pod`（只读）。
- 输出 Finding：Pod 状态、重启、OOM、探针、镜像、节点、事件。
- 超时 30s/步；失败不阻断其他 Agent。

#### DB Agent
- 封装 `db_agent_service`：连接、慢 SQL、执行计划、锁、连接数、复制。
- 输出 Finding：慢 SQL、锁等待、连接耗尽、复制延迟、参数异常。
- 只读；写操作走 Action Gateway。

#### API
- 内部调用；不直接暴露给前端。
- 结果写 Evidence Bus。

#### 验收
- AC-D3-1：App/DB Agent 独立产出 Finding。
- AC-D3-2：超时/失败隔离。
- AC-D3-3：不执行写操作。

---

### 4. D4 深度诊断报告

#### Schema

```json
{
  "incident_id": "alert-123",
  "trace_id": "tr-...",
  "root_cause": "…",
  "confidence": 0.86,
  "evidence": [
    {"finding_id": 1, "source": "k8s", "query": "...", "result": "...", "confidence": 0.9}
  ],
  "impact": "…",
  "fix_plan": [{"step": "...", "risk": "low", "rollback": "..."}],
  "rollback": "…",
  "risks": ["…"],
  "next_steps": ["…"],
  "insufficient": false
}
```

#### 判定
- 根因 ≥2 条独立证据。
- 能解释告警症状。
- 有修复 + 回滚。
- 置信度 ≥ 0.7（可配）。
- 否则 `insufficient=true`，输出补采清单。

#### API
- `GET /api/v1/diagnosis/reports/{id}`
- `POST /api/v1/diagnosis/reports/{id}/export`

#### 验收
- AC-D4-1：报告字段完整。
- AC-D4-2：不满足判定不出结论。
- AC-D4-3：可导出/审计。

---

### 5. F2 工单与审批双向打通

#### 变更
- 工单可创建审批：`biz_type='ticket'`、`biz_id=ticket.id`。
- 审批通过/拒绝 → 回写工单 `status`/`resolution`。
- 工单关闭 → 关联告警/审批收敛（复用现有闭环）。

#### API
- `POST /api/v1/tickets/{id}/request-approval`
- `POST /api/v1/tickets/{id}/approval-callback`（内部/审批引擎）
- `GET /api/v1/tickets/{id}/approvals`

#### 状态映射

| 审批 | 工单 |
|---|---|
| pending | pending_approval |
| approved | in_progress（或 approved） |
| rejected | rejected |
| cancelled | open（回到待处理） |

#### 验收
- AC-F2-1：工单发起审批。
- AC-F2-2：审批结果回写。
- AC-F2-3：关闭联动。
- AC-F2-4：权限/审计。

---

## Phase 4：Swarm / 日志 / 跨地域

### 6. E3 Swarm adapter

#### 能力
- `SwarmListServices`、`SwarmInspectService`、`SwarmScaleService`、`SwarmUpdateImage`、`SwarmRollbackService`。
- `SwarmListTasks`、`SwarmListNodes`。
- manager 连接；只读 + 受控写。

#### API
- `GET /api/v1/swarm/endpoints/{id}/services`
- `POST .../services/{name}/scale` `{replicas}`
- `POST .../services/{name}/update` `{image}`
- `POST .../services/{name}/rollback`
- `GET .../tasks`、`GET .../nodes`

#### 安全
- 仅 manager；socket proxy；高危审批。
- 更新镜像需审批 + 记录 digest。

#### 验收
- AC-E3-1：service 列表/扩缩/更新/回滚。
- AC-E3-2：task/node 可见。
- AC-E3-3：审批/审计。

---

### 7. F1 Log Agent

#### 能力
- 日志模式挖掘：按服务/容器聚合模板（ Drain/正则聚类）。
- 异常聚类：新模板、频率突增、错误关键字。
- 与告警关联：时间窗、目标、trace。
- 输出 Finding；不直接下结论。

#### 数据
- 复用 `log_sources`、`logstream`；新增 `log_patterns`（可选）。
- Finding 写 D2。

#### API
- `POST /api/v1/log-agent/analyze` `{target, time_range}`
- `GET /api/v1/log-agent/patterns?target=`

#### 验收
- AC-F1-1：输出日志异常 Finding。
- AC-F1-2：与告警关联。
- AC-F1-3：只读、不误报为结论。

---

### 8. H1 通用 TCP 隧道

#### 设计
- agent 增加 `TcpTunnel` 双向流（gRPC）。
- 平台侧：`POST /api/v1/tunnels` `{endpoint_id, target_host, target_port, protocol}`。
- 平台开本地端口（127.0.0.1 随机或指定），转发到 agent；agent 连接目标。
- 目标白名单：endpoint `target_json.allowed_targets`（CIDR/域名/端口）。
- mTLS；token 绑定 endpoint。

#### 安全
- 默认拒绝；白名单外拒绝。
- 仅内网目标；禁止 0.0.0.0/8、169.254.0.0/16、metadata。
- 审计：谁、何时、目标、流量。

#### API
- `POST /api/v1/tunnels`
- `DELETE /api/v1/tunnels/{id}`
- `GET /api/v1/tunnels`

#### 验收
- AC-H1-1：ES/Jenkins/Web 可经隧道访问。
- AC-H1-2：白名单外拒绝。
- AC-H1-3：mTLS/审计。

---

### 9. H2 北京/上海部署验证

- 北京平台 ↔ 上海 agent；隧道/专线二选一。
- 验证：延迟、断线重连、并发、审计。
- 产出：部署文档 + 网络矩阵。

#### 验收
- AC-H2-1：上海服务在平台可用。
- AC-H2-2：断线恢复。
- AC-H2-3：延迟可接受（记录数字）。

---

## Phase 5：代码 / 安全 / 发布

### 10. G1 Code Agent

#### 能力
- 仓库索引：Git clone/API（只读）；文件树、符号、依赖。
- 构建产物：镜像/commit/构建号关联。
- 堆栈→代码：异常堆栈映射到文件/行。
- 变更关联：告警时间窗内的 commit/发布。

#### 数据
- `code_repos`、`code_index`（可选）、`build_artifacts`。
- Finding 写 D2。

#### 安全
- 只读；仓库凭据加密；不执行构建。
- 代码内容脱敏。

#### 验收
- AC-G1-1：告警关联到变更/代码行。
- AC-G1-2：证据可引用。
- AC-G1-3：只读。

---

### 11. G2 Security Agent

#### 能力
- SAST/SCA/镜像/配置/暴露面扫描。
- 风险分级；生成 Finding/工单。
- 修复走审批，不自动改代码。

#### 数据
- `security_scans`、`security_findings`。
- 复用工单/审批。

#### 验收
- AC-G2-1：输出风险 Finding。
- AC-G2-2：工单/审批闭环。
- AC-G2-3：扫描只读。

---

### 12. G3 跨域闭环

- 代码变更 → 构建 → 发布 → 告警 → 安全，串成一条 trace。
- 复用 C3 时间线。
- 验收：一条链路可追溯。

---

### 13. F3 发布审批

#### 现状
`release.py` 已有 Jenkins 实例/映射/发布记录；缺统一审批。

#### 变更
- 发布前创建 `approvals(biz_type='app_release', biz_id=release_build_id)`。
- 审批通过后触发 Jenkins；拒绝不触发。
- 记录镜像 digest/commit；支持回滚审批。

#### API
- `POST /api/v1/releases/{id}/request-approval`
- `POST /api/v1/releases/{id}/execute`（审批通过后）

#### 验收
- AC-F3-1：发布单可审批/执行/回滚。
- AC-F3-2：参数哈希/审计。
- AC-F3-3：拒绝不发布。

---

## 持续：A5 安全 / A6 可观测 / I 测试交付

### 14. A5 安全覆盖面

- SSRF allowlist（Jenkins/ES/Prometheus/Webhook）。
- LLM 输入脱敏（secret/PII）。
- 密钥轮换/KMS。
- 供应链扫描/SBOM。
- 证书绑定/吊销/到期。
- exec 审批/审计。

验收：URL 白名单、脱敏测试、吊销踢线、exec 审计、审计链。

### 15. A6 可观测

- SLO：诊断成功率、审批时延、执行成功率、Agent 在线率。
- OTel：API/DB/Agent 调用链。
- 自告警：平台自身异常。

验收：SLO 看板、trace 可查、自告警。

### 16. I 测试/交付

- 单元/集成/e2e/契约。
- 混沌：Agent 断连、DB 超时、Redis 故障。
- 压测：告警风暴、批量审批。
- CI：lint/type/test/security。
- 镜像 digest/GitOps。

验收：e2e 全绿、混沌恢复、压测达标、镜像可复现。

---

## 17. 实施顺序（Phase 3–5）

1. Phase 3：D2 → D3 → D1 → D4 → F2。
2. Phase 4：E3 → F1 → H1 → H2。
3. Phase 5：G1 → G2 → G3 → F3。
4. 持续：A5/A6/I 穿插。

### 文件边界（新增）
- D1/D2：`services/orchestrator_service.py`、`services/evidence_bus_service.py`、`api/orchestrator.py`、`api/findings.py`、迁移。
- D3：`services/agents/app_agent.py`、`services/agents/db_agent.py`。
- D4：`services/diagnosis_report_service.py`。
- F2：`api/tickets.py`、`services/ticket_service.py`、`services/approval_service.py`。
- E3：`internal/runtime/swarm/**`、`api/swarm.py`。
- F1：`services/log_agent_service.py`、`api/log_agent.py`。
- H1：`internal/runtime/tunnel/**`、`api/tunnels.py`。
- G1/G2：`services/code_agent_service.py`、`services/security_agent_service.py`、迁移。
- F3：`api/release.py`、`services/release_change_service.py`。

### 不可并行
- `services/approval_service.py`（F2/F3 都动）单一 owner。
- `services/trace_service.py`（G3/C3）单一 owner。
- `models/__init__.py`、迁移链、`main.py` 单一 owner。

---

## 18. Phase 3–5 DoD

1. 每项 FR/AC 通过。
2. 多 Agent 预算/证据/报告可复现。
3. 所有高危操作审批/审计。
4. 代码/安全只读优先，修复走审批。
5. 跨地域隧道白名单/mTLS/审计。
6. 发布可审批/回滚。
7. 测试/混沌/压测/文档。

---

*Phase 3–5 实现级规格；详细任务状态见 `DEVELOPMENT-TRACKER.md`。*
