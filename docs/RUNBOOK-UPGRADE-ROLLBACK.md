# Runbook：升级、回滚与常见故障（I3）

> 配套：`docs/DEPLOYMENT.md`（部署/备份恢复）、`docs/RUNBOOK-STARTUP-FAILURE.md`（启动失败）。
> 原则：**先备份、后迁移、再滚动重启、最后验证**；任何高风险操作先留回滚路径。

---

## 1. 发布前检查清单

- [ ] 代码已合并到目标分支，`scripts/ci_check.sh` 通过（含 gateway 路由清单一致性）
- [ ] 新增迁移已评审：`cd api && ./.venv/bin/alembic heads` 只有一个 head
- [ ] 备份数据库（见 §5）
- [ ] 备份当前镜像 tag / 当前部署版本号
- [ ] 确认无在途高风险操作（审批执行中、批量任务运行中）
- [ ] 变更窗口与通知已确认

---

## 2. 升级流程

### 2.1 Docker Compose

```bash
cd /opt/autohealops           # 或实际部署目录
git pull                      # 或解压新版本包
make routes                   # 路由清单与 api 同步（A1 后必须）
docker compose build
docker compose up -d          # 只重建有变化的服务
docker compose ps
```

迁移（api-server 是 schema owner，**必须在 api 启动前/后按部署文档执行**）：

```bash
docker compose exec api ./.venv/bin/alembic upgrade head
```

### 2.2 Kubernetes

```bash
./scripts/gen-k8s-config.sh            # 配置覆盖度
kubectl -n autohealops apply -f k8s/
kubectl -n autohealops rollout status deploy/api deploy/ai deploy/edge deploy/console
kubectl -n autohealops get pods
```

迁移：

```bash
kubectl -n autohealops apply -f k8s/migrate-job.yaml
kubectl -n autohealops logs job/autohealops-migrate -f
```

### 2.3 升级后验证（必须）

```bash
curl -fsS http://<平台>/health
curl -fsS http://<平台>/ready
curl -fsS http://<平台>/api/v1/stats/platform-health -H "Authorization: Bearer <token>"
```

- 登录 → 仪表盘有数据
- 告警列表 / 工单 / 审批中心可打开
- 集群详情、应用中心、Agent 接入状态正常
- `docker compose logs --tail=100 api` 无持续异常

---

## 3. 回滚流程

### 3.1 应用回滚（优先）

```bash
# Docker Compose：切回上一版镜像 tag
docker compose down
IMAGE_TAG=<previous> docker compose up -d

# K8s：回滚 Deployment
kubectl -n autohealops rollout undo deploy/api
kubectl -n autohealops rollout undo deploy/ai
kubectl -n autohealops rollout status deploy/api
```

### 3.2 数据库回滚

- **默认不做 downgrade**：新增列/表通常向后兼容，应用回滚后旧代码可继续运行。
- 只有确认新迁移破坏旧代码时才执行：
  ```bash
  cd api && ./.venv/bin/alembic downgrade -1
  ```
  执行前必须有备份；downgrade 后立即验证旧版本读写。
- 回填类迁移（如 approvals.project_id）不可逆，回滚应用即可，保留数据。

### 3.3 回滚后验证

同 §2.3，并额外确认：告警/工单/审批数据无丢失，Agent 隧道重连正常。

---

## 4. 常见故障处置

### 4.1 api-server 起不来

1. 看日志：`logs/api-server.log` 或 `docker compose logs api`
2. 常见原因：
   - MySQL/Redis 不可达 → 检查网络与 `DATABASE_URL`/`REDIS_URL`
   - 弱密钥（生产会拒绝启动）→ 检查 `JWT_SECRET_KEY`/`INTERNAL_TOKEN`
   - 迁移未执行 → `alembic upgrade head`
3. 参考 `docs/RUNBOOK-STARTUP-FAILURE.md`

### 4.2 网关 404 / 502

- 404：静态路由清单未包含该接口 → `make routes` 后重启 edge
- 502：api 未监听 → 先修 api；确认 `API_SERVER_URL`
- `/docs`、`/metrics` 返回 404 属预期（网关隐藏）

### 4.3 Agent 离线

- 平台：`GET /api/v1/agent-endpoints?status=disconnected` 或集群列表看 agent 状态
- 检查 Agent Pod/进程日志、出站 9095 连通性、token 是否被吊销/过期
- 需要重装：向导页 rotate-token 后重新安装

### 4.4 审批通过但未执行

- 查 `GET /api/v1/approvals/{id}`：status 应为 `executed`；failed 看 `result`
- 常见：params_hash 不一致（审批后计划被改）、目标不存在、执行器未注册
- 手动重试：`POST /api/v1/approvals/{id}/execute`（申请人/admin）

### 4.5 告警风暴 / 重复告警

- 先看是否同一 dedup_key 未合并：告警列表默认合并
- 检查是否有反复重启的组件（api dev-reload、agent 重连）
- 必要时临时屏蔽：告警屏蔽页（admin）

### 4.6 磁盘/日志增长

- 日志轮转：`scripts/rotate_logs.sh`（crontab 每小时，>50MB 才转）
- 证据库/会话历史保留期：`findings` 默认 30 天；agent 会话按系统设置
- 慢 SQL 明细表按 7 天清理（后台任务）

---

## 5. 备份与恢复（摘要）

```bash
# MySQL 备份
mysqldump -h<host> -uroot -p --single-transaction --routines --triggers autohealops \
  | gzip > autohealops-$(date +%F-%H%M).sql.gz

# 恢复（停 api 后）
gunzip -c autohealops-YYYY-MM-DD.sql.gz | mysql -h<host> -uroot -p autohealops
```

- 恢复顺序：MySQL → Redis（可空）→ api → ai/executor → 前端
- Agent CA/PVC 必须一并备份（`docs/DEPLOYMENT.md` §PKI）
- 定期验证备份可恢复（至少季度一次）

---

## 6. 安全相关应急

- **密钥疑似泄漏**：轮换 `JWT_SECRET_KEY`/`INTERNAL_TOKEN`，全部服务一起重启；旧 token 立即失效
- **Agent token 泄漏**：向导页吊销或 rotate，重装 Agent
- **误删数据**：停止写入 → 从最近备份恢复 → 核对审计链（`/api/v1/audit/verify-chain`）
