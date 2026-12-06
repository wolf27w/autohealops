#!/usr/bin/env bash
# 统一 CI 校验（A2）：编译/构建检查，失败即退出非 0
# 用法：./scripts/ci_check.sh [--with-frontend-build]
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

echo "== 0/8 proto 单一来源检查（api-server 与 k8s-executor 的 executor.proto 必须一致）=="
diff -q executor/proto/executor.proto api/app/proto/executor.proto >/dev/null   || { echo "FAIL: 两份 executor.proto 不一致（改协议请同步后再重新生成 Go/Python stub）"; exit 1; }
echo "  ✓ proto 一致"

echo "== 1/8 api-server py_compile =="
"$ROOT/api/.venv/bin/python" -m compileall -q api/app api/alembic || { echo "FAIL api-server"; exit 1; }

echo "== 2/8 ai-service py_compile =="
"$ROOT/ai/.venv/bin/python" -m compileall -q ai/app || { echo "FAIL ai-service"; exit 1; }

echo "== 3/8 frontend tsc =="
( cd console && npx tsc -b --noEmit ) || { echo "FAIL frontend tsc"; exit 1; }

echo "== 4/8 k8s-executor go build =="
( cd executor && go build -o /tmp/executor-ci ./cmd/executor ) || { echo "FAIL go build"; exit 1; }

echo "== 5/8 单元测试（api-server / ai-service）=="
( cd api && ./.venv/bin/python -m unittest discover -s tests -p 'test_*.py' ) || { echo "FAIL api-server unit tests"; exit 1; }
( cd ai && ./.venv/bin/python -m unittest discover -s tests -p 'test_*.py' ) || { echo "FAIL ai-service unit tests"; exit 1; }

echo "== 6/8 跨语言加密互测（如存在） =="
if [ -f api/tests/test_crypto.py ]; then
  make crypto-test || { echo "FAIL crypto-test"; exit 1; }
else
  echo "skip (no crypto test)"
fi

echo "== 7/8 OpenAPI 契约漂移检查 =="
"$ROOT/scripts/openapi.sh" --check || { echo "FAIL OpenAPI drift"; exit 1; }

echo "== 7b/8 gateway 静态路由清单一致性（A1）=="
ROUTES_TMP="$(mktemp -t gateway-routes.XXXXXX.json)"
"$ROOT/api/.venv/bin/python" "$ROOT/scripts/gen_gateway_routes.py" "$ROUTES_TMP" >/dev/null || { echo "FAIL 生成 gateway routes"; rm -f "$ROUTES_TMP"; exit 1; }
if ! diff -q "$ROOT/edge/routes.json" "$ROUTES_TMP" >/dev/null 2>&1; then
  echo "FAIL: edge/routes.json 与 api 路由不一致（运行 make routes）" >&2
  rm -f "$ROUTES_TMP"; exit 1
fi
rm -f "$ROUTES_TMP"
echo "  ✓ 静态路由清单一致"

echo "== 8/8 K8s 配置覆盖度检查（代码里的配置项必须在 ConfigMap/Secret 里有归属）=="
"$ROOT/scripts/gen-k8s-config.sh" --print >/dev/null || { echo "FAIL k8s config coverage"; exit 1; }
echo "  ✓ 配置覆盖度通过"

if [ "${1:-}" = "--with-frontend-build" ]; then
  echo "== extra: frontend production build =="
  ( cd console && npm run build ) || { echo "FAIL frontend build"; exit 1; }
fi

echo "✅ CI check passed"
