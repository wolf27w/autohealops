# Phase 2 实现级规格（A1 / B1–B3 / E1–E2 / C2–C3）

> 依据：`docs/DEVELOPMENT-REQUIREMENTS.md` 的 Phase 2。
> 现有代码基线：gateway 已有 `/internal/routes` 拉取 + 前缀回退；cluster 已有 agent 字段；host 已有 SSH/指标/JVM；trace 已有 Agent 轨迹。
> 本文只做实现级规格，不含代码。

---

## 0. Phase 2 范围

| 需求 | 内容 |
|---|---|
| A1 | 网关路由清单去环（静态 manifest + strict） |
| B1 | AgentEndpoint 统一模型 |
| B2 | 接入向导（K8s/Docker/Swarm/Host） |
| B3 | Agent runtime 抽象 |
| E1 | Docker 单机 adapter |
| E2 | Host/JAR adapter |
| C2 | 资源中心 / 应用中心 |
| C3 | 跨域时间线（泛化） |

**前置**：Phase 1（A2/A3/A4/C1）完成。

---

## 1. A1 网关路由清单去环

### 1.1 现状
- `edge/routes.go`：从 `GATEWAY_MANIFEST_URL` 拉取；失败重试 30 次；未加载时 `allowed()` 返回 true（前缀放行）。
- `edge/main.go`：`ManifestEnabled` 控制；每 60s 刷新。

### 1.2 变更

**新增配置**
- `GATEWAY_ROUTES_FILE`：静态 manifest 路径，默认 `/etc/autohealops/routes.json`。
- `GATEWAY_ROUTE_STRICT`：默认 `true`（生产）；`false` 仅开发。

**启动顺序**
1. 读静态文件；成功 → `routes.set()`。
2. 失败：
   - strict=true → 记录 fatal，进程退出。
   - strict=false → WARN，进入拉取重试。
3. 静态成功后再启动 60s 热更新；热更新失败保留上一版。

**匹配语义**
- 未加载：strict=true → 拒绝（404）；strict=false → 放行（兼容开发）。
- `OPTIONS` 放行；`HEAD` 按 GET。
- path 参数、catch-all、末尾斜杠、URL 编码斜杠按现有 `routeMatch`。
- 重复 path 合并 methods。

**生成脚本**
- `scripts/gen_gateway_routes.py`：
  - 导入 `app.main:app`；
  - 遍历 `app.routes`；
  - 过滤 `/api/`、`/mcp`；
  - 输出 `{"version":1,"routes":[{"path":"/api/v1/...","methods":["GET","POST"]}]}`；
  - 排序稳定，便于 diff。
- 构建流程：生成 → `go build`；Dockerfile COPY 到 `/etc/autohealops/routes.json`。

### 1.3 测试

| ID | Given | When | Then |
|---|---|---|---|
| T-A1-1 | 无 api-server | gateway 启动（strict） | 读取静态文件，未知路由 404 |
| T-A1-2 | 静态文件缺失 | strict=true | 启动失败，日志明确 |
| T-A1-3 | 静态文件缺失 | strict=false | 启动成功，WARN |
| T-A1-4 | 新路由 | api-server 热更新 | 60s 内放行 |
| T-A1-5 | 只允许 POST 的路径 | GET | 404 |
| T-A1-6 | catch-all `/mcp/{path:path}` | 子路径 | 匹配 |
| T-A1-7 | 末尾斜杠 | 请求 | 与无斜杠一致 |

### 1.4 验收
- AC-A1-1：api-server 未启动仍按静态清单 404。
- AC-A1-2：生产 strict 缺失即失败。
- AC-A1-3：热更新生效。
- AC-A1-4：method 不匹配 404。

### 1.5 影响文件
`edge/routes.go`、`edge/main.go`、`scripts/gen_gateway_routes.py`（新增）、`edge/Dockerfile`、`docker-compose.yml`、`k8s/edge.yaml`。

---

## 2. B1 AgentEndpoint 统一模型

### 2.1 设计
- K8s 继续用 `clusters`（已有 agent_token_hash/status/version 等）。
- 新增 `agent_endpoints` 作为**统一注册表**：
  - K8s：`cluster_id` 关联，状态与 `clusters.agent_*` 单向同步（clusters → endpoints）。
  - Docker/Swarm/Host：endpoint 是唯一记录。
- 不在 Phase 2 删除 `clusters.agent_*`，避免回归。

### 2.2 迁移

**建议 revision**：`p2_b1_agent_endpoints`

> **实际落地（2026-12-06）**：revision `p2b1c2d3e4f5`，down_revision `p1a4c3d4e5f6`；
> 迁移回填 + `sync_from_clusters` 后台每 30s 同步（clusters → endpoints）。

```sql
CREATE TABLE agent_endpoints (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  runtime_type VARCHAR(16) NOT NULL,
  project_id INT NULL,
  environment VARCHAR(32) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  token_hash VARCHAR(128) NOT NULL DEFAULT '',
  token_expires_at DATETIME NULL,
  version VARCHAR(50) NOT NULL DEFAULT '',
  last_seen_at DATETIME NULL,
  target_json TEXT NULL,
  labels_json TEXT NULL,
  cluster_id INT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_agent_endpoint_name (name),
  KEY ix_agent_endpoint_project (project_id),
  KEY ix_agent_endpoint_runtime (runtime_type),
  KEY ix_agent_endpoint_status (status),
  KEY ix_agent_endpoint_cluster (cluster_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

**回填**：为每个 `clusters.source='agent'` 的集群创建 endpoint：
- `name=CONCAT('k8s-', cluster.name)`（冲突加 id）
- `runtime_type='k8s'`
- `status=clusters.agent_status`（空→pending）
- `token_hash=clusters.agent_token_hash`
- `version=clusters.agent_version`
- `last_seen_at=clusters.agent_last_seen_at`
- `cluster_id=clusters.id`

### 2.3 状态机

| 当前 | 事件 | 下一状态 |
|---|---|---|
| pending | agent 首次连接 | connected |
| connected | 心跳超时 | disconnected |
| disconnected | 重连 | connected |
| pending/connected/disconnected | 吊销 | revoked |
| pending/connected | token 过期 | expired |
| revoked/expired | 重新生成 token | pending |

### 2.4 API

- `GET /api/v1/agent-endpoints?runtime_type=&status=&project_id=&page=&page_size=`
- `POST /api/v1/agent-endpoints` `{name, runtime_type, project_id, environment, target}`
- `GET /api/v1/agent-endpoints/{id}`
- `DELETE /api/v1/agent-endpoints/{id}`（revoke）
- `POST /api/v1/agent-endpoints/{id}/rotate-token`
- `GET /api/v1/agent-endpoints/{id}/install`（B2）

请求/响应：
```json
{
  "name": "docker-prod-01",
  "runtime_type": "docker",
  "project_id": 1,
  "environment": "prod",
  "target": {"address": "10.0.0.12", "docker_host": "tcp://10.0.0.12:2375"}
}
```
响应含 `id/status/token_once`（仅创建/轮换时返回一次）。

### 2.5 权限/审计
- 创建/吊销：admin 或 project manager。
- 查看：项目成员。
- 审计：`agent_endpoint.create/revoke/rotate`。

### 2.6 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-B1-1 | 4 种 runtime | 创建 | 成功，pending |
| T-B1-2 | token 创建 | 响应 | 只返回一次 |
| T-B1-3 | 吊销 | agent 重连 | 拒绝 |
| T-B1-4 | K8s 回填 | 查询 | endpoint 与 cluster 对应 |
| T-B1-5 | 跨项目 | 查询 | 不可见 |

### 2.7 验收
- AC-B1-1：4 种 runtime 可登记。
- AC-B1-2：token 一次性、可轮换。
- AC-B1-3：状态/版本/心跳可见。
- AC-B1-4：K8s 现有接入不回归。

---

## 3. B2 接入向导

### 3.1 API

`GET /api/v1/agent-endpoints/{id}/install`

响应：
```json
{
  "runtime_type": "docker",
  "platform": "gateway.example.com:9095",
  "token": "<one-time>",
  "command": "docker run -d ...",
  "notes": ["需要 socket proxy", "开放出站 9095"]
}
```

### 3.2 模板

**K8s**
```
kubectl apply -f https://<platform>/install/agent.yaml?token=<token>&runtime=k8s
```
（复用现有 install.yaml，增加 `AGENT_RUNTIME=k8s`）

**Docker**
```
docker run -d --name autohealops-agent --restart=always \
  -e AGENT_RUNTIME=docker \
  -e AGENT_PLATFORM=<host:9095> \
  -e AGENT_TOKEN=<token> \
  -e AGENT_CA=/etc/autohealops/ca.crt \
  -e DOCKER_HOST=tcp://socket-proxy:2375 \
  -v /etc/autohealops/ca.crt:/etc/autohealops/ca.crt:ro \
  autohealops/agent:<version>
```

**Swarm**
```
docker service create --name autohealops-agent \
  --mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock \
  -e AGENT_RUNTIME=swarm -e AGENT_PLATFORM=... -e AGENT_TOKEN=... \
  autohealops/agent:<version>
```
（注：生产建议 socket proxy；Swarm 场景若必须挂载 socket，需在部署文档标注风险。）

**Host**
```
curl -fsSL https://<platform>/install/agent.sh | sudo bash -s -- \
  --runtime host --platform <host:9095> --token <token>
```
+ systemd unit：
```
[Unit]
Description=AutoHealOps Agent
After=network.target
[Service]
Environment=AGENT_RUNTIME=host
Environment=AGENT_PLATFORM=...
Environment=AGENT_TOKEN=...
ExecStart=/usr/local/bin/autohealops-agent
Restart=always
[Install]
WantedBy=multi-user.target
```

### 3.3 安全
- token 一次性；页面关闭后不可再取。
- 安装命令不包含长期密钥（CA 可公开）。
- 平台地址必须 HTTPS/mTLS；生产禁止明文。
- 向导显示“出站 9095”要求。

### 3.4 UI
- `AgentOnboarding.tsx`：步骤条（选运行时 → 填信息 → 安装 → 等待连接 → 完成）。
- 轮询 `GET /agent-endpoints/{id}` 状态；connected 后跳转资源页。
- 支持“重新生成 token”。

### 3.5 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-B2-1 | 4 种 runtime | 打开向导 | 生成对应命令 |
| T-B2-2 | token 过期 | 安装 | 连接失败 |
| T-B2-3 | agent 启动 | 轮询 | 状态变 connected |
| T-B2-4 | 页面刷新 | 再取 token | 不返回旧 token |

### 3.6 验收
- AC-B2-1：4 种安装方式可执行。
- AC-B2-2：状态实时。
- AC-B2-3：token 安全。

---

## 4. B3 Agent runtime 抽象

### 4.1 现状
`executor/cmd/agent/main.go` 只做 K8s：构建 clientset、agentbridge、watcher、hostagent。

### 4.2 设计

新增 `internal/runtime`：
```go
type Adapter interface {
    Name() string
    Capabilities() []string
    Health(ctx context.Context) error
    Handle(ctx context.Context, method string, payload []byte) ([]byte, error)
    Start(ctx context.Context) error   // watcher/采集等后台任务
    Stop() error
}
```

目录：
- `internal/runtime/k8s`：包装现有 agentbridge/watcher/hostagent。
- `internal/runtime/docker`：Docker API。
- `internal/runtime/host`：systemd/journalctl/JVM。
- `internal/runtime/swarm`：Docker Swarm API（Phase 4）。

`cmd/agent/main.go`：
- `-runtime` / `AGENT_RUNTIME`，默认 `k8s`。
- 根据 runtime 构建 adapter；K8s 才构建 clientset。
- 隧道协议不变：`method + payload`。
- 能力列表：adapter.Capabilities()。

### 4.3 兼容
- 不传 runtime = k8s（现有部署不变）。
- K8s adapter 的 method 列表与现有 `ExecutorService` 一致。
- 非 K8s 只实现已声明能力；平台按能力隐藏功能。

### 4.4 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-B3-1 | 无 runtime | 启动 | K8s 模式，现有功能正常 |
| T-B3-2 | `-runtime docker` | 启动 | 连接平台，能力含 docker |
| T-B3-3 | `-runtime host` | 启动 | 能力含 systemd |
| T-B3-4 | 非法 runtime | 启动 | 失败并提示 |
| T-B3-5 | 平台调用未声明能力 | 请求 | 明确“不支持” |

### 4.5 验收
- AC-B3-1：K8s 无回归。
- AC-B3-2：一个二进制支持 4 种 runtime。
- AC-B3-3：能力协商正确。

---

## 5. E1 Docker 单机 adapter

### 5.1 接入
- 不引入 Docker SDK（环境原则）；用 `net/http` + `unix` socket 或 `tcp://socket-proxy:2375`。
- `DOCKER_HOST` 支持 `unix://` 与 `tcp://`。
- 生产必须 socket proxy，白名单：containers/json, containers/{id}/json, start, stop, restart, logs, stats, exec, images/json。

### 5.2 方法

| method | 说明 | 权限 |
|---|---|---|
| `DockerListContainers` | 列表 | read |
| `DockerInspectContainer` | 详情 | read |
| `DockerStartContainer` | 启动 | operate |
| `DockerStopContainer` | 停止 | operate |
| `DockerRestartContainer` | 重启 | operate |
| `DockerRemoveContainer` | 删除 | 审批 |
| `DockerContainerLogs` | 日志 | read |
| `DockerContainerStats` | stats | read |
| `DockerExec` | exec | 审批/审计 |

### 5.3 API/UI
- `GET /api/v1/docker/endpoints/{id}/containers`
- `POST /api/v1/docker/endpoints/{id}/containers/{name}/start|stop|restart`
- `GET .../logs?tail=200`
- `GET .../stats`
- `POST .../exec`（审批）
- 前端：主机/资源详情 → Docker tab。

### 5.4 安全
- socket 不直接暴露公网。
- 容器名/ID 白名单校验，禁止路径注入。
- exec 命令白名单 + 审批 + 审计。
- 删除/exec 需审批。

### 5.5 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-E1-1 | Docker endpoint | 列表 | 返回容器 |
| T-E1-2 | 容器 | start/stop/restart | 状态变化 |
| T-E1-3 | 容器 | logs/stats | 返回数据 |
| T-E1-4 | 删除 | 无审批 | 拒绝 |
| T-E1-5 | socket 断开 | 操作 | 明确错误 |

### 5.6 验收
- AC-E1-1：容器全生命周期。
- AC-E1-2：日志/stats/exec。
- AC-E1-3：高危操作审批/审计。
- AC-E1-4：无裸 socket。

---

## 6. E2 Host/JAR adapter

### 6.1 现状
- `hosts` 模型、SSH 采集、`host_terminal`、`jvm.py` 已有。
- 缺：systemd 服务管理、JAR 应用生命周期。

### 6.2 Host runtime
- agent 在 host 上运行，用 `os/exec` 调用：
  - `systemctl list-units --type=service --output=json`
  - `systemctl status/start/stop/restart <unit>`
  - `journalctl -u <unit> -n <tail> --no-pager`
  - `ps -eo pid,comm,args`
- 参数白名单，禁止 shell 拼接；unit 名正则 `^[a-zA-Z0-9_.@-]+$`。

### 6.3 JAR 应用
- C1 `applications` + `target_json={host_id, unit_name}` 或 `{host_id, jar_path}`。
- 字段：jar_path、java_opts、work_dir、health_url、log_path、port。
- 启动方式：systemd unit 优先；无 systemd 用 supervisord/agent 托管。
- JVM 指标：`jcmd <pid> VM.native_memory`/JMX；现有 `jvm` 能力复用。

### 6.4 API
- `GET /api/v1/hosts/{id}/services`
- `POST /api/v1/hosts/{id}/services/{unit}/start|stop|restart`
- `GET /api/v1/hosts/{id}/services/{unit}/logs?tail=200`
- `GET /api/v1/hosts/{id}/services/{unit}/jvm`
- 应用生命周期走 C1/E4。

### 6.5 安全
- 仅允许白名单 unit/路径。
- 写操作审计；stop/restart 生产需审批（按风险策略）。
- 禁止任意 shell。

### 6.6 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-E2-1 | host endpoint | 列服务 | 返回 systemd 服务 |
| T-E2-2 | 服务 | start/stop/restart | 状态变化 |
| T-E2-3 | 服务 | logs | 返回 journal |
| T-E2-4 | JAR 应用 | jvm | 返回指标 |
| T-E2-5 | 非法 unit | 操作 | 拒绝 |

### 6.7 验收
- AC-E2-1：systemd 服务可管理。
- AC-E2-2：JAR 日志/JVM 可见。
- AC-E2-3：白名单/审计生效。

---

## 7. C2 资源中心 / 应用中心

### 7.1 API
- `GET /api/v1/resources/summary?project_id=&environment=&runtime_type=&status=&keyword=&page=&page_size=`
  - 返回聚合：clusters、db_connections、hosts、applications、agent_endpoints。
- `GET /api/v1/applications`（C1 已有）加筛选。
- 权限过滤：`visible_*`。

### 7.2 UI
- `ResourceCenter.tsx`：
  - 顶部统计卡（集群/DB/主机/应用/Agent）。
  - tabs 或统一表格；筛选项目/环境/运行时/状态。
  - 行操作：详情/诊断/日志。
- `ApplicationCenter.tsx`：
  - 应用列表；runtime badge；健康状态；操作。
  - 详情抽屉：target、健康、日志、时间线。

### 7.3 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-C2-1 | 多项目/多 runtime | 打开资源中心 | 聚合正确 |
| T-C2-2 | 筛选 | 选择项目/环境 | 结果正确 |
| T-C2-3 | 无权限 | 查看 | 不显示 |
| T-C2-4 | 应用 | 点击诊断 | 跳转正确 |

### 7.4 验收
- AC-C2-1：四类资源统一可见。
- AC-C2-2：筛选/分页/权限正确。
- AC-C2-3：应用中心可操作。

---

## 8. C3 跨域时间线（泛化）

### 8.1 现状
`trace_service` + `/api/v1/agent-traces` 已聚合告警/诊断/计划/执行/审批/工单。

### 8.2 变更
- 新增 `GET /api/v1/timeline?object_type=&object_id=&trace_id=`
  - object_type：alert/ticket/approval/application/host/db/cluster。
- `trace_service` 增加按对象解析：
  - application → 关联 alert/execution/ticket。
  - host → host_audits/host_sessions/alerts。
  - db → db alerts/slow_sql/approvals。
- 事件字段：`ts, type, title, actor, result, link, trace_id`。
- 权限过滤。

### 8.3 UI
- `Timeline.tsx` 组件；详情页嵌入。
- 过滤类型；展开证据；跳转对象。

### 8.4 测试
| ID | Given | When | Then |
|---|---|---|---|
| T-C3-1 | 告警链路 | 查 timeline | 告警→诊断→审批→执行→工单 |
| T-C3-2 | 应用 | 查 timeline | 关联事件 |
| T-C3-3 | 无权限 | 查 | 隐藏/403 |
| T-C3-4 | trace_id | 查 | 聚合正确 |

### 8.5 验收
- AC-C3-1：对象级时间线可用。
- AC-C3-2：审计/权限正确。
- AC-C3-3：现有 agent trace 不回归。

---

## 9. 实施顺序与文件边界

### 9.1 顺序
1. A1（独立，可先做）
2. B1 模型/API
3. B3 runtime 抽象（K8s 不回归）
4. E1 Docker、E2 Host
5. B2 向导（依赖 B1/B3/E1/E2）
6. C2/C3（前端+API）

### 9.2 文件边界

| 需求 | 允许文件 |
|---|---|
| A1 | `edge/routes.go`、`edge/main.go`、`scripts/gen_gateway_routes.py`、部署文件 |
| B1 | `models/agent_endpoint.py`、`api/agent_endpoints.py`、迁移 |
| B2 | `services/agent_onboard_service.py`、`api/agent_endpoints.py`、前端向导 |
| B3 | `executor/cmd/agent/**`、`internal/runtime/**`、Dockerfile |
| E1 | `internal/runtime/docker/**`、`api/docker.py`、前端 |
| E2 | `internal/runtime/host/**`、`api/hosts.py`、`api/applications.py`、前端 |
| C2 | `api/resources.py`、前端 `ResourceCenter.tsx`/`ApplicationCenter.tsx` |
| C3 | `services/trace_service.py`、`api/trace.py`、前端 `Timeline.tsx` |
| 共享 | `models/__init__.py`、`main.py`、`App.tsx`、`MainLayout.tsx`、`services/api.ts`、迁移链 |

### 9.3 不可并行
- `internal/runtime` 公共接口由单一 owner。
- `api/agent_endpoints.py` 由 B1/B2 同一 owner。
- `services/api.ts`/`App.tsx` 单一 owner。

---

## 10. Phase 2 DoD

1. A1/B1–B3/E1–E2/C2–C3 的 FR/AC 通过。
2. K8s 现有接入/功能无回归。
3. 4 种 runtime 至少能接入并上报能力。
4. Docker/Host 最小操作可用，高危走审批/审计。
5. 资源中心/应用中心/时间线可用。
6. 测试覆盖关键链路。
7. 文档/部署/回滚更新。

---

*Phase 2 实现级规格；Phase 3–5 见 `PHASE3-5-IMPLEMENTATION-SPEC.md`。*
