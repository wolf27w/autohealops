# AutoHealOps 服务命名规范（Client / Agent / Executor 分离）

> 目的：解决当前命名混用——`gateway` 同时接客户端和 Agent、`agent-tunnel` 实际是 Agent 连接枢纽、`k8s-executor` 里同时有 executor 和 agent、AI Agent 与部署 Agent 都叫 Agent。
> 原则：**一个词只表示一个东西**；客户端面与 Agent 面分开命名、分端口、分证书、分鉴权。
>
> **实施状态（2026-12-04）**：docker-compose 与 k8s 已切换新名（edge/api/ai/hub/executor/executor-logs/console），旧名保留 Service/网络 alias；本地目录已改为 `edge/ api/ ai/ executor/ console/`，Go module path 改为 `autohealops/edge`、`github.com/autohealops/executor`；Hub 服务端文件已改为 `hub.py / hub_main.py / hub_service.py`（proto 文件 `hub_internal.proto`，包名保留 `agent_gateway_internal` 以兼容滚动升级）；被管 Agent 入口改为 `executor/cmd/agent`，构建物料移到 `agent/`；测试环境 Deployment / 容器 / Service / 镜像已统一为 `autohealops-agent` / `autohealops-agent:0.2.21`（TLS/DB Secret 与 ServiceAccount 暂复用旧名）。

---

## 1. 三个“Agent”必须先区分

| 叫法 | 实际是什么 | 建议术语 |
|---|---|---|
| 部署在被管集群/主机里的 agent | 出站连平台、执行运行时操作 | **autohealops-agent** |
| AI 诊断里的 App/DB/Host/Log/Code/Security Agent | 平台内部的诊断专家 | **Specialist**（诊断专家） |
| `agent-tunnel` 服务 | Agent 连接枢纽（mTLS、CA、会话） | **Hub**（Agent Hub） |

> 以后文档/代码里：
> - “Agent”只指部署在客户环境的那个二进制；
> - AI 诊断的 Agent 一律叫 “Specialist”；
> - 连接枢纽叫 “Hub”。

---

## 2. 目标命名

### 2.1 客户端面（Client Plane）

| 现名 | 目标名 | 职责 | 对外 |
|---|---|---|---|
| `frontend` | **`console`** | 用户 Web 控制台（浏览器） | 否，经 edge |
| `gateway`（HTTP 部分） | **`edge`** | 客户端 HTTP/WS 统一入口（JWT、限流、安全头） | 是（443/8000） |
| `api-server` | **`api`**（或 `control-api`） | 控制面 API | 否 |
| （可选）无 | **`cli`** | 命令行客户端 | 是（走 edge） |

**Client = console + cli + 第三方 API 调用方**，统一走 `edge`，用 JWT。

### 2.2 Agent 面（Agent Plane）

| 现名 | 目标名 | 职责 | 对外 |
|---|---|---|---|
| `agent-tunnel` | **`hub`**（`agent-hub`） | Agent 连接枢纽：mTLS、CA、会话、心跳 | 是（9095，mTLS） |
| `executor/cmd/agent` | **`autohealops-agent`**（源码目录 `executor/cmd/agent`，构建物料 `agent/`） | 部署在被管环境的 Agent；`--runtime k8s/docker/swarm/host` | 出站到 hub |
| `gateway`（TCP 9095 部分） | 由 **`hub`** 直接暴露，或 `edge` 只做 L4 转发 | Agent 入口 | 是（9095） |

**Agent = 部署组件**，主动出站连 `hub`，用 Agent Token + mTLS；它不是“客户端”。

### 2.3 执行面（Execution Plane）

| 现名 | 目标名 | 职责 | 对外 |
|---|---|---|---|
| `k8s-executor` | **`executor`** | 服务端执行器（K8s API 操作/命令） | 否（gRPC 9090） |
| `k8s-executor-logs` | **`executor-logs`** | 实时日志流执行器 | 否（HTTP 9099） |

> `executor` 是平台侧组件，不部署到客户环境；不要和 `agent` 混。

### 2.4 AI 面（AI Plane）

| 现名 | 目标名 | 职责 | 对外 |
|---|---|---|---|
| `ai-service` | **`ai`**（`ai-engine`） | AI 推理/诊断引擎 | 否 |
| App Agent / DB Agent / … | **`specialist`** | 诊断专家（App/DB/Host/Log/Code/Security） | 否 |

> Specialist 是 `ai` 内部的角色，不是部署组件，也不是“Agent”。

---

## 3. 边界：客户端 vs Agent

| 维度 | Client（console/cli） | Agent（agent） |
|---|---|---|
| 入口 | `edge` 443/8000 | `hub` 9095 |
| 认证 | JWT（用户） | Agent Token + mTLS（证书） |
| 方向 | 用户 → edge → api | Agent 主动出站 → hub |
| 证书 | 公网/内网 TLS | 平台自建 CA 签发客户端证书 |
| 限流 | 登录 5r/s、API 30r/s | 连接数/心跳/消息速率 |
| 指标前缀 | `client_*` | `agent_*` |
| 升级 | 平台发布 | Agent 版本上报/灰度升级 |
| 故障影响 | 用户无法操作 | 被管环境失联，平台其余功能不受影响 |

**硬规则**：
- 不允许 Client 和 Agent 共用同一个 Service/端口/证书。
- 不允许 `edge` 承载 Agent gRPC 业务逻辑；最多做 L4 透传。
- `hub` 不暴露用户 API；`edge` 不暴露 Agent 内部 RPC。

### 3.1 协议边界（重要）

| 链路 | 协议 | 说明 |
|---|---|---|
| console/cli → edge | HTTPS（HTTP/1.1）+ WebSocket | 用户/API 客户端，JWT |
| edge → api | HTTP（容器内） | REST，`/api/v1/**`、`/mcp` |
| edge → console 静态资源 | HTTP（容器内） | 反向代理 |
| agent → hub | gRPC（HTTP/2）over TLS/TCP，mTLS | Agent 主动出站，长连接/双向流 |
| edge → hub（可选） | TCP L4 透传 | 仅当 edge 兼任 Agent 入口；推荐去掉 |
| api → executor | gRPC（HTTP/2）over TCP | 内部，带 `x-internal-token` |
| api → ai | HTTP（容器内） | 内部 REST |

**结论**：
- `edge` 与平台（api/console）之间是 **HTTP**，不是必须 TCP。
- 只有 **Agent → hub** 这段是 **TCP 透传**；应用层仍是 gRPC/HTTP2，不是自定义裸 TCP 协议。
- 推荐目标：`edge` 只做客户端 HTTP；`hub` 直接暴露 9095（TCP/mTLS），`edge` 不再代理 Agent 流量。

**为什么 Agent 段不用 HTTP 反向代理**：
1. mTLS 客户端证书要端到端，edge 终止 TLS 会破坏 Agent 身份校验；
2. gRPC 长连接/双向流，HTTP 反向代理需 gRPC-aware 配置；
3. L4 透传最简单，且与客户端面解耦。

> 理论上可用 nginx `grpc_pass`/Envoy 做 gRPC-aware 代理，但不是当前设计，也没必要。

### 3.2 端口与防火墙口径

| 端口 | 用途 | 安全组/防火墙协议 | 应用层 |
|---|---|---|---|
| 443 / 8000 | console / cli / API 客户端 → edge | **TCP** | HTTPS/HTTP1.1 + WebSocket |
| 9095 | Agent → hub | **TCP** | gRPC（HTTP/2）over TLS/mTLS |
| 9090 | api → executor | 不对外 | gRPC（HTTP/2） |
| 9099 | api → executor-logs | 不对外 | HTTP |
| 8080 / 9000 | api / ai 内部 | 不对外 | HTTP |

**结论**：
- Agent 只需连 **TCP 9095**；安全组填 **TCP**，不要填 HTTP/HTTPS。
- 9095 的应用层是 **gRPC（HTTP/2）**，不是 HTTP/1.1；用 HTTP(S) 负载均衡会终止 TLS、丢失 mTLS 客户端证书。
- 用户/console 连 **443/8000**；不要连 9095。
- 9095 只对 Agent 网段开放，不要对公网全开。
- 用 LB 时选 **TCP（L4）或 TLS passthrough**，不要选 HTTP(S) L7。
- TLS 服务端证书 SAN 必须包含 `hub` 域名（Agent 校验用）。

---

## 4. 部署命名约定

### 镜像
- `autohealops/console`
- `autohealops/edge`
- `autohealops/api`
- `autohealops/ai`
- `autohealops/executor`
- `autohealops/executor-logs`
- `autohealops/hub`
- `autohealops/agent`

### K8s Workload
- `console`、`edge`、`api`、`ai`、`executor`、`executor-logs`、`hub`
- Agent 部署在被管集群：**Deployment / 容器 / Service 统一叫 `autohealops-agent`**（按 runtime 选择 K8s/Docker/Swarm/Host）

### DNS（示例）
- `console.example.com` → edge（用户）
- `api.example.com` → edge（API 客户端）
- `hub.example.com:9095` → hub（Agent，mTLS）

### 环境变量
- 新配置统一 `AUTOHEALOPS_*` 前缀。
- 旧变量保留兼容别名，不一次性改。

### 指标/日志
- `client_*` / `agent_*` / `executor_*` / `ai_*` 前缀。
- 日志字段 `plane=client|agent|execution|ai`。

---

## 5. 迁移计划（不做大爆炸）

### 阶段 0：定口径（现在）
- 本文作为命名基线。
- 新文档/新代码用新术语；旧文档逐步替换。
- 不改任何部署。

### 阶段 1：文档/别名（Phase 1）
- `docs/` 统一用 `console/edge/api/ai/executor/hub/agent/specialist`。
- 代码里新增 `hub` 概念时，保留 `agent-tunnel` 作为兼容名。

### 阶段 2：部署改名（Phase 2，B1/B2）
- Compose/K8s 新增 `hub` Service；`agent-tunnel` 作为 alias/旧名保留一个版本。
- `edge` 与 `hub` 分端口：8000/443（client）、9095（agent）。
- `hub` 复用 `autohealops/api-server` 镜像（不同 command），暂不单独出镜像。
- 验证 Agent 连接、客户端登录、监控。

### 5.1 本次切换步骤（2026-12-04，已执行配置改动）

**Docker Compose**
```bash
docker compose down --remove-orphans      # 先清旧容器，避免 8000/9095 被占
docker compose up -d --build
```

**K8s（新老并存 → 删旧）**
```bash
# 1) 先应用新配置（旧 Deployment 还在跑，先不要删）
kubectl apply -f k8s/generated/configmap.yaml
kubectl apply -f k8s/generated/secret.yaml
kubectl apply -f k8s/deployments.yaml
kubectl apply -f k8s/edge.yaml
kubectl apply -f k8s/services.yaml
kubectl apply -f k8s/hpa.yaml -f k8s/pdb.yaml -f k8s/networkpolicy.yaml -f k8s/ingress.yaml

# 2) 等新 Deployment 就绪
kubectl -n autohealops rollout status deploy/api
kubectl -n autohealops rollout status deploy/ai
kubectl -n autohealops rollout status deploy/executor
kubectl -n autohealops rollout status deploy/executor-logs
kubectl -n autohealops rollout status deploy/hub
kubectl -n autohealops rollout status deploy/edge
kubectl -n autohealops rollout status deploy/console

# 3) 删除旧 Deployment（否则 executor 双 watcher 会重复告警）
kubectl -n autohealops delete deploy api-server agent-tunnel k8s-executor k8s-executor-logs ai-service frontend gateway --ignore-not-found
```

> 旧名 Service（edge/api/...）仍在 `services.yaml` 中作为 alias，指向新 Pod；确认无调用方后再删。
> 重点：**必须删旧 `k8s-executor` Deployment**，否则新旧两个 watcher 同时 watch 同一集群，告警会重复。

### 阶段 3：代码/仓库改名（Phase 2/3）
- Go module/repo `k8s-executor` → `runtime`（可选，成本高；先保持，只改二进制名）。
- 构建两个二进制：`autohealops-executor`、`autohealops-agent`。
- 旧镜像 tag 保留。

### 阶段 4：清理
- 删除旧 Service/镜像别名；更新 Runbook。
- 确认无调用方后再删。

**原则**：先加新名 + 兼容，再切流量，最后删旧名；禁止一次性全改。

---

## 6. 代码/文档规则

1. 新代码包名/变量名用 `client`、`agent`、`hub`、`executor`、`specialist`，不用含糊的 `gateway`（除非指 edge）。
2. “AI Agent” 在代码里叫 `specialist`，避免和 `agent` 冲突。
3. 端口常量：
   - `EDGE_HTTP=8000/443`
   - `HUB_AGENT=9095`
   - `EXECUTOR_GRPC=9090`
   - `EXECUTOR_LOGSTREAM=9099`
4. 证书：
   - Client TLS：公网/内网证书。
   - Agent mTLS：平台 CA 签发，绑定 `agent_id`。
5. 审计字段 `plane` 区分 client/agent。

---

## 7. 当前服务对照（一页看清）

```
Client Plane        Agent Plane          Execution Plane      AI Plane
console  ──► edge ──► api                executor             ai
              │                           executor-logs        └─ specialists
              └── L4 9095 ──► hub ◄── agent (k8s/docker/swarm/host)
```

---

*命名基线；物理改名按第 5 节分阶段执行。*
