# AGENTS.md — AutoHealOps 项目规约

> 这是**项目级**规约。OpenClaw 只自动注入 workspace 的 AGENTS.md，本文件必须显式读取
> （已在 `~/.openclaw/workspace/AGENTS.md` 的「项目索引」里登记）。
> **开工前必读：本文件 + `TASK.md` + `DESIGN.md`。**

## 0. 一句话

多 Kubernetes 集群管理 + AI 诊断自愈平台。客户端唯一入口是 `edge:8000`。

## 1. 架构与服务（2026-12 改名后，勿再用旧名）

| 服务 | 目录 | 语言 | 端口 | 职责 |
| --- | --- | --- | --- | --- |
| `edge` | `edge/` | Go | 8000 / 9095 | 唯一对外网关；路由从 api `/internal/routes` 拉取 |
| `api` | `api/` | Python/FastAPI | 8080 | 控制面：业务/认证/RBAC/审批/审计 |
| `ai` | `ai/` | Python/FastAPI | 9000 | AI 诊断、方案生成，只被 api 调 |
| `hub` | `api/` 内 | Python | 9095 / 9096 | Agent 连接枢纽（原 agent-tunnel） |
| `executor` | `executor/` | Go/gRPC | 9090 | K8s 执行面、故障 watch |
| `executor-logs` | `executor/` | Go | 9099 | 日志流（独立进程） |
| `console` | `console/` | React18 + AntD5 + Vite5 + TS | 5173(dev) | UI，只被 edge 访问 |
| `agent` | `agent/` | Go | — | 被管集群 Agent，外连 `hub:9095` |

旧名对照：gateway→edge、api-server→api、ai-service→ai、k8s-executor→executor、agent-tunnel→hub、frontend→console。

## 2. 常用命令（照抄，别自己发明）

```bash
./install.sh --check          # 环境预检，不改任何东西
./install.sh                  # 本地起全套（venv + executor + 迁移 + 启动）
make migrate                  # alembic upgrade head
make test                     # api + ai 单测
make ci                       # 全量校验 8 步（推荐，唯一权威）
./scripts/ci_check.sh --with-frontend-build   # 含前端生产构建
cd console && npm run build   # 前端单独构建（tsc -b && vite build）
cd executor && go build ./... # executor 单独编译
cd edge && go build ./...     # edge 单独编译
make routes                   # 改了 api 路由后必须执行，重生成 edge/routes.json
```

本地端口：edge 8000 / console 5173（大屏 `/screen`）/ api 8080 / hub 9095+9096 / ai 9000 / executor 9090 / executor-logs 9099。
数据依赖外部 MySQL + Redis（192.168.6.99）。

## 3. 验收标准（什么算"做完了"）

- 后端任何改动 → `make ci` 全绿（不是"能编译"就算）
- 前端任何改动 → `npm run build` 通过 **且** 说明页面上怎么点能看出来（最好截图）
- 接口/路由改动 → `make routes` 后 `edge/routes.json` 有 diff 并一起提交
- 表结构改动 → 新增迁移文件 + `make migrate` 成功
- 新增环境变量 → 必须在 `k8s/` 的 ConfigMap/Secret 有归属（CI 第 8 步会查）
- **禁止**只报"已实现/已完成"而不给验证输出

## 4. 红线

- 生产 K8s（173.34.24.163）**未经老板明确授权，绝不 apply / delete / rollout**
- 数据库诊断只给方案、不执行修改（老板明确授权除外）
- `api` 只能 **1 副本**（agent 连接表在进程内）
- **不装新依赖**（Python/Go/前端都是），需要装先请示
- 不动 `.env`/密钥；不提交 `data/`、`logs/`、`*.venv`
- 有 15+ 未提交改动时，`git add` 必须用具体路径，禁用 `git add -A`

## 5. 文件边界（子代理并行时必守）

壳层/公共接线文件**只由主会话改**：

- `api/app/main.py`、`api/app/api/__init__.py`、`api/app/models/__init__.py`
- `api/alembic/` 迁移链（迁移只能串行追加）
- `console/src/App.tsx`、`console/src/components/MainLayout.tsx`、`console/src/services/api.ts`
- `edge/routes.json`（生成物，只能 `make routes` 产出）
- `executor/proto/executor.proto` ↔ `api/app/proto/executor.proto`（两份必须完全一致）

子代理只写自己那份**新文件**；禁止改上面这些。

## 6. 任务闭环 SOP（每个需求都走）

1. 把老板的话翻译成三条写进 `TASK.md`：**做什么 / 像谁（参照）/ 怎么算完成（验收）**
2. 出**文件级**拆解表；老板说"直接干"或点头后再动手
3. `update_plan` 记录步骤，边做边更新
4. 实现 → 跑验收命令
5. `TASK.md` 逐项打勾 → 汇报「改了哪些文件 + 验证命令的关键数字」
6. 一个需求一个 commit，按路径 add

需求含糊时**先问**，不要猜着做完再返工。

## 7. 已知坑（踩过的）

- `executor.proto` 两份不同步 → CI 第 0 步直接挂
- 改了 api 路由没跑 `make routes` → CI 路由一致性挂
- 新配置项没进 ConfigMap/Secret → CI 第 8 步挂
- 前端 `React.StrictMode` 下 effect 双跑：慢接口别放首屏 `await`，否则进页面卡死
- `performance_schema` 的 DIGEST_TEXT 是 `?` 占位、函数名带空格，EXPLAIN 前必须归一化
- 子代理常见失败：先探索太久被 abort → brief 里写死"先落地最小实现"

## 8. 索引

- UI 规范：`DESIGN.md`（色彩/间距/组件/新页面 checklist）
- 任务板：`TASK.md`
- 架构：`docs/ARCHITECTURE.md`、`docs/API-CONTRACT.md`、`docs/ACCESS-CONTROL.md`
- 部署：`README.md`、`install.sh`、`k8s/`
