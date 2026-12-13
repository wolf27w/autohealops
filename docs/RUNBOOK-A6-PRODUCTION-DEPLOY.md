# Runbook：A6 生产部署

> 适用范围：AutoHealOps 平台首次上生产 / 大版本发布到生产 Kubernetes。
> 配套文档：`docs/DEPLOYMENT.md`（部署与备份恢复）、`docs/RUNBOOK-UPGRADE-ROLLBACK.md`（升级/回滚通则）、`k8s/README.md`（清单与硬约束）。
> 状态：**未执行**。本文是人工操作手册，不是自动发布脚本。
> 最后更新：2026-12-13

---

## 0. 三条红线（先读，违反任一条立即停止）

1. **不自动执行**
   本文所有 `apply / delete / patch / scale / rollout` 必须由有权限的运维人员逐条执行、逐条核对输出。
   禁止把本文命令封装成 CI/CD 自动任务，禁止脚本持有生产 kubeconfig。

2. **不 apply 生产**
   仓库、CI、开发机默认都不指向生产。生产操作只在变更窗口内、由运维在本机显式指定 context 执行。
   `scripts/preflight_prod.sh` 只读；对名称含 `prod/prd/production` 的 context 默认拒绝，必须显式加 `--allow-production`。

3. **api 只能 1 副本**
   本次 A6 发布固定 `deployment/api` 为 `replicas: 1`，**不接受例外**。
   仓库当前清单为 `replicas: 2`，这是 R2「agent 隧道拆到独立 hub」后的能力，**不是本次 A6 的默认值**，发布前必须按 §2.8 改回 1。
   后续如确需多副本，必须另开变更评审，并同时满足：
   - `api-config` 中 `AGENT_GATEWAY_MODE=remote`（不能是空值，空值代码默认 `inproc`）；
   - `deployment/hub` 恰好 1 副本，且 PVC `autohealops-agent-ca` 为 RWO；
   - `api-hpa.minReplicas >= 2`、`api-pdb.minAvailable <= 1`；
   - 重新跑 `preflight_prod.sh`，副本相关检查无阻断。

> 口径修正：`k8s/migrate-job.yaml` 里的 Job 名是 **`api-migrate`**。
> 旧文档 `RUNBOOK-UPGRADE-ROLLBACK.md` 中的 `job/autohealops-migrate` 是笔误；
> 其中的 `kubectl apply -f k8s/` 也不适用于本流程（会打乱顺序，并可能把模板 ConfigMap 一起 apply）。

---

## 1. 拓扑与资源清单

### 1.1 生产拓扑

```
浏览器 ──HTTPS──▶ Ingress(autohealops-ingress) ──▶ Service/edge:8000
                                                   ├─ /api/v1/**、/mcp ──▶ Service/api:8080
                                                   └─ /             ──▶ Service/console:80
agent ──TCP 9095(mTLS)──▶ edge:9095 ──▶ Service/hub:9095 ──9096──▶ api
api ──▶ executor:9090 / executor-logs:9099 / ai:9000
```

- `hub`：agent 隧道网关，**固定 1 副本**（连接表在进程内 + CA 卷 RWO）。
- `executor`：有状态 watcher，**固定 1 副本**，多副本会重复 watch、重复告警。
- `executor-logs`：日志流服务，与 executor 同镜像、不同角色。
- `api`：本次 A6 **固定 1 副本**（后续评审条件见 §0 红线 3）。

### 1.2 资源名速查（以 `k8s/` 清单为准）

| 类型 | 名称 |
|---|---|
| Namespace | `autohealops` |
| Secret | `autohealops-secrets`、`autohealops-backup-secret` |
| ConfigMap | `api-config`、`executor-config`、`ai-config` |
| PVC | `autohealops-agent-ca`、`autohealops-backup-pvc` |
| Job | `api-migrate` |
| CronJob | `autohealops-db-backup` |
| Deployment | `api`、`hub`、`executor`、`executor-logs`、`ai`、`console`、`edge` |
| Service | `edge`、`api`、`executor`、`executor-logs`、`ai`、`console`、`hub` |
| Ingress | `autohealops-ingress` |
| HPA | `api-hpa`、`ai-hpa` |
| PDB | `api-pdb`、`ai-pdb` |

### 1.3 apply 顺序（不要用 `kubectl apply -f k8s/`）

| 步骤 | 文件 | 创建/更新 |
|---|---|---|
| 1 | `k8s/namespace.yaml` | Namespace |
| 2 | `k8s/generated/configmap.yaml` + `k8s/generated/secret.yaml` | ConfigMap / Secret |
| 3 | `k8s/pvc-agent-ca.yaml` | PVC `autohealops-agent-ca` |
| 4 | 先建 `autohealops-backup-secret`，再 `k8s/backup-cronjob.yaml` | 备份 Secret / PVC `autohealops-backup-pvc` / CronJob |
| 5 | `k8s/migrate-job.yaml` | Job `api-migrate`（先 delete 再 apply） |
| 6 | `k8s/deployments.yaml` + `k8s/edge.yaml` | 7 个 Deployment |
| 7 | `k8s/services.yaml` + `k8s/ingress.yaml` | Service / Ingress |
| 8 | `k8s/hpa.yaml` + `k8s/pdb.yaml` + `k8s/networkpolicy.yaml` | HPA / PDB / NetworkPolicy |

> `k8s/configmap.yaml` 是人工模板（占位 `REPLACE_ME`），`k8s/generated/configmap.yaml` 是从 `.env` 生成的真实值。
> **只 apply generated 那一份**；两份同名，后 apply 的会覆盖前一份。
>
> 注：`k8s/README.md` 把 PVC 写在 config/secret 之前；两者没有依赖，本手册按 A6 操作单要求
> 先 config/secret、后 PVC，结果等价。

---

## 2. 部署前（全部完成才能进窗口）

### 2.1 变更窗口与冻结

- [ ] 变更单已审批：时间窗、影响面、执行人、复核人、回滚决策人
- [ ] 通知已发：业务方、值班群、相关集群 owner
- [ ] 冻结在途高风险操作：审批执行中、批量修复、agent 升级、数据库 DDL
- [ ] 确认无正在运行的诊断/修复任务（避免迁移时锁表）
- [ ] 记录当前版本与回滚点（见 §2.6）

### 2.2 备份（顺序：数据库 → CA → 密钥确认）

**数据库备份（必须可解压、可核对行数）**

```bash
TS=$(date +%Y%m%d-%H%M%S)
mysqldump -h<MYSQL_HOST> -P3306 -u<MYSQL_USER> -p \
  --single-transaction --routines --triggers --events --set-gtid-purged=OFF \
  autohealops | gzip > "/secure/backup/autohealops-${TS}.sql.gz"

gzip -t "/secure/backup/autohealops-${TS}.sql.gz"
ls -lh "/secure/backup/autohealops-${TS}.sql.gz"
```

- [ ] 备份文件落到独立磁盘/对象存储，不与被部署机同盘
- [ ] 记录文件路径、大小、sha256
- [ ] 抽样核对关键表行数（`alerts`、`tickets`、`agent_endpoints`）

**Agent CA 备份（丢了所有 agent 证书失效）**

```bash
./scripts/backup_agent_ca.sh /secure/backup/agent-ca
```

- [ ] 产物 `agent-ca-<时间戳>.tgz` 已异地保存
- [ ] 确认包含 `ca.crt / ca.key / server.crt / server.key`

**ENCRYPTION_KEY**

- [ ] 已从密钥管理系统确认当前值，并确认备份包可解密
- [ ] **不要**在终端 `echo`、不要贴到聊天/工单
- [ ] 备份包与 `ENCRYPTION_KEY` 分开保存（放在一起等于没加密）

### 2.3 镜像 tag 固化（禁止 `:latest`）

需要固定的 5 个镜像：

| 服务 | 镜像 | 本次 tag / digest |
|---|---|---|
| api / hub / migrate | `autohealops/api` | |
| executor / executor-logs | `autohealops/executor` | |
| ai | `autohealops/ai` | |
| console | `autohealops/console` | |
| edge | `autohealops/edge` | |

要求：

- [ ] 所有镜像使用**不可变 tag**（如 `2026.12.13-1`）或 `@sha256:<digest>`，禁止 `latest`
- [ ] 用只读方式确认镜像在目标仓库存在（不要在生产节点 `docker pull` 制造额外流量）：
  ```bash
  docker buildx imagetools inspect <REGISTRY>/autohealops/api:<TAG>
  # 或 crane digest <REGISTRY>/autohealops/api:<TAG>
  ```
- [ ] 把 digest 填进上表；回滚时按 digest 拉回，不依赖 tag
- [ ] `k8s/migrate-job.yaml` 的 `image` 必须与本次 `api` 镜像**完全一致**
- [ ] 若清单里仍是 `:latest`，先在发布分支改成本次 tag，再 apply；不要指望集群侧缓存

### 2.4 Secret / ConfigMap 检查

```bash
./scripts/gen-k8s-config.sh --check
```

- [ ] 生成器覆盖度校验通过，`k8s/generated/{configmap,secret}.yaml` 是本次要 apply 的版本
- [ ] `generated/` 未进 git（`git status` 不出现真实密钥）

`Secret autohealops-secrets` 必含：

- [ ] `DATABASE_URL`（生产专用账号，最小权限）
- [ ] `REDIS_URL`
- [ ] `JWT_SECRET_KEY`（强随机，不能与 UAT 相同）
- [ ] `INTERNAL_TOKEN`（强随机，不能回退到 JWT）
- [ ] `ENCRYPTION_KEY`（32 字节 / 256 位；**一旦定下不可更改**）

`ConfigMap api-config` 生产口径：

- [ ] `ENVIRONMENT=production`（弱密钥会拒绝启动）
- [ ] `ENABLE_API_DOCS=false`
- [ ] `CORS_ORIGINS=https://<真实域名>`
- [ ] `AGENT_GATEWAY_PUBLIC_ADDR=<真实对外地址>:9095`（不能是 `REPLACE_ME` / `example.com`）
- [ ] `AGENT_GATEWAY_MODE=remote`（使用 hub 时）；若为 `inproc`，api 必须 1 副本
- [ ] `AGENT_GATEWAY_INTERNAL_ADDR=hub:9096`
- [ ] `AGENT_IMAGE` 指向可拉取的 agent 镜像，且不是 `latest`

`ConfigMap executor-config` 生产口径：

- [ ] `CLUSTER_ENV_TAG=prod`（模板默认 `uat`，必须改）
- [ ] `API_SERVER_URL=http://api:8080`

> 改了 `AGENT_GATEWAY_PUBLIC_ADDR` 之后，**必须重启 api** 才会按新 SAN 重签服务端证书；
> 否则 agent 报 `certificate is valid for <旧地址>, not <新地址>`。

### 2.5 迁移顺序与兼容性

- [ ] `cd api && ./.venv/bin/alembic heads` 只有一个 head
- [ ] 新增迁移已评审：是否有 `DROP / 改类型 / 非空无默认` 等破坏性操作
- [ ] 迁移对旧版本代码向后兼容（应用回滚后旧代码还能跑）
- [ ] 迁移前备份已完成（§2.2）
- [ ] 迁移由 Job `api-migrate` 执行，不靠 api Pod 启动时跑（`deployments.yaml` 已设 `RUN_MIGRATIONS=false`）

### 2.6 回滚点记录（部署前必须写进变更单）

```bash
CTX=<prod-context>
NS=autohealops

kubectl --context "$CTX" -n "$NS" get deploy -o wide
for d in api hub executor executor-logs ai console edge; do
  echo "== $d =="
  kubectl --context "$CTX" -n "$NS" get deploy "$d" \
    -o jsonpath='{.spec.template.spec.containers[*].image}{"\n"}' 2>/dev/null || true
done
kubectl --context "$CTX" -n "$NS" rollout history deploy/api
git rev-parse HEAD
```

记录：

| 项目 | 值 |
|---|---|
| Git commit | |
| api 镜像 digest | |
| executor 镜像 digest | |
| ai 镜像 digest | |
| console 镜像 digest | |
| edge 镜像 digest | |
| DB 备份路径 / sha256 | |
| Agent CA 备份路径 | |
| api 当前 revision | |
| 回滚决策人 | |

### 2.7 前置检查脚本

```bash
# 只读检查（推荐先 dry-run 看命令）
./scripts/preflight_prod.sh --context "$CTX" --dry-run

# 真实只读检查
./scripts/preflight_prod.sh --context "$CTX"

# 如果 context 名称含 prod，需要显式确认
./scripts/preflight_prod.sh --context "$CTX" --allow-production
```

判定：

- 退出码 `0` + **阻断 0** → 可以进入 §3
- 退出码 `1` → 存在阻断，禁止部署，逐项修复后重跑
- 只有警告 → 逐条在变更单里写明接受理由，再继续

脚本检查 9 组：context / namespace / Secret / ConfigMap / 镜像 tag / 迁移 Job / PVC / 备份 CronJob / 副本与入口策略。

### 2.8 A6 基线清单差异（发布分支必须确认）

按 §0 红线 3（api=1）发布时，发布分支必须包含以下差异；否则 preflight 会阻断或警告：

- [ ] `k8s/deployments.yaml`：`deployment/api` 的 `replicas: 2` → `1`
- [ ] `k8s/hpa.yaml`：本次不 apply `api-hpa`；若保留，必须把 `minReplicas` 和 `maxReplicas` 都改成 `1`（否则 HPA 会在负载上升时扩到 2+）
- [ ] `k8s/pdb.yaml`：`api-pdb.minAvailable: 2` → `0`（或不 apply `api-pdb`）
- [ ] `k8s/migrate-job.yaml`：`image` 改为本次 api tag/digest
- [ ] `k8s/ingress.yaml`：`host` 改为真实域名，补 `tls`

> 本次 A6 固定 api=1。若后续单独评审通过 api=2，则保留 `replicas: 2`、`minReplicas: 2`、`maxReplicas: 5`、`minAvailable: 1`，并满足 §0 的四个条件；本次发布不适用。

---

## 3. 部署中（人工逐条执行）

### 3.0 设置变量

```bash
export CTX=<prod-context>
export NS=autohealops
export TAG=<本次发布tag>
export REGISTRY=<镜像仓库地址>
export BASE=https://<真实域名>
```

每一步执行后先看输出；出现 `Error`、`forbidden`、`NotFound` 立即停，不要继续下一条。

### 3.1 Namespace

```bash
kubectl --context "$CTX" apply -f k8s/namespace.yaml
kubectl --context "$CTX" get namespace "$NS"
```

### 3.2 ConfigMap / Secret

```bash
kubectl --context "$CTX" -n "$NS" apply -f k8s/generated/configmap.yaml
kubectl --context "$CTX" -n "$NS" apply -f k8s/generated/secret.yaml

kubectl --context "$CTX" -n "$NS" get configmap api-config executor-config ai-config
kubectl --context "$CTX" -n "$NS" get secret autohealops-secrets
```

- [ ] Secret 的 `DATA` 列数量与生成器输出一致（不打印值）
- [ ] 若本轮改了 `AGENT_GATEWAY_PUBLIC_ADDR`，在 §3.6 之后重启 api

### 3.3 PVC（agent CA）

```bash
kubectl --context "$CTX" -n "$NS" apply -f k8s/pvc-agent-ca.yaml
kubectl --context "$CTX" -n "$NS" get pvc autohealops-agent-ca
```

- [ ] `STATUS=Bound`
- [ ] 若是首次部署，确认 StorageClass 有可用 PV；`Pending` 不要继续

### 3.4 备份 Secret / CronJob（承载流量前必须就绪）

```bash
umask 077
cat > /tmp/autohealops-backup.env <<'EOF'
MYSQL_HOST=<host>
MYSQL_PORT=3306
MYSQL_USER=<user>
MYSQL_PASSWORD=<password>
MYSQL_DB=autohealops
ENCRYPTION_KEY=<与 autohealops-secrets 一致>
EOF

kubectl --context "$CTX" -n "$NS" create secret generic autohealops-backup-secret \
  --from-env-file=/tmp/autohealops-backup.env \
  --dry-run=client -o yaml | kubectl --context "$CTX" -n "$NS" apply -f -

rm -f /tmp/autohealops-backup.env
```

```bash
kubectl --context "$CTX" -n "$NS" apply -f k8s/backup-cronjob.yaml
kubectl --context "$CTX" -n "$NS" get cronjob autohealops-db-backup
kubectl --context "$CTX" -n "$NS" get pvc autohealops-backup-pvc
```

- [ ] CronJob 存在，`SCHEDULE=0 2 * * *`
- [ ] 备份 PVC `Bound`
- [ ] 首次部署建议手工触发一次并确认产物：
  ```bash
  kubectl --context "$CTX" -n "$NS" create job --from=cronjob/autohealops-db-backup backup-manual-$(date +%H%M)
  kubectl --context "$CTX" -n "$NS" wait --for=condition=complete job/backup-manual-<HHMM> --timeout=600s
  kubectl --context "$CTX" -n "$NS" logs job/backup-manual-<HHMM>
  ```

### 3.5 数据库迁移 Job（先 delete，再 apply）

Job 名固定，`apply` 不会重跑；不 delete 会直接复用到旧的完成状态。

```bash
kubectl --context "$CTX" -n "$NS" delete job api-migrate --ignore-not-found
kubectl --context "$CTX" -n "$NS" apply -f k8s/migrate-job.yaml

kubectl --context "$CTX" -n "$NS" wait --for=condition=complete job/api-migrate --timeout=900s
kubectl --context "$CTX" -n "$NS" logs job/api-migrate --tail=100
kubectl --context "$CTX" -n "$NS" get job api-migrate
```

- [ ] `COMPLETIONS=1/1`
- [ ] 日志最后是 `Running upgrade ...` 且无 traceback
- [ ] 失败（`backoffLimit` 用尽）→ **停止发布**，查 `kubectl describe job api-migrate` + Pod 日志；不要带病滚动

### 3.6 Deployment（7 个）

```bash
kubectl --context "$CTX" -n "$NS" apply -f k8s/deployments.yaml
kubectl --context "$CTX" -n "$NS" apply -f k8s/edge.yaml
```

**优先在 apply 前把 `deployments.yaml` / `edge.yaml` 的 `image` 改成固定 tag**；
下面的 `set image` 只用于「清单忘了改」的兜底，会多触发一次滚动。

**若清单里的镜像 tag 不是本次 tag**，apply 后立即逐个固定（容器名与 Deployment 同名）：

```bash
kubectl --context "$CTX" -n "$NS" set image deploy/api            api="${REGISTRY}/autohealops/api:${TAG}"
kubectl --context "$CTX" -n "$NS" set image deploy/hub            hub="${REGISTRY}/autohealops/api:${TAG}"
kubectl --context "$CTX" -n "$NS" set image deploy/executor       executor="${REGISTRY}/autohealops/executor:${TAG}"
kubectl --context "$CTX" -n "$NS" set image deploy/executor-logs  executor-logs="${REGISTRY}/autohealops/executor:${TAG}"
kubectl --context "$CTX" -n "$NS" set image deploy/ai             ai="${REGISTRY}/autohealops/ai:${TAG}"
kubectl --context "$CTX" -n "$NS" set image deploy/console        console="${REGISTRY}/autohealops/console:${TAG}"
kubectl --context "$CTX" -n "$NS" set image deploy/edge           edge="${REGISTRY}/autohealops/edge:${TAG}"
```

**api 副本红线**：A6 按 1 副本发布。若清单仍是 `replicas: 2`，首选在发布分支改成 1 再 apply；临时补救才用：

```bash
kubectl --context "$CTX" -n "$NS" scale deploy/api --replicas=1
```

> 只 scale 不改清单/HPA，下一次 apply 或 HPA 可能把副本拉回 2。见 §3.8。

等待滚动完成（按依赖顺序）：

```bash
for d in hub api executor executor-logs ai console edge; do
  kubectl --context "$CTX" -n "$NS" rollout status "deploy/$d" --timeout=300s
done
```

- [ ] 每个 Deployment 都 `successfully rolled out`
- [ ] `kubectl get pods` 全部 `Running`，`READY` 列全满
- [ ] 无 `ImagePullBackOff` / `CrashLoopBackOff` / `CreateContainerConfigError`

### 3.7 Service / Ingress

```bash
kubectl --context "$CTX" -n "$NS" apply -f k8s/services.yaml
kubectl --context "$CTX" -n "$NS" apply -f k8s/ingress.yaml

kubectl --context "$CTX" -n "$NS" get svc
kubectl --context "$CTX" -n "$NS" get ingress autohealops-ingress
```

- [ ] Service 的 `ENDPOINTS` 非空（用 `kubectl get endpoints` 或 `kubectl describe svc`）
- [ ] Ingress `ADDRESS` 已分配
- [ ] `host` / TLS secret 是真实域名，不是 `autohealops.example.com`

> 本步骤之前 Pod 可能因 DNS 找不到 `api`/`executor` 而重启；Service 建好后会自动恢复。
> 若持续 `CrashLoopBackOff`，先看 §6.2，不要盲目重启。

### 3.8 HPA / PDB / NetworkPolicy

**先按 api 副本策略改值，再 apply：**

| 场景 | `api-hpa.minReplicas` | `api-hpa.maxReplicas` | `api-pdb.minAvailable` |
|---|---|---|---|
| A6 本次发布 api=1 | 不 apply api-hpa / `1` | 不 apply api-hpa / `1` | `0`（或跳过 api-pdb） |
| 后续评审通过 api=2（本次不适用） | `2` | `5` | `1` |

> 单副本时 `minAvailable: 1` 等于「永远不允许驱逐」，节点 drain 会一直卡住；
> 因此基线要么把 `api-pdb.minAvailable` 改成 `0`，要么本轮不 apply `api-pdb`。
> 当前 `k8s/pdb.yaml` 写的是 `minAvailable: 2`，**不能原样 apply 到 api=1 的集群**。
> 同理，当前 `api-hpa` 的 `maxReplicas: 5` 会在负载上升时把 api 扩到多副本，**不能原样 apply**。

```bash
# 前提：已按 §2.8 在发布分支处理：
#   - hpa.yaml 移除 api-hpa（或 min/max 都改 1），保留 ai-hpa
#   - pdb.yaml 移除 api-pdb（或 minAvailable 改 0），保留 ai-pdb
kubectl --context "$CTX" -n "$NS" apply -f k8s/hpa.yaml
kubectl --context "$CTX" -n "$NS" apply -f k8s/pdb.yaml
kubectl --context "$CTX" -n "$NS" apply -f k8s/networkpolicy.yaml

kubectl --context "$CTX" -n "$NS" get hpa
kubectl --context "$CTX" -n "$NS" get pdb
kubectl --context "$CTX" -n "$NS" get networkpolicy
```

- [ ] `api-hpa` 不存在，或 `MINPODS=MAXPODS=1`（本次 A6 不允许自动扩到多副本）
- [ ] `api-pdb` 不存在，或 `minAvailable=0`，避免节点维护无法驱逐
- [ ] NetworkPolicy apply 后复测：`edge -> api`、`api -> executor/ai/hub` 仍通

---

## 4. 部署后验证

### 4.1 集群侧

```bash
kubectl --context "$CTX" -n "$NS" get pods -o wide
kubectl --context "$CTX" -n "$NS" get deploy
kubectl --context "$CTX" -n "$NS" get job api-migrate
kubectl --context "$CTX" -n "$NS" get pvc
kubectl --context "$CTX" -n "$NS" get events --sort-by=.lastTimestamp | tail -40
```

- [ ] 所有 Pod `Running`，重启次数为 0（或仅启动期 1 次）
- [ ] `api` 副本数 = 1（本次 A6 固定，不接受例外）
- [ ] `api-hpa` 不存在，或 `minReplicas=maxReplicas=1`（否则会扩到多副本）
- [ ] `api-pdb` 不存在，或 `minAvailable=0`（`minAvailable ≥ 副本数` 会卡住节点维护）
- [ ] `hub` = 1，`executor` = 1
- [ ] `api-migrate` `COMPLETIONS=1/1`
- [ ] 两个 PVC 均 `Bound`
- [ ] Events 无 `FailedScheduling` / `FailedMount` / `Unhealthy`

### 4.2 健康接口

```bash
curl -fsS "${BASE}/health"
curl -fsS "${BASE}/ready"
curl -fsS "${BASE}/api/v1/stats/platform-health" \
  -H "Authorization: Bearer <token>"
```

- [ ] `/health` 返回 200
- [ ] `/ready` 返回 200（DB/Redis 均可用）
- [ ] `platform-health` 返回正常，无 5xx
- [ ] `/docs` 返回 404（生产预期）

### 4.3 核心链路冒烟（逐项打勾，保留截图/命令输出）

| # | 链路 | 操作 | 通过标准 |
|---|---|---|---|
| 1 | 登录 | 浏览器打开 `${BASE}`，用生产账号登录 | 登录成功，无 401/500，跳转仪表盘 |
| 2 | 仪表盘 | 打开首页/仪表盘 | 指标卡有数据，无持续 loading，无 5xx |
| 3 | 告警列表 | 打开告警列表，切换筛选/翻页/详情 | 列表有数据，筛选生效，详情可打开 |
| 4 | Agent 在线 | 集群列表看 agent 状态；或 `GET /api/v1/agent-endpoints` | 目标集群 `connected`，hub 连接数 > 0 |
| 5 | 诊断一次 | 选一条测试告警触发诊断 | 有 trace/结论；只读工具；无真实变更执行 |

补充检查（建议）：

- [ ] 审批中心、工单列表可打开
- [ ] 集群详情能加载（节点/工作负载页不报错）
- [ ] `kubectl logs deploy/api --tail=200` 无持续 traceback
- [ ] `kubectl logs deploy/hub --tail=200` 无证书错误
- [ ] `kubectl logs deploy/executor --tail=200` 无重复告警/连接风暴

### 4.4 观察期（建议 30–60 分钟）

- [ ] 错误率、P95 延迟、5xx 数量在基线内
- [ ] MySQL 连接数、慢查询无异常上升
- [ ] Redis 连接正常
- [ ] Agent 无批量掉线
- [ ] AI 调用成本/超时在预算内
- [ ] 下一次备份 CronJob 成功（或已手工触发成功）
- [ ] 到达回滚决策时间点，明确「继续观察 / 回滚」

---

## 5. 回滚

### 5.1 触发条件（满足任一即启动回滚决策）

- `/health` 或 `/ready` 连续 5 分钟失败
- 登录不可用，或核心页面持续 5xx
- 所有 agent 掉线 / 隧道无法重连
- 迁移造成数据错误或旧代码无法读写
- 错误率、延迟超过变更单阈值

### 5.2 镜像回滚（优先）

```bash
# 查看历史
kubectl --context "$CTX" -n "$NS" rollout history deploy/api

# 回滚到上一版（或指定 revision）
kubectl --context "$CTX" -n "$NS" rollout undo deploy/api
# kubectl --context "$CTX" -n "$NS" rollout undo deploy/api --to-revision=<n>

# 其余本次变更的服务同样处理
kubectl --context "$CTX" -n "$NS" rollout undo deploy/ai
kubectl --context "$CTX" -n "$NS" rollout undo deploy/executor
kubectl --context "$CTX" -n "$NS" rollout undo deploy/executor-logs
kubectl --context "$CTX" -n "$NS" rollout undo deploy/console
kubectl --context "$CTX" -n "$NS" rollout undo deploy/edge
# 若 hub 镜像也变了：
kubectl --context "$CTX" -n "$NS" rollout undo deploy/hub
```

按记录的 digest 精确回滚（不依赖 tag）：

```bash
kubectl --context "$CTX" -n "$NS" set image deploy/api \
  api="${REGISTRY}/autohealops/api@sha256:<旧digest>"
kubectl --context "$CTX" -n "$NS" rollout status deploy/api --timeout=300s
```

- [ ] 回滚后 Pod 全部 Ready
- [ ] §4.2 / §4.3 重新通过
- [ ] 确认没有因为 `kubectl apply` 旧清单又把副本数/HPA 拉回错误值

### 5.3 迁移回滚边界（默认不 downgrade）

- **默认不做 `alembic downgrade`**：新增列/表通常向后兼容，应用回滚即可。
- 只有同时满足以下条件才考虑 downgrade：
  1. 迁移明确破坏旧代码；
  2. 迁移后**没有**新版本写入（否则会丢数据）；
  3. 已有可恢复备份；
  4. 变更单明确批准。
- 回填类/不可逆迁移（如数据搬家）：**只回滚应用，保留数据**。
- 数据已经写坏：不要 downgrade，直接走 §5.4 从备份恢复。

必须 downgrade 时，用一次性 Job（不要改现有 `k8s/migrate-job.yaml`）：

```bash
cp k8s/migrate-job.yaml /tmp/api-migrate-down.yaml
# 手工改：metadata.name=api-migrate-down
#         command=["alembic","downgrade","-1"]
kubectl --context "$CTX" -n "$NS" delete job api-migrate-down --ignore-not-found
kubectl --context "$CTX" -n "$NS" apply -f /tmp/api-migrate-down.yaml
kubectl --context "$CTX" -n "$NS" wait --for=condition=complete job/api-migrate-down --timeout=900s
kubectl --context "$CTX" -n "$NS" logs job/api-migrate-down
rm -f /tmp/api-migrate-down.yaml
```

- [ ] downgrade 前已确认无新版本写入
- [ ] downgrade 后立即用旧版本应用验证读写

### 5.4 数据恢复（顺序不能乱）

1. **停写入**（保留入口可返回维护页；api/executor 停）
   ```bash
   kubectl --context "$CTX" -n "$NS" scale deploy/api --replicas=0
   kubectl --context "$CTX" -n "$NS" scale deploy/hub --replicas=0
   kubectl --context "$CTX" -n "$NS" scale deploy/executor --replicas=0
   kubectl --context "$CTX" -n "$NS" scale deploy/executor-logs --replicas=0
   ```
2. **恢复 ENCRYPTION_KEY**（必须先于数据恢复；否则 kubeconfig 密文解不开）
3. **恢复 MySQL**
   ```bash
   gunzip -c /secure/backup/autohealops-<TS>.sql.gz \
     | mysql -h<MYSQL_HOST> -P3306 -u<MYSQL_USER> -p autohealops
   ```
4. **按需恢复 Agent CA**
   ```bash
   tar -xzf /secure/backup/agent-ca/agent-ca-<TS>.tgz -C <仓库根>/data
   # 保持目录名 agent-ca
   ```
5. **按顺序拉起**
   ```bash
   kubectl --context "$CTX" -n "$NS" scale deploy/hub --replicas=1
   kubectl --context "$CTX" -n "$NS" scale deploy/api --replicas=1
   kubectl --context "$CTX" -n "$NS" scale deploy/executor --replicas=1
   kubectl --context "$CTX" -n "$NS" scale deploy/executor-logs --replicas=1
   kubectl --context "$CTX" -n "$NS" scale deploy/ai --replicas=2
   kubectl --context "$CTX" -n "$NS" scale deploy/console --replicas=2
   ```
6. **核对审计链**
   ```bash
   curl -fsS -X POST "${BASE}/api/v1/audit/verify-chain" \
     -H "Authorization: Bearer <admin-token>"
   ```

- [ ] 恢复后数据行数与备份前抽样一致
- [ ] Agent 重新上线（证书未失效）
- [ ] 审计链校验通过
- [ ] §4.2 / §4.3 重新通过

### 5.5 回滚后必须记录

- 回滚原因、触发指标、开始/结束时间
- 回滚到的 revision / digest
- 是否执行了 downgrade、是否恢复数据、丢失窗口
- 后续修复项与再发布计划

---

## 6. 附录

### 6.1 常见失败

| 现象 | 优先排查 | 处理 |
|---|---|---|
| `ImagePullBackOff` | 镜像 tag 是否存在、仓库凭据 `imagePullSecrets` | 修正 tag / 补 secret；不要在生产节点手工 `docker pull` 掩盖问题 |
| api `CrashLoopBackOff` | `kubectl logs`；`ENCRYPTION_KEY` 长度、`ENVIRONMENT=production` 弱密钥校验、DB/Redis 可达性 | 修 Secret/网络后重启；参考 `RUNBOOK-STARTUP-FAILURE.md` |
| `api-migrate` Failed | `kubectl describe job`、Pod 日志、MySQL `processlist` | 先解决 DDL 锁/连接问题；delete job 后重跑；不要跳过迁移 |
| PVC `Pending` | StorageClass、PV 容量、accessModes | 补 PV/换 StorageClass；agent-ca 必须 RWO 且可持久化 |
| agent 报证书 SAN 不匹配 | `AGENT_GATEWAY_PUBLIC_ADDR` 是否改过 | 改对地址后**重启 api** 触发重签 |
| edge 502 | api 是否 Ready、Service endpoints、`API_SERVER_URL` | 先修 api；确认 edge 路由清单与 api 一致 |
| 告警重复/风暴 | executor 副本数、是否有重复 watcher | executor 必须 1 副本；检查是否多实例连同一集群 |
| HPA 把 api 拉到 2 | `api-hpa.minReplicas` | 改 1 并 apply；确认没有旧 HPA 残留 |
| 节点维护 Pod 无法驱逐 | `api-pdb.minAvailable` ≥ 副本数 | 把 minAvailable 调到小于副本数 |

### 6.2 preflight 速查

```bash
# 看将要执行的命令，不访问集群
./scripts/preflight_prod.sh --context "$CTX" --dry-run

# 真实只读检查
./scripts/preflight_prod.sh --context "$CTX"

# 生产 context 需显式确认
./scripts/preflight_prod.sh --context "$CTX" --allow-production
```

退出码：`0` 无阻断；`1` 有阻断；`2` 参数错误。

### 6.3 变更记录模板

```
变更单：
执行人 / 复核人：
窗口：
Git commit：
镜像 digest：api= / executor= / ai= / console= / edge=
DB 备份：路径 / sha256 / 行数抽样
Agent CA 备份：路径
api 副本策略：1（本次固定）/ 2（仅后续单独评审）
preflight：通过 __ 警告 __ 阻断 0
部署开始 / 结束：
冒烟结果：登录 __ 仪表盘 __ 告警列表 __ agent 在线 __ 诊断 __
观察期结论：继续 / 回滚
遗留问题：
```
