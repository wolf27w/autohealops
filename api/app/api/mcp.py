# -*- coding: utf-8 -*-
"""MCP 标准接口（P2-R9）：把平台诊断能力以 Model Context Protocol 暴露给外部 AI 客户端（Cursor/Claude Code 等）。

- 传输：Streamable HTTP（POST /mcp），JSON-RPC 2.0。
- 鉴权：复用平台 JWT（Authorization: Bearer <token>，require_any_user）。
- 工具：来自统一工具注册表 TOOL_REGISTRY（exec_in_pod/describe_pod/search_logs/get_pod_metrics/
        query_db_health/rag_search/get_hpa/get_deployment）。
- 安全策略：只读工具（permission=readonly）经 Action Gateway 校验后直接执行；
        写/变更类工具（permission!=readonly）严禁绕过审批直接执行，统一经
        approval_engine_service.create_generic 创建 pending 审批单，审批通过后再执行。
"""
import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.middleware.permission import require_any_user
from app.services import action_gateway, approval_engine_service
from app.services.tool_registry import TOOL_REGISTRY, coerce_args, validate_args

router = APIRouter(prefix="/mcp")

_PROTOCOL_VERSION = "2024-11-05"
_SERVER_INFO = {"name": "autohealops", "version": "1.0.0"}

# 上下文参数：注入到每个工具的 inputSchema，调用时从 arguments 提取到 context
_CONTEXT_PARAMS = {
    "cluster_id": {"type": "integer", "description": "集群 ID（操作目标集群）"},
    "namespace": {"type": "string", "description": "命名空间"},
    "pod_name": {"type": "string", "description": "Pod 名"},
    "project_id": {"type": "integer", "description": "项目 ID（写类工具发起审批时可选传入）"},
}


def _tool_schema(td: dict) -> dict:
    props: dict = {}
    required: list = []
    for k, spec in (td.get("args_schema") or {}).items():
        props[k] = {"type": spec.get("type", "string"), "description": spec.get("description", "")}
        if spec.get("required"):
            required.append(k)
    for k, spec in _CONTEXT_PARAMS.items():
        if k not in props:
            props[k] = {"type": spec["type"], "description": spec["description"]}
    return {"type": "object", "properties": props, "required": required}


def _resp(req_id, result=None, error=None):
    body = {"jsonrpc": "2.0", "id": req_id}
    if error is not None:
        body["error"] = error
    else:
        body["result"] = result
    return JSONResponse(body)


@router.post("")
async def mcp_endpoint(request: Request, user=Depends(require_any_user)):
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"jsonrpc": "2.0", "id": None,
                             "error": {"code": -32700, "message": "invalid JSON"}}, status_code=400)

    method = body.get("method")
    req_id = body.get("id")
    params = body.get("params") or {}

    # 通知类（无 id）：返回 202，不带 body
    if method in ("notifications/initialized", "notifications/cancelled") or req_id is None:
        return JSONResponse(None, status_code=202)

    if method == "initialize":
        return _resp(req_id, result={
            "protocolVersion": _PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": _SERVER_INFO,
        })

    if method == "ping":
        return _resp(req_id, result={})

    if method == "tools/list":
        tools = [{
            "name": name,
            "description": td.get("description", ""),
            "inputSchema": _tool_schema(td),
        } for name, td in TOOL_REGISTRY.items()]
        return _resp(req_id, result={"tools": tools})

    if method == "tools/call":
        name = params.get("name", "")
        arguments = dict(params.get("arguments") or {})
        td = TOOL_REGISTRY.get(name)
        if not td:
            return _resp(req_id, error={"code": -32602, "message": f"未知工具：{name}"})

        context = {
            "cluster_id": arguments.get("cluster_id"),
            "namespace": arguments.get("namespace", ""),
            "pod_name": arguments.get("pod_name", ""),
            "user_id": getattr(user, "id", None),
            "session_id": None,
            "db_conn_id": arguments.get("conn_id"),
        }
        args = coerce_args(td, arguments)
        ok, msg = validate_args(td, args)
        if not ok:
            return _resp(req_id, error={"code": -32602, "message": msg})

        # ---- 统一动作网关（Action Gateway）：角色 + 资源级权限 + 审计 ----
        permission = td.get("permission", "readonly")
        is_write_tool = permission != "readonly"
        try:
            if name == "query_db_health":
                try:
                    conn_id = int(args.get("conn_id"))
                except (TypeError, ValueError):
                    return _resp(req_id, error={"code": -32602, "message": "conn_id 非法"})
                await action_gateway.guard(user, "mcp.db.read", db_conn_id=conn_id)
            elif name == "rag_search":
                pass  # 只查平台知识库，不涉及集群/DB 资源
            else:
                cluster_id = context.get("cluster_id")
                if cluster_id is None:
                    return _resp(req_id, error={"code": -32602, "message": "缺少 cluster_id"})
                try:
                    cluster_id = int(cluster_id)
                except (TypeError, ValueError):
                    return _resp(req_id, error={"code": -32602, "message": "cluster_id 非法"})
                context["cluster_id"] = cluster_id
                act = "mcp.tool.operate" if is_write_tool else "mcp.tool.read"
                await action_gateway.guard(
                    user, act, cluster_id=cluster_id, namespace=context.get("namespace", "") or ""
                )
        except action_gateway.ActionDenied as e:
            return _resp(req_id, error={"code": -32003, "message": str(e)})

        # 写/变更类工具禁止绕过审批直接执行：先落审计，再创建统一审批单（pending）
        if is_write_tool:
            raw_project_id = arguments.get("project_id")
            project_id = None
            if raw_project_id is not None and raw_project_id != "":
                try:
                    project_id = int(raw_project_id)
                except (TypeError, ValueError):
                    return _resp(req_id, error={"code": -32602, "message": "project_id 非法"})

            try:
                await action_gateway.audit(
                    user, "mcp.tool.operate",
                    cluster_id=context.get("cluster_id"),
                    namespace=context.get("namespace", "") or "",
                    params={"tool": name, "args": args, "mode": "approval_required"},
                )
            except Exception as e:  # noqa: BLE001
                return _resp(req_id, error={"code": -32000, "message": f"审计写入失败，已拒绝执行：{e}"})

            target = {}
            if context.get("cluster_id") is not None:
                target["cluster_id"] = context["cluster_id"]
            if context.get("namespace"):
                target["namespace"] = context["namespace"]
            if context.get("pod_name"):
                target["pod_name"] = context["pod_name"]
            if not target:
                target = {"tool": name}

            biz_type = "k8s_change" if "cluster_id" in target else "general"
            approval_res = await approval_engine_service.create_generic(
                biz_type=biz_type,
                biz_id=None,
                project_id=project_id,
                target=target,
                action=f"mcp.{name}",
                params={"tool": name, "args": args},
                risk="high",
                user=user,
                comment=f"MCP 写类工具 {name} 审批申请",
            )
            if not approval_res.get("ok"):
                err_msg = approval_res.get("message") or "请通过统一审批单发起审批"
                return _resp(
                    req_id,
                    error={
                        "code": -32003,
                        "message": f"写类工具 {name} 禁止绕过审批直接执行，无法自动创建审批单：{err_msg}",
                    },
                )

            approval_id = approval_res.get("id")
            payload = {
                "approval_id": approval_id,
                "status": approval_res.get("status", "pending"),
                "tool": name,
                "message": "已提交审批，等待审批通过后执行",
            }
            return _resp(req_id, result={
                "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
                "isError": False,
            })

        try:
            r = await td["handler"](args, context)
        except Exception as e:  # noqa: BLE001
            r = {"success": False, "output": "", "error": str(e)}

        text = r.get("output") or r.get("error") or "(无输出)"
        return _resp(req_id, result={
            "content": [{"type": "text", "text": text}],
            "isError": not bool(r.get("success", False)),
        })

    return _resp(req_id, error={"code": -32601, "message": f"方法不支持：{method}"})


@router.get("")
async def mcp_info():
    """供探测：返回 MCP 服务信息。"""
    return {"protocol": "mcp", "transport": "streamable-http", "version": _PROTOCOL_VERSION,
            "tools": [t for t in TOOL_REGISTRY]}
