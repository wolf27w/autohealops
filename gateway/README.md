# Gateway（统一入口网关）

平台唯一对外入口：HTTP（**8000**）给用户/API，TCP（9095）给被管集群 agent。后端服务不再直接暴露。

> 容器内 nginx 仍监听 80；宿主机/Service 对外端口是 **8000**（避免与 frontend 的 80 混淆）。

## 路由表

| 路径 | 上游 | 说明 |
| --- | --- | --- |
| `/health`、`/ready` | `api-server:8080` | 探针，关闭访问日志 |
| `/api/v1/**` | `api-server:8080` | 全部业务路由；含 `/api/v1/ws/**` WebSocket（终端/日志/状态） |
| `/mcp` | `api-server:8080` | MCP Streamable HTTP |
| `/` | `frontend:80` | SPA 静态资源 |
| `/docs`、`/redoc`、`/openapi.json`、`/metrics` | — | 直接 404，不对外 |
| 其它 `/api/**` | — | 404（白名单外一律拒绝） |
| **TCP 9095** | `agent-tunnel:9095` | 被管集群 agent 反向隧道（nginx `stream` 四层透传，mTLS 端到端） |

## 安全策略

- `server_tokens off`：不回显 nginx 版本。
- 安全响应头：`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`、`CSP frame-ancestors`。
- 登录限流：`/api/v1/auth/login` 每 IP 5 r/s（burst 10），防爆破。
- 普通 API 限流：每 IP 30 r/s（burst 100），并发连接每 IP 100。
- 请求体上限 50MB；API/WS 超时 300s，不缓冲（日志/终端实时）。
- **agent 隧道**：只有 gateway 的 9095 对外；`agent-tunnel` 本身是 ClusterIP，不再直接暴露。
- 后端 `ai-service`、`k8s-executor`、`agent-tunnel` 均为 ClusterIP，不经网关暴露（agent-tunnel 仅接受 gateway 的 9095 转发）。

## 部署

- Docker Compose：`docker compose up -d gateway`，对外映射 `8000`（HTTP，容器内 80）和 `9095`（agent TCP）。
- Kubernetes：`k8s/gateway.yaml`（Deployment + Service），Ingress 指向 `gateway:8000`；
  agent 9095 通过 gateway Service 的 `agent-tunnel` 端口经 NodePort/LB/SamWaf 四层转发暴露。

## 本地调试

网关是 Docker/K8s 组件；本地 `./install.sh` 直连 vite(5173)/api-server(8080)，不经过网关。需要验证网关时用：

```bash
docker compose up -d --build gateway
curl -I http://localhost/
```
