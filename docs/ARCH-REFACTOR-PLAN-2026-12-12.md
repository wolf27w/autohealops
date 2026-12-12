# 架构重构方案（2026-12-12）

> 背景：功能需求已基本覆盖（角色、工单、诊断、发布、日志、配额、SLA、agent Jenkins）。
> 本文只处理**地基层**的三件事，避免继续加功能时越写越乱。
> 三项都**不是**必须先做的——不做也能继续加功能，只是每加一个都要重复一遍判断。

## 进度（2026-12-12 晚）

- **A1 第一批已完成**：新增 `Scope` / `visible_scope` / `can` / `alert_visible_conds`
  - 已迁移模块：fault_diagnosis、findings、resources、stats、ticket_service、diagnostic、db_diagnosis、alerts
  - 直接 `visible_*` 调用：64 → 46（其余为单维度 project_ids 查询，不构成越权面）
  - 新增单测 `test_scope_service.py`（5 个用例）
- **A3 已完成（工单）**：`state_machines.TICKET` 单一定义 + `/meta/state-machine/{name}` + 前端按钮由接口生成
  - 新增 7 个纯逻辑单测；审批单/DB 审核单状态机暂未抽（结构支持，需要时加一行注册）
- **A2 第一步已完成（只读视图）**：`GET /api/v1/requests` + `/workbench` 待办中心
  - 聚合 Ticket / Approval / DbApprovalRequest；每源最近 200 条内存合并
  - 已知限制：工单源沿用「在途」口径（ticket 计数可能为 0），审批/DB 含历史；确认体验后再定统一口径
- A2 第二步（合表）未开始

---

## 0. 结论先说

| 项 | 解决的问题 | 影响面 | 风险 | 建议 |
| --- | --- | --- | --- | --- |
| A1 可见性单一入口 | 越权漏洞重复出现 | 60+ 路由 | 中（机械改动，测试可兜） | **优先做** |
| A2 统一 Request 模型 | 工单/审批/DB/修复四套流程各自为政 | 模型 + 迁移 + 4 个服务 | 高（数据迁移） | 第二批 |
| A3 状态机表驱动 | 「状态写了但没定义」类 bug | 前后端各一处定义 | 低 | 随 A2 一起 |

---

## A1. 可见性单一入口 `visible_scope`

### 现状问题

同一个「我能看什么」的判断，散落在：

- `fault_diagnosis.py` 自己拼 `or_()` 条件
- `findings.py` 自己按 dict 过滤
- `stats.py` 自己算 `_vis_cids` / `_vis_dbids`
- `resources.py` 自己 `_visible_ns_set`
- `ticket_service` 自己 `_scope_conditions`

已经因此出过 2 次越权（DB 诊断创建零校验、日志查询不传 cluster_id 跳过鉴权）。

### 方案

新增 `api/app/services/scope_service.py`（已有 `user_projects`，扩展）：

```python
@dataclass
class Scope:
    cluster_ids: set[int] | None        # None = 全部（admin）
    ns_by_cluster: dict[int, set[str] | None]
    db_ids: set[int] | None
    project_ids: set[int] | None

async def visible_scope(user) -> Scope
def scope_cluster_filter(scope, model) -> list            # SQLAlchemy 条件
def scope_alert_filter(scope) -> list
def scope_db_filter(scope, db_id_col) -> list
def can(scope, action, cluster_id=None, namespace=None, db_id=None) -> bool
```

**规则**：路由里禁止再写 `if user.role != "admin"` / 手拼 `visible_*`。

### 落地步骤

1. 实现 `Scope` + 4 个 filter 构造器 + `can()`
2. 逐个模块替换（每模块一个提交，便于回滚）：
   - `diagnostic.py` / `db_diagnosis.py`
   - `fault_diagnosis.py` / `findings.py`
   - `stats.py`
   - `resources.py`
   - `ticket_service.py`
3. 加一个「越权用例」单测：read 用户调每个列表接口，断言空/403

### 验收

- 全量单测绿
- 新增 6 个越权测试用例
- 当前实测：`role != "admin"` **88 处**、`visible_*` 调用 **64 处**；目标降到「只保留真正的 admin-only 动作」（约 15 处以内）

### 回滚

每个模块独立提交，单模块 `git revert` 即可。

---

## A2. 统一 Request 模型

### 现状问题

同一件「人要做一件事」拆成四套：

| 模型 | 场景 | 状态机 |
| --- | --- | --- |
| `Ticket` | 告警转人工/手动单 | open→processing→resolved→closed |
| `Approval` + `ApprovalFlow` | 平台执行动作审批 | pending→approved→executing→… |
| `DbApprovalRequest` | DB 操作审核 | pending→approved→executed |
| `RepairPlan` | 自愈计划 | pending→executing→done |

后果：通知、审计、SLA、统计各写四遍；DB 审核单刚接上工单，是打的补丁。

### 方案（分两步，不要一步到位）

**第一步：加一层只读视图，不改表**

新增 `api/app/services/request_view.py`：

```python
async def list_requests(user, kind: str|None, status: str|None, ...) -> Page
```
内部 union 四张表，统一成 `{id, kind, title, status, created_by, assignee, project_id, created_at}`。
前端「待办中心」先用它，确认体验没问题。

**第二步（确认后再做）：新增 `requests` 基表**

```sql
requests(id, kind, title, description, project_id, cluster_id, namespace,
         status, created_by, assignee_id, assignee_scope,
         source_kind, source_id, created_at, updated_at, frozen_at)
```
旧表保留 `request_id` 外键回填；旧接口保留一个版本并加 `Deprecation` 头。

### 验收

- 待办中心数据与四张表一致（对账脚本）
- 旧接口仍可用，前端切换完成后再下线

### 风险

数据迁移不可逆 → **先备份、先只读视图、再动表**。建议单独一轮做，不要和功能混。

---

## A3. 状态机表驱动

### 现状问题

`in_progress` 写进 DB 但状态机没定义 → 工单消失；`VALID_STATUSES` 与 `VALID_TRANSITIONS` 两处手写，迟早不同步。

### 方案

新建 `api/app/services/state_machines.py`：

```python
TICKET = StateMachine(
    states={"open", "pending_approval", "in_progress", "processing", "resolved", "closed"},
    transitions={("open","pending_approval"), ("open","processing"), ...},
    terminal={"closed"},
)
```

- 服务层只调 `TICKET.check(from_, to)`
- 暴露 `GET /api/v1/meta/state-machine/ticket` 给前端生成按钮
- 入库前断言状态存在（开发期直接 500，暴露问题）

### 验收

- 前端工单按钮由接口生成（不再手写 NEXT_STATUS）
- 新增非法流转测试用例

---

## 剩余收尾项（不属于重构）

| 项 | 说明 | 成本 |
| --- | --- | --- |
| 日志轮转自动化 | 本地/VM 部署用；K8s 由 kubelet 轮转，无需 | 低（需要授权建 cron） |
| 三张首页进一步差异化 | 现在功能已区分，可再加平台级聚合指标 | 中 |
| 成员页 manager 文案 | 提示「项目管理员只能授 read/operate」 | 极低 |

---

## 建议排期

1. **A1**（2 天）：纯后端，机械替换，风险最低，收益最高
2. **A3**（1 天）：和 A1 无冲突，可并行
3. **A2 第一步**（1 天）：只读视图，不改数据
4. **A2 第二步**：等前两步稳定后再评估

在不做三项的前提下，系统仍可继续加功能；但每新增一个列表/详情接口，都要重复实现一遍可见性判断——这是当前最大的隐性成本。
