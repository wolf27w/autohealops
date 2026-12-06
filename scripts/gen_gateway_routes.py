#!/usr/bin/env python3
"""生成 gateway 静态路由清单（A1-1）。

用法：
    api/.venv/bin/python scripts/gen_gateway_routes.py [输出路径]

默认输出 `edge/routes.json`。构建流程：先生成 → 再 go build / docker build，
网关启动时读取静态清单（GATEWAY_ROUTES_FILE），strict 模式缺失即拒绝启动。
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API_DIR = os.path.join(ROOT, "api")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "edge", "routes.json")

os.chdir(API_DIR)
sys.path.insert(0, API_DIR)

from app.main import app  # noqa: E402


def collect() -> list[dict]:
    table: dict[str, set[str]] = {}
    for route in app.routes:
        path = getattr(route, "path", "") or ""
        if not (path.startswith("/api/") or path.startswith("/mcp")):
            continue
        methods = getattr(route, "methods", None)
        if methods is None:
            methods = ["GET"] if route.__class__.__name__ == "APIWebSocketRoute" else []
        for method in methods:
            method = method.upper()
            if method in ("HEAD", "OPTIONS"):
                continue
            table.setdefault(path, set()).add(method)
    return [
        {"path": path, "methods": sorted(table[path])}
        for path in sorted(table)
    ]


def main() -> None:
    routes = collect()
    if not routes:
        raise SystemExit("未收集到任何路由，拒绝生成空清单")
    payload = {"version": 1, "routes": routes}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")
    print(f"✅ 已生成 {OUT}（{len(routes)} 条路由）")


if __name__ == "__main__":
    main()
