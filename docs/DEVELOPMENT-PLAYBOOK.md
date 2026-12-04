# AutoHealOps 开发流程手册（AI 驱动）

> 适用：老板 + AI 开发（无固定人力假设）。
> 目标：每个任务按规格落地，不漂移、不返工、可回滚。
> 配套：`DEVELOPMENT-REQUIREMENTS.md`（需求基线）、`PHASE1/2/3-5-IMPLEMENTATION-SPEC.md`（实现级规格）、`DEVELOPMENT-TRACKER.md`（进度）。

---

## 1. 角色

| 角色 | 职责 |
|---|---|
| 老板 | 需求确认、优先级、验收、生产发布授权 |
| AI（小吴） | 拆任务、实现、测试、文档、提交、部署到测试/UAT、汇报 |
| 代码评审 | 老板或另一个 AI 会话按清单评审 |

---

## 2. 核心原则

1. **规格先行**：没有 FR/AC 的任务不做。
2. **一次一个任务**：一个会话只做一个任务，避免上下文污染。
3. **最小实现**：先落地可验证的最小闭环，再优化。
4. **不扩范围**：实现中发现需求问题 → 停下来改规格，不顺手做。
5. **不装依赖**：需要新依赖先请示（老板环境原则）。
6. **文件边界**：只改任务白名单内的文件；公共文件单一 owner。
7. **可回滚**：迁移/配置/发布都有回滚方案。
8. **证据驱动**：汇报给命令输出/测试结果/截图，不给“应该可以”。

---

## 3. 开发流程（10 步）

### Step 0：选任务
- 从 `DEVELOPMENT-TRACKER.md` 取一个 `pending` 任务。
- 确认依赖已完成；未完成不启动。

### Step 1：读规格
- 读该任务的 FR/AC + 实现级规格 + 相关代码。
- 输出 3–5 行实现计划（改哪些文件、迁移、测试）。
- 有歧义 → 先问老板，不猜。

### Step 2：建任务卡
复制第 4 节模板，填：目标/文件白名单/禁止/验收/测试命令。
- 任务卡写入 `memory/` 或直接放会话里；长期任务进 tracker。

### Step 3：建分支
```bash
git checkout main
git pull --ff-only
git checkout -b feat/p1-a2-approval
```
- 文档任务可直接 main；代码任务用 feature 分支。
- 分支名：`feat/p<phase>-<id>-<short>` / `fix/<id>-<short>`。

### Step 4：迁移（如涉及）
- 先写迁移，再写模型/服务。
- 迁移必须可 `upgrade`/`downgrade`。
- 迁移前查脏数据；唯一索引先清理。
- 本地跑：
```bash
cd api-server
./.venv/bin/python -m alembic upgrade head
./.venv/bin/python -m alembic downgrade -1
./.venv/bin/python -m alembic upgrade head
```

### Step 5：实现
- 顺序：模型 → 服务 → API → UI → 测试。
- 只改白名单文件。
- 公共接线（`models/__init__.py`、`main.py`、`App.tsx`、`services/api.ts`）由单一 owner 做。
- 不引入新依赖；必须用时先请示。

### Step 6：自测
- 单元测试 + 目标接口冒烟。
- 前端：`npx tsc -b --noEmit` + 手动点通。
- 后端：启动服务，`curl` 关键接口。
- 迁移：本地 upgrade/downgrade。

### Step 7：跑门禁
```bash
# 全量 CI（推荐）
./scripts/ci_check.sh --with-frontend-build

# 分项
cd api-server && ./.venv/bin/python -m compileall -q app alembic
cd ai-service && ./.venv/bin/python -m compileall -q app
cd frontend && npx tsc -b --noEmit && npm run build
cd k8s-executor && go build ./... && go test ./...
```
- 失败必须修到全绿，不能“下个任务再修”。

### Step 8：提交
```bash
git add <只加本任务文件>
git commit -m "feat(approval): 统一审批 biz_type 与执行分发"
```
- 禁止 `git add -A`（会吞别的半成品）。
- 提交信息：`feat|fix|docs|chore(scope): 描述`。
- 一个任务一个提交；大任务可拆多个原子提交。

### Step 9：部署测试环境 + 冒烟
- 测试环境：`ssh root@192.168.6.36`
- 按 `docs/DEPLOYMENT.md` 部署；跑关键链路。
- 记录：接口耗时、错误日志、数据核对。
- 不通过 → 回滚/修复，不带病进 UAT。

### Step 10：验收 + 更新 tracker
- 对照 AC 逐条勾选。
- 更新 `DEVELOPMENT-TRACKER.md`：状态/百分比/备注/commit。
- 汇报：结论 + 改了什么 + 验证数字 + 风险。
- 任务关闭；下一个任务新会话。

---

## 4. 任务卡模板

```markdown
## 任务卡：<ID> <名称>

### 目标
<一句话，可验收>

### 文件白名单
- path/a
- path/b

### 禁止
- 不改 <公共文件>
- 不装新依赖
- 不改 <无关模块>

### 规格
- FR: ...
- AC: ...

### 迁移
- 有/无；revision: ...

### 测试
- 单元: ...
- 接口: ...
- 前端: ...
- 门禁: ./scripts/ci_check.sh --with-frontend-build

### 回滚
- 代码: revert commit
- 迁移: alembic downgrade -1
- 配置: ...
```

---

## 5. Definition of Ready（开工前）

- [ ] 需求 ID 在基线文档中
- [ ] FR/AC 明确
- [ ] 依赖已完成
- [ ] 文件白名单明确
- [ ] 迁移方案明确
- [ ] 测试命令明确

## 6. Definition of Done（完成）

- [ ] FR 全部满足
- [ ] AC 全部通过
- [ ] 单元/集成测试通过
- [ ] 关键链路 e2e/冒烟
- [ ] 迁移 upgrade/downgrade 通过
- [ ] 权限/审计/错误处理
- [ ] 文档更新
- [ ] CI 全绿
- [ ] 测试环境验证
- [ ] 回滚方案
- [ ] tracker 更新

---

## 7. 分支 / 提交 / 文件边界

### 分支
- `main`：稳定；只接受通过门禁的合并。
- `feat/p<phase>-<id>-<short>`：功能。
- `fix/<id>-<short>`：缺陷。
- `docs/<topic>`：文档。

### 提交
- `feat(scope): ...`
- `fix(scope): ...`
- `docs: ...`
- `chore(scope): ...`
- 禁止把多个任务混在一个提交。

### 文件边界
- 每个任务只改白名单。
- 公共文件（单一 owner）：
  - `api-server/app/models/__init__.py`
  - `api-server/app/main.py`
  - `api-server/alembic/versions/*`（迁移链）
  - `frontend/src/App.tsx`
  - `frontend/src/components/MainLayout.tsx`
  - `frontend/src/services/api.ts`
- 并行任务不得同时改同一文件；冲突由 owner 收口。

---

## 8. 迁移规范

1. 一个任务一个 revision；revision 链连续。
2. 新列尽量 nullable / 有 server_default。
3. 唯一索引前先查重/清理；提供清理 SQL。
4. 大表变更评估锁表；必要时在线 DDL/分批。
5. 迁移必须能在测试库跑通，再进 UAT/生产。
6. 生产迁移前备份：
```bash
./scripts/backup_mysql.sh
```
7. 回滚：
```bash
cd api-server && ./.venv/bin/python -m alembic downgrade -1
```

---

## 9. 测试门禁

### 必跑
```bash
./scripts/ci_check.sh --with-frontend-build
```

### 分项
```bash
# Python 编译
cd api-server && ./.venv/bin/python -m compileall -q app alembic
cd ai-service && ./.venv/bin/python -m compileall -q app

# Python 单测
cd api-server && ./.venv/bin/python -m unittest discover -s tests -p 'test_*.py'
cd ai-service && ./.venv/bin/python -m unittest discover -s tests -p 'test_*.py'

# 前端
cd frontend && npx tsc -b --noEmit && npm run build

# Go
cd k8s-executor && go build ./... && go test ./...

# 契约/配置
./scripts/openapi.sh --check
./scripts/gen-k8s-config.sh --print >/dev/null
```

### 手工冒烟
- 登录 → 目标页面 → 关键操作 → 数据核对。
- 权限：用非 admin 账号验证越权。
- 审批：申请人/审批人/执行结果。
- 失败路径：目标不存在、无权限、并发。

---

## 10. 部署与回滚

### 环境
| 环境 | 地址 | 用途 |
|---|---|---|
| 测试 | `ssh root@192.168.6.36` | 功能验证 |
| UAT | `ssh root@10.10.76.33` | 预生产/业务验收 |
| 生产 | `ssh root@173.34.24.163` | 生产发布（需老板授权） |

### 部署
- 按 `docs/DEPLOYMENT.md` / `scripts/release_platform.sh`。
- 部署前：备份 DB/配置；记录当前镜像 tag/digest。
- 部署后：健康检查、关键接口、日志无 ERROR。

### 回滚
- 代码：`scripts/rollback_platform.sh` 或回退镜像 tag。
- DB：`alembic downgrade`（仅当迁移可回滚）。
- 配置：恢复备份。
- 回滚后：验证核心链路。

### 生产红线
- 生产发布必须老板明确授权。
- 数据库诊断默认只给方案，不执行修改。
- 高危操作走审批。

---

## 11. AI 开发规则

1. **一个会话一个任务**；做完 `/new`。
2. **先读规格再动手**；不读就写 = 返工。
3. **先落地最小实现**；不长期探索。
4. **不扩范围**；发现需求问题先停下。
5. **不装依赖**；必须装先请示。
6. **不改公共文件**（除非任务 owner）。
7. **不 `git add -A`**。
8. **不谎报**；没跑就说没跑。
9. **不猜**；歧义问老板。
10. **有进度就报**；长任务中途给结论/阻塞点。

---

## 12. 进度跟踪

`DEVELOPMENT-TRACKER.md` 字段：
- ID / 任务 / Phase / 状态 / 百分比 / 依赖 / 验收 / commit / 备注。
- 状态：`pending` / `in_progress` / `blocked` / `done`。
- 百分比口径：按 AC 完成数/总数；初评可估，代码评审后校准。
- 每周/每 Phase 结束复盘：完成/阻塞/变更。

---

## 13. 变更控制

- 需求变化 → 先改 `DEVELOPMENT-REQUIREMENTS.md` + 实现级规格 + AC。
- 代码变化 → 必须对应任务卡。
- 紧急缺陷 → 可先修，24h 内补文档/测试。
- 变更记录：日期/条目/原因/影响/批准人。

---

## 14. 发布 Checklist

- [ ] CI 全绿
- [ ] 测试环境验证
- [ ] UAT 验证（如需要）
- [ ] DB 备份
- [ ] 迁移可回滚
- [ ] 镜像 tag/digest 记录
- [ ] 回滚脚本可用
- [ ] 监控/告警正常
- [ ] 老板授权（生产）
- [ ] 发布后 30 分钟观察

---

*本手册是开发执行基线；与需求文档冲突时，以需求文档为准。*
