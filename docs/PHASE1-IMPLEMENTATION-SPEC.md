# Phase 1 实现级规格（A2 / A3 / A4 / C1）

> 依据：`docs/DEVELOPMENT-REQUIREMENTS.md` 的 Phase 1。
> 本文只做实现级规格：迁移字段、API schema、状态机、测试用例、验收；不含代码。
> 目标：开发时按本文落地，不再改需求。

---

## 0. Phase 1 范围

| 需求 | 内容 |
|---|---|
| A2 | 统一审批引擎（approvals 泛化 + biz_type + 执行分发） |
| A3 | 项目权限 PDP + `project_hosts` / `project_app_env` |
| A4 | 一致性与幂等（告警/工单/审批/执行/outbox） |
| C1 | Application 模型 |

**不在 Phase 1**：A1 路由清单、B 统一 Agent、D 多 Agent、E 运行时、F/G/H。

---

## 1. 通用约定

### 1.1 数据库

- MySQL 8.x，Alembic 迁移。
- 字符集 utf8mb4；时间 `DATETIME`。
- 新增列尽量 nullable 或有 server_default，兼容旧数据。
- 唯一索引前必须清理脏数据；迁移脚本必须先查重。

### 1.2 API

- 响应：`{code, message, data}`。
- 错误码：
  - 400 参数错误
  - 401 未认证
  - 403 无权限
  - 404 不存在
  - 409 冲突/已处理
  - 422 校验失败
  - 429 限流
  - 500 内部错误
- 分页：`page`（默认 1）、`page_size`（默认 20，最大 200）。
- 幂等：可选 `Idempotency-Key`。

### 1.3 权限

- 统一 `check_permission(user, project_id, resource_type, resource_id, action)`。
- 资源类型：`cluster_ns` / `host` / `db` / `app`。
- 动作：`read` / `operate` / `manage`。
- admin 全量；project manager 项目内全量；operator/developer/viewer 按 ACL。

### 1.4 审计

- 事件：`approval.create/approve/reject/cancel/execute/execute_failed`、`project.bind_host/bind_app`、`app.create/update/delete`、`idempotency.conflict`。
- 字段：`trace_id`、`user`、`action`、`target`、`params_hash`、`result`。
- 敏感参数打码。

---

## 2. A2 统一审批引擎

### 2.1 迁移

**建议 revision**：`p1_a2_approvals_generic`

> **实际落地（2026-12-06）**：revision `p1a2b2c3d4e5`，down_revision `p1a3c1b2c3d4`；
> 仅模型/迁移/回填，API 与执行分发（2.4/2.5）待下一批。

```sql
ALTER TABLE approvals
  ADD COLUMN biz_type VARCHAR(32) NOT NULL DEFAULT 'alert_repair',
  ADD COLUMN biz_id INT NULL,
  ADD COLUMN project_id INT NULL,
  ADD COLUMN target_json TEXT NULL,
  ADD COLUMN action VARCHAR(64) NOT NULL DEFAULT '',
  ADD COLUMN risk VARCHAR(16) NOT NULL DEFAULT 'medium',
  ADD COLUMN requested_by VARCHAR(64) NOT NULL DEFAULT '',
  ADD COLUMN result TEXT NULL,
  ADD COLUMN executed_at DATETIME NULL;

CREATE INDEX ix_approvals_biz_type ON approvals(biz_type);
CREATE INDEX ix_approvals_biz_id ON approvals(biz_id);
CREATE INDEX ix_approvals_project_id ON approvals(project_id);
CREATE INDEX ix_approvals_status_biz ON approvals(status, biz_type);
```

**回填**

```sql
UPDATE approvals SET biz_type='alert_repair' WHERE biz_type IS NULL OR biz_type='';
UPDATE approvals SET biz_id=plan_id WHERE biz_id IS NULL AND plan_id IS NOT NULL;

-- project_id：按 alert → cluster → project_cluster_ns 回填（多个项目取最小 id）
UPDATE approvals a
JOIN alerts al ON a.alert_id = al.id
JOIN (
  SELECT cluster_id, MIN(project_id) AS project_id
  FROM project_cluster_ns
  GROUP BY cluster_id
) pcn ON pcn.cluster_id = al.cluster_id
SET a.project_id = pcn.project_id
WHERE a.project_id IS NULL;
```

**回滚**：删除新增列/索引；`project_id` 回填不可逆（保留列即可）。

### 2.2 模型（`models/approval.py`）

新增字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `biz_type` | String(32) | alert_repair/db_change/k8s_change/vm_change/ticket/app_release/manual_assist |
| `biz_id` | Integer nullable | 业务对象 ID |
| `project_id` | Integer nullable | 项目 |
| `target_json` | Text nullable | 目标快照 |
| `action` | String(64) | 动作 |
| `risk` | String(16) | low/medium/high/critical |
| `requested_by` | String(64) | 申请人 |
| `result` | Text nullable | 执行结果摘要 |
| `executed_at` | DateTime nullable | 执行时间 |

保留：`plan_id`、`alert_id`、`kind`、`approvers`、`approved_by`、`flow_*`、`status`、`params_hash`、`comments`、`source_msg_id`。

**兼容映射**
- 旧 `kind=risk_approval` → `biz_type=alert_repair`。
- 旧 `kind=manual_assist` → `biz_type=manual_assist`。
- 旧 `plan_id` → `biz_id`（回填）。

### 2.3 状态机

| 当前 | 事件 | 下一状态 | 条件/说明 |
|---|---|---|---|
| pending | approve（未达票数） | pending | 记录 approved_by |
| pending | approve（达票数） | approved | 记录 decided_at、params_hash |
| pending | reject | rejected | 任一人拒绝 |
| pending | cancel | cancelled | 申请人或 admin |
| pending | timeout 节点推进 | pending | 不改状态，只推进节点 |
| approved | execute 成功 | executed | 写 result/executed_at |
| approved | execute 失败 | failed | 写 result |
| approved | cancel | cancelled | 仅执行前，admin |
| rejected/cancelled/executed/failed | 任意 | 不变 | 幂等返回 |

**禁止**：
- pending → executed（必须经过 approved）。
- 申请人审批自己的单（`requested_by == username`）→ 403。
- 参数哈希变化 → execute 拒绝并置 failed。

### 2.4 API

#### 创建

`POST /api/v1/approvals`

请求：
```json
{
  "biz_type": "db_change",
  "biz_id": 123,
  "project_id": 1,
  "target": {
    "cluster_id": 2,
    "namespace": "default",
    "resource_type": "deployment",
    "resource_name": "app",
    "host_id": null,
    "db_conn_id": null,
    "app_id": null
  },
  "action": "restart",
  "params": {"replicas": 2},
  "risk": "high",
  "comment": "扩容"
}
```

响应：
```json
{"code":200,"message":"success","data":{
  "id": 101,
  "status": "pending",
  "params_hash": "<sha256>",
  "flow": {"id": 1, "name": "默认流程", "current_node": 0}
}}
```

校验：
- `biz_type` 枚举；`target` 必填；`action` 非空。
- `project_id` 必填（admin 可为空，但建议填）。
- 权限：`check_permission(user, project_id, target.resource_type, target.id, "operate")`。
- 同 `biz_type+biz_id` 已有 pending → 409（或返回已有 id，按 A4 幂等）。

#### 列表

`GET /api/v1/approvals?biz_type=&status=&project_id=&page=&page_size=`

响应：
```json
{"code":200,"data":{"items":[
  {"id":101,"biz_type":"db_change","biz_id":123,"project_id":1,
   "action":"restart","risk":"high","status":"pending",
   "requested_by":"alice","created_at":"...","current_node":0}
],"total":1,"page":1,"page_size":20}}
```

- 权限：admin 全部；其他人按项目可见 + 自己是审批人/申请人。

#### 详情

`GET /api/v1/approvals/{id}`

返回：审批单 + target + params 摘要（敏感打码）+ 流程节点 + 审批记录 + 执行结果。

#### 审批

`POST /api/v1/approvals/{id}/decide`

```json
{"action":"approve","comment":"同意"}
```

- `action`：approve/reject。
- 校验：状态 pending；审批人在 approvers；四眼；当前节点。
- 响应：`{status:"approved|pending|rejected|forbidden|已处理"}`。

#### 取消

`POST /api/v1/approvals/{id}/cancel` `{reason}`

- 申请人或 admin；状态 pending/approved（未执行）。

#### 兼容接口

- `POST /api/v1/approvals/{id}/approve|reject` → 内部转 decide。
- DB 审批旧接口保留；创建时同步创建 `approvals(biz_type='db_change', biz_id=db_request.id)`；状态双向同步。

### 2.5 执行分发

> **实现落地（2026-12-06）**：`services/approval_engine_service.py` 统一创建/decide/cancel/execute；
> 执行器注册表已接 `alert_repair`/`db_change`/`ticket`/`manual_assist`，
> `k8s_change`/`vm_change`/`app_release` 执行器已于 2026-12-08 接入（见 `*_change_service.py` / `app_release_service.py`）。
> 旧 `alert_repair + plan_id` 仍走 `approval_service.approve/reject`，行为不变。
> 新增 `POST /api/v1/approvals/{id}/cancel`、`POST /api/v1/approvals/{id}/execute`。

| biz_type | 执行器 | 参数 |
|---|---|---|
| alert_repair | `execute_approved_plan(plan_id)` | 现有 |
| db_change | `db_approval_service.execute_request` | `biz_id` |
| k8s_change | `executor_client` 对应动作 | `target_json` + `action` + `params` |
| vm_change | host agent / SSH | `target_json` + `action` + `params` |
| ticket | `ticket_service` 状态推进 | `biz_id` |
| app_release | release/Jenkins | `target_json` + `params` |
| manual_assist | 只释放告警，不执行 | 现有 |

执行前必须：
1. 状态 approved；
2. `params_hash` 重算一致；
3. 目标存在；
4. 权限仍在；
5. 写审计。

### 2.6 UI

- `ApprovalCenter`：tabs（全部/告警修复/数据库/K8s/VM/工单/发布）、项目筛选、状态筛选、批量审批。
- 详情：目标、动作、参数摘要、风险、流程节点、审批记录、执行结果。
- 按钮：无权限隐藏；申请人隐藏“审批”按钮；已处理禁用。
- 旧 `ApprovalList` 保留兼容，逐步迁移。

### 2.7 测试用例

| ID | Given | When | Then |
|---|---|---|---|
| T-A2-1 | 项目 A operator | 创建 db_change 审批 | 成功，pending，params_hash 存在 |
| T-A2-2 | 申请人 alice | alice 审批自己的单 | 403 |
| T-A2-3 | 双人审批 | A、B 同时 approve | 只执行一次，状态 approved/executed |
| T-A2-4 | 审批通过 | 修改 plan/target/params | execute 拒绝，failed |
| T-A2-5 | 旧审批单无 biz_type | 查询/审批 | 按 alert_repair 处理 |
| T-A2-6 | 项目绑定流程 1 | 创建审批 | 使用流程 1 的审批人 |
| T-A2-7 | 审批中删除目标 | execute | failed + 审计 |
| T-A2-8 | 重复 decide | 同一人重复 approve | 幂等“重复审批” |
| T-A2-9 | 无权限用户 | 查看详情 | 403 |
| T-A2-10 | 取消 | 申请人 cancel pending | cancelled，不可再审批 |

### 2.8 验收

- AC-A2-1：所有 biz_type 可创建/审批/执行。
- AC-A2-2：四眼、参数哈希、条件更新生效。
- AC-A2-3：旧数据兼容。
- AC-A2-4：审计完整。

---

## 3. A3 项目权限 PDP

### 3.1 迁移

**建议 revision**：`p1_a3_project_resources`

```sql
CREATE TABLE project_hosts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  project_id INT NOT NULL,
  host_id INT NOT NULL,
  permission VARCHAR(16) NOT NULL DEFAULT 'read',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_project_host (project_id, host_id),
  KEY ix_project_hosts_project (project_id),
  KEY ix_project_hosts_host (host_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE project_app_env (
  id INT AUTO_INCREMENT PRIMARY KEY,
  project_id INT NOT NULL,
  application_id INT NOT NULL,
  environment VARCHAR(32) NOT NULL DEFAULT '',
  permission VARCHAR(16) NOT NULL DEFAULT 'read',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_project_app_env (project_id, application_id, environment),
  KEY ix_project_app_env_project (project_id),
  KEY ix_project_app_env_app (application_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

回填：无（admin 手动绑定）。可提供批量导入脚本。

### 3.2 服务接口

```python
async def check_permission(user, project_id, resource_type, resource_id, action) -> bool
async def visible_project_ids(user) -> list[int] | None   # None=全部
async def visible_host_ids(user) -> list[int] | None
async def visible_app_ids(user) -> list[int] | None
async def visible_db_ids(user) -> list[int] | None
async def visible_cluster_ids(user) -> list[int] | None
```

规则：
- admin → None（全量）。
- 直接 ACL + 项目 ACL 取最高。
- 资源未绑定项目 → 仅 admin。
- project manager → 项目内 manage；operator → operate；developer/viewer → read（developer 可诊断）。
- 空 namespace：集群级操作只认集群级授权（K8S-02 口径）。

### 3.3 API

- `POST /api/v1/projects/{id}/hosts` `{host_ids:[], permission}`
- `DELETE /api/v1/projects/{id}/hosts/{host_id}`
- `POST /api/v1/projects/{id}/apps` `{application_ids:[], environment, permission}`
- `DELETE /api/v1/projects/{id}/apps/{app_id}?environment=`
- `GET /api/v1/projects/{id}/resources`（聚合集群/DB/主机/应用）

校验：仅 admin/project manager；记录审计。

### 3.4 接入点

- `api/resources.py`：`_deny_cluster` 改为 `check_permission(..., "cluster_ns", ...)`。
- `api/hosts.py` / `api/host_terminal.py`：`check_permission(..., "host", ...)`。
- `api/db_connections.py`：`check_permission(..., "db", ...)`。
- `api/applications.py`：`check_permission(..., "app", ...)`。
- 列表接口加 `visible_*` 过滤。

### 3.5 测试用例

| ID | Given | When | Then |
|---|---|---|---|
| T-A3-1 | 项目 A 用户 | 查项目 B 主机 | 403/不可见 |
| T-A3-2 | 主机未绑定项目 | 非 admin 查 | 不可见 |
| T-A3-3 | 项目管理员 | 绑定主机 | 成功 + 审计 |
| T-A3-4 | 空 namespace | 项目用户查集群级 | 403（需集群级授权） |
| T-A3-5 | 多项目绑定同一主机 | 查询 | 取最高权限 |
| T-A3-6 | 删除主机 | 查询权限表 | 级联清理 |

### 3.6 验收

- AC-A3-1：跨项目不可见。
- AC-A3-2：未绑定资源仅 admin。
- AC-A3-3：所有 K8s/VM/DB/应用路由走 PDP。
- AC-A3-4：项目管理员项目内可管理。

---

## 4. A4 一致性与幂等

### 4.1 迁移

**建议 revision**：`p1_a4_idempotency_outbox`

```sql
CREATE TABLE idempotency_keys (
  id INT AUTO_INCREMENT PRIMARY KEY,
  scope VARCHAR(64) NOT NULL,
  idem_key VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  response_json TEXT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NULL,
  UNIQUE KEY uq_idem (scope, idem_key),
  KEY ix_idem_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE outbox_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  topic VARCHAR(64) NOT NULL,
  payload TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  retries INT NOT NULL DEFAULT 0,
  next_retry_at DATETIME NULL,
  last_error TEXT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_outbox_status_retry (status, next_retry_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

**告警活动键**（解决 MySQL 无部分唯一索引）：

> **实现偏差记录（2026-12-06）**：不新建 `active_alert_keys`。平台已存在
> `alerts.dedup_key`（STORED 生成列，仅活跃状态非空 + `ux_alerts_dedup_key` 唯一索引，迁移
> `d7e8f9a0b1c2` / `g1b2c3d4e5f6`），机制与本节目标等价且已在线验证；
> 再建一张活动键表会出现两套去重来源，反而容易不一致。A4-1 视为已由现有机制满足。

```sql
CREATE TABLE active_alert_keys (
  dedup_key VARCHAR(128) PRIMARY KEY,
  alert_id INT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### 4.2 规则

- 告警：`dedup_key = sha256(cluster_id|fault_type|resource_type|resource_name|namespace)`。
  - 新建：`INSERT INTO active_alert_keys`；重复 → 更新原 alert 的 count/last_seen，不新建。
  - 恢复/关闭：删除 active key。
- 工单：`Idempotency-Key` + `scope='ticket'`；重复返回原 response。
- 审批：`scope='approval'`，key=`biz_type:biz_id:pending`；已有 pending 返回原单。
- 执行：`scope='execute'`，key=`approval_id:params_hash`；重复返回原结果。
- 通知/回调：写 `outbox_events`；消费者每 5s 拉取 pending，失败指数退避，超过 N 次标记 failed。
- Redis 锁：续期；释放 Lua 校验 value。

### 4.3 测试用例

| ID | Given | When | Then |
|---|---|---|---|
| T-A4-1 | 同一告警 | 重复上报 10 次 | 1 条，计数增加 |
| T-A4-2 | 同一 Idempotency-Key | 建单 10 次 | 1 张 |
| T-A4-3 | 同一审批 | 并发 approve | 只执行 1 次 |
| T-A4-4 | outbox pending | 进程崩溃重启 | 继续发送 |
| T-A4-5 | 通知失败 | 重试 5 次 | 标记 failed，不阻塞 |
| T-A4-6 | 锁持有者崩溃 | 锁过期 | 其他实例可获取 |

### 4.4 验收

- AC-A4-1：重复上报/建单/审批/执行幂等。
- AC-A4-2：崩溃后 outbox 补发。
- AC-A4-3：压测无重复。
- AC-A4-4：锁安全释放。

---

## 5. C1 Application 模型

### 5.1 迁移

**建议 revision**：`p1_c1_applications`

```sql
CREATE TABLE applications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  project_id INT NOT NULL,
  environment VARCHAR(32) NOT NULL DEFAULT '',
  name VARCHAR(128) NOT NULL,
  runtime_type VARCHAR(16) NOT NULL,
  target_json TEXT NOT NULL,
  health_check_json TEXT NULL,
  log_path VARCHAR(500) NOT NULL DEFAULT '',
  config_json TEXT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'unknown',
  created_by INT NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_app_project_name_runtime (project_id, name, runtime_type),
  KEY ix_app_project_runtime (project_id, runtime_type),
  KEY ix_app_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### 5.2 target_json schema

| runtime_type | 必填字段 | 示例 |
|---|---|---|
| k8s | cluster_id, namespace, kind, name | `{"cluster_id":2,"namespace":"default","kind":"deployment","name":"app"}` |
| docker | endpoint_id, container_name | `{"endpoint_id":5,"container_name":"nginx"}` |
| swarm | endpoint_id, service_name | `{"endpoint_id":6,"service_name":"web"}` |
| jar | host_id, unit_name 或 jar_path | `{"host_id":3,"unit_name":"app.service"}` |

### 5.3 API

- `GET /api/v1/applications?project_id=&environment=&runtime_type=&status=&page=&page_size=`
- `POST /api/v1/applications`
- `PUT /api/v1/applications/{id}`
- `DELETE /api/v1/applications/{id}`
- `POST /api/v1/applications/{id}/refresh`
- `GET /api/v1/applications/{id}/health`

校验：
- project 权限；
- runtime_type 枚举；
- target 必填字段；
- 目标存在（创建/更新时尽量校验，失败给警告不阻断？**MUST 阻断**）；
- 同项目同 runtime 同名唯一。

### 5.4 UI

- 应用列表：项目/环境/运行时/状态筛选。
- 创建/编辑：选择 runtime_type 后动态字段。
- 详情：目标、健康、日志入口、操作（启停/诊断）。
- 目标失联：状态 unknown，显示原因。

### 5.5 测试用例

| ID | Given | When | Then |
|---|---|---|---|
| T-C1-1 | 项目 A | 创建 4 种 runtime 应用 | 成功 |
| T-C1-2 | 目标不存在 | 创建 | 422/400 |
| T-C1-3 | 同项目同名同 runtime | 创建 | 409 |
| T-C1-4 | 项目 B 用户 | 查项目 A 应用 | 不可见 |
| T-C1-5 | 目标删除 | 刷新健康 | unknown |
| T-C1-6 | 修改 target | 更新 | 校验新目标 |

### 5.6 验收

- AC-C1-1：4 种 runtime 可登记/查询。
- AC-C1-2：target 校验生效。
- AC-C1-3：跨项目隔离。
- AC-C1-4：目标删除状态 unknown。

---

## 6. Phase 1 实施顺序与文件边界

### 6.1 顺序

1. **迁移**（按 A3 → C1 → A2 → A4，避免外键/字段依赖）
2. **模型**（project/app/approval/idempotency/outbox）
3. **服务**（PDP → approval engine → idempotency/outbox → application）
4. **API**（projects/apps/approvals）
5. **前端**（审批中心/项目 tabs/应用中心）
6. **测试**（单元 → 集成 → e2e）

### 6.2 文件边界

| 需求 | 允许文件 |
|---|---|
| A2 | `models/approval.py`、`services/approval_service.py`、`api/approvals.py`、`api/db_approvals.py`、迁移 |
| A3 | `models/project.py`、`services/user_permission_service.py`、`api/projects.py`、`api/hosts.py`、`api/resources.py`、`api/db_connections.py`、迁移 |
| A4 | `services/alert_auto_service.py`、`services/ticket_service.py`、`services/approval_service.py`、`services/notification_service.py`、新 `services/idempotency_service.py`、`services/outbox_service.py`、迁移 |
| C1 | `models/application.py`、`api/applications.py`、迁移 |
| 共享（单一 owner） | `models/__init__.py`、`api/__init__.py`、`app/main.py`、`console/src/App.tsx`、`MainLayout.tsx`、`services/api.ts`、迁移链 |

### 6.3 不可并行

- 审批/权限/告警核心服务同批表，串行。
- 迁移链单一 owner。
- 前端 `api.ts`/`App.tsx` 单一 owner。

---

## 7. Phase 1 DoD

1. A2/A3/A4/C1 的 FR 全部满足，AC 全部通过。
2. 迁移可 upgrade/downgrade；脏数据清理脚本。
3. 单元/集成/e2e 覆盖关键用例。
4. 旧审批/DB 审批/工单兼容。
5. 权限/审计/错误处理完整。
6. 文档更新（本文 + API）。
7. 不影响现有功能（回归）。

---

## 8. 变更控制

- 本文是 Phase 1 实现基线；
- 开发中任何字段/接口/状态机变化 MUST 先改本文；
- 禁止“实现时顺便改需求”；
- 变更记录：日期 / 条目 / 原因 / 影响。

---

*Phase 1 实现级规格；Phase 2+ 另行细化。*
