# AutoHealOps 统一入口网关（Go）
# 只用标准库：HTTP/WebSocket 反向代理 + JWT 校验 + 限流 + agent TCP 四层透传
FROM golang:1.22-alpine AS builder

WORKDIR /build
COPY go.mod ./
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /gateway .

FROM alpine:latest
RUN apk add --no-cache ca-certificates
COPY --from=builder /gateway /gateway
# A1：静态路由清单（由 scripts/gen_gateway_routes.py 生成）
COPY routes.json /etc/autohealops/routes.json

EXPOSE 8000 9095

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/__gateway_health >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/gateway"]
