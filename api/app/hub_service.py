# -*- coding: utf-8 -*-
"""内部网关 gRPC 服务（R2 拆网关阶段 1）。

hub 独立进程对外只暴露本服务的 RPC（9096 明文，仅内部网络）。
api-server 通过本 servicer 实现，把请求包装转发到同进程内的：
- hub（反向隧道：call / stream_call / is_connected）
- agent_pki（CA 私钥只在网关侧：issue_client_cert）
"""
import hmac
from concurrent.futures import ThreadPoolExecutor

import grpc

from app import hub
from app.core.config import settings
from app.core.logging import get_logger
from app.proto import hub_internal_pb2 as pb
from app.proto import hub_internal_pb2_grpc as pb_grpc
from app.services import agent_pki

logger = get_logger("api-server.hub_service")


def _require_internal_token(context) -> None:
    """内部 gRPC 鉴权：仅接受带正确 x-internal-token 的调用（防止 9096 裸奔）。"""
    md = dict(context.invocation_metadata() or ())
    if not hmac.compare_digest(md.get("x-internal-token", ""), settings.internal_token or ""):
        context.abort(grpc.StatusCode.UNAUTHENTICATED, "internal token required")


class AgentGatewayInternalServicer(pb_grpc.AgentGatewayInternalServicer):
    """内部网关服务实现：api-server 调用，hub 实现。"""

    def TunnelCall(self, request, context):  # noqa: N802 (grpc 命名)
        """单发调用：等价 hub.call(cluster_id, method, payload, timeout)。"""
        _require_internal_token(context)
        try:
            payload = hub.call(
                request.cluster_id,
                request.method,
                request.payload,
                timeout=request.timeout or 30.0,
            )
            return pb.TunnelCallResponse(ok=True, payload=payload)
        except Exception as e:  # noqa: BLE001 调用失败回给 api-server 判断
            logger.warning(
                "TunnelCall 失败 cluster=%s method=%s: %s",
                request.cluster_id, request.method, e,
            )
            return pb.TunnelCallResponse(ok=False, error=str(e))

    def TunnelStreamCall(self, request, context):  # noqa: N802 (grpc 命名)
        """服务端流式：等价 hub.stream_call（逐条回传 payload）。"""
        _require_internal_token(context)
        try:
            for chunk in hub.stream_call(
                request.cluster_id,
                request.method,
                request.payload,
                timeout=request.timeout or 300.0,
            ):
                yield pb.TunnelStreamChunk(payload=chunk)
        except Exception as e:  # noqa: BLE001 流式异常以 error 帧终止
            logger.warning(
                "TunnelStreamCall 失败 cluster=%s method=%s: %s",
                request.cluster_id, request.method, e,
            )
            yield pb.TunnelStreamChunk(error=str(e))

    def TunnelBidiCall(self, request_iterator, context):  # noqa: N802 (grpc 命名)
        """双向流：等价 hub.bidi_call（ExecPodStream / HostTerminalStream）。"""
        _require_internal_token(context)
        try:
            first = next(request_iterator)
            def payloads():
                for req in request_iterator:
                    yield req.payload
            for chunk in hub.bidi_call(
                first.cluster_id, first.method, payloads(),
                open_payload=first.open_payload,
            ):
                yield pb.TunnelStreamChunk(payload=chunk)
        except Exception as e:  # noqa: BLE001 流式异常以 error 帧终止
            logger.warning("TunnelBidiCall 失败: %s", e)
            yield pb.TunnelStreamChunk(error=str(e))

    def IsConnected(self, request, context):  # noqa: N802 (grpc 命名)
        """在线判断：该集群 agent 是否在线（在线=走反向隧道）。"""
        _require_internal_token(context)
        return pb.IsConnectedResponse(
            connected=hub.is_connected(request.cluster_id)
        )

    def IssueClientCert(self, request, context):  # noqa: N802 (grpc 命名)
        """签发 agent 客户端证书（CA 私钥只在网关侧，签发须经网关）。"""
        _require_internal_token(context)
        try:
            cert_pem, key_pem = agent_pki.issue_client_cert(
                request.cluster_id, request.days or 1825
            )
            ca_pem = agent_pki.ca_cert_pem()
            return pb.IssueClientCertResponse(ok=True, cert_pem=cert_pem, key_pem=key_pem, ca_pem=ca_pem)
        except Exception as e:  # noqa: BLE001
            logger.warning("IssueClientCert 失败 cluster=%s: %s", request.cluster_id, e)
            return pb.IssueClientCertResponse(ok=False, error=str(e))


def start_internal_server(addr: str) -> grpc.Server:
    """启动内部 gRPC server（明文，仅内部网络），返回 server（调用方负责 stop）。"""
    server = grpc.server(ThreadPoolExecutor(max_workers=20))
    pb_grpc.add_AgentGatewayInternalServicer_to_server(
        AgentGatewayInternalServicer(), server
    )
    server.add_insecure_port(addr)
    server.start()
    logger.info("内部网关 gRPC 服务已启动（明文，仅内部）: %s", addr)
    return server
