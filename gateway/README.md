# Gateway（统一入口网关，Go 实现）

平台唯一对外入口：**HTTP 8000**（用户/API/前端）+ **TCP 9095**（被管集群 agent 隧道）。
网关是独立服务，负责路由转发、边缘鉴权、限流、安全头、追踪与 agent 四层透传。

## 职责（网关的作用）

| 能力 | 说明 |
| --- | --- |
| 统一入口 | 所有外部流量只进 gateway；后端服务均为 ClusterIP / 容器内网 |
| 路由转发 | `/api/v1/**`、`/mcp` → api-server；`/` → frontend |
| 边缘鉴权 | 校验 JWT 签名/过期（`GATEWAY_AUTH_ENABLED=true`）；HTTP 用 `Authorization: Bearer`，WebSocket 终端/日志兼容 `?token=`；api-server 仍二次校验 |
| 限流 | 登录接口 5 r/s（burst 10）；普通 API 30 r/s（burst 100），按 IP |
| 可观测 | 生成/透传 `X-Trace-Id`，访问日志，`/__gateway_health` |
| 安全 | 安全响应头；`/docs`、`/redoc`、`/openapi.json`、`/metrics` 直接 404；未注册 `/api/**` 404 |
| **路由注册** | 启动时从 api-server `/internal/routes` 拉取全部路由（path+methods），每 60s 刷新；未注册 path/method 直接 404 |
| 协议 | HTTP/WebSocket 反向代理；agent gRPC/mTLS 走 TCP 四层透传（不终止 TLS） |

## 路由表

| 路径/端口 | 上游 | 说明 |
| --- | --- | --- |
| `/health`、`/ready` | `api-server:8080` | 探针 |
| `/api/v1/**` | `api-server:8080` | 全部业务路由；含 `/api/v1/ws/**` WebSocket |
| `/mcp` | `api-server:8080` | MCP Streamable HTTP |
| `/` | `frontend:80` | SPA 静态资源 |
| `/docs`、`/redoc`、`/openapi.json`、`/metrics` | — | 404 |
| 其它 `/api/**` | — | 404 |
| **TCP 9095** | `agent-tunnel:9095` | 被管集群 agent 反向隧道（四层透传，mTLS 端到端） |

## 配置（环境变量）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `GATEWAY_HTTP_ADDR` | `:8000` | HTTP 监听地址 |
| `GATEWAY_AGENT_ADDR` | `:9095` | agent TCP 监听地址；本地置空可关闭 |
| `API_SERVER_URL` | `http://api-server:8080` | 控制面地址 |
| `FRONTEND_URL` | `http://frontend:80` | 前端地址 |
| `AGENT_TUNNEL_ADDR` | `agent-tunnel:9095` | agent 隧道上游 |
| `GATEWAY_AUTH_ENABLED` | `false` | 是否在网关校验 JWT |
| `JWT_SECRET_KEY` | — | 与 api-server 一致的 JWT 密钥 |
| `GATEWAY_MANIFEST_ENABLED` | `true` | 是否启用逐条路由白名单 |
| `GATEWAY_MANIFEST_URL` | `<API_SERVER_URL>/internal/routes` | 路由清单地址 |
| `GATEWAY_RATE_RPS` / `GATEWAY_RATE_BURST` | 30 / 100 | 普通 API 限流 |
| `GATEWAY_LOGIN_RPS` / `GATEWAY_LOGIN_BURST` | 5 / 10 | 登录限流 |

## 部署

### 路由注册（逐条白名单）

- 网关启动后从 api-server `GET /internal/routes` 拉取全部对外路由（当前 503 条，path + methods），之后每 60s 刷新。
- `/api/v1/**`、`/mcp` 进入代理前先匹配清单：**未注册的 path 或 method 直接 404**。
- `/internal/**` 不对外（网关直接 404）；清单拉取失败时回退“前缀放行”并打日志警告。
- 新增后端路由后无需改网关代码，等下一次刷新（或重启网关）即可生效。

- Docker Compose：`docker compose up -d gateway`，对外映射 `8000:8000`、`9095:9095`。
- Kubernetes：`k8s/gateway.yaml`（Deployment + Service，8000/9095），Ingress 指向 `gateway:8000`。
- 本地：`./autohealops start` 会起 `gateway/bin/gateway`（8000；本地关闭 agent TCP，避免与 agent-tunnel 抢 9095）。

## 本地调试

```bash
./autohealops logs gateway
curl -i http://localhost:8000/health
```
