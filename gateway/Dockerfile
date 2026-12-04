# AutoHealOps 统一 API 网关（nginx）
# 说明：只做反向代理 + 安全策略，不含业务代码；无新依赖，复用 nginx:alpine。
FROM nginx:alpine

# 用自定义全量配置覆盖默认配置（确保 http{} 里的限流/upstream 生效）
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/nginx.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1/__gateway_health >/dev/null 2>&1 || exit 1

EXPOSE 80 9095

CMD ["nginx", "-g", "daemon off;"]
