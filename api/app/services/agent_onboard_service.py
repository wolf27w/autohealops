# -*- coding: utf-8 -*-
"""B2 接入向导：按 runtime 生成安装命令（K8s / Docker / Swarm / Host）。

安全口径：
- token 只在创建或 rotate 时返回一次；本模块仅在调用方显式传入 token 时拼接命令。
- 平台地址取 AGENT_GATEWAY_PUBLIC_ADDR（agent 隧道）与 PLATFORM_PUBLIC_URL（安装清单/脚本）。
"""
import os


def platform_tunnel() -> str:
    """agent 隧道地址（host:9095）。"""
    addr = os.getenv("AGENT_GATEWAY_PUBLIC_ADDR", "").strip()
    if addr:
        return addr
    url = os.getenv("PLATFORM_PUBLIC_URL", "").strip().rstrip("/")
    host = url.split("://", 1)[-1]
    return f"{host}:9095" if host else "gateway.example.com:9095"


def platform_https() -> str:
    url = os.getenv("PLATFORM_PUBLIC_URL", "").strip().rstrip("/")
    return url or "https://gateway.example.com"


def agent_image() -> str:
    return os.getenv("AGENT_IMAGE", "autohealops/agent:latest").strip() or "autohealops/agent:latest"


def build_install(runtime_type: str, token: str | None = None,
                  platform: str | None = None, https_base: str | None = None,
                  image: str | None = None, cluster_id: int | None = None) -> dict:
    """返回 {runtime_type, platform, token, command, notes}。"""
    tunnel = platform or platform_tunnel()
    base = (https_base or platform_https()).rstrip("/")
    tk = token or "<token>"

    if runtime_type == "k8s":
        # A-4：不新增 /install 根路径；K8s 安装清单统一由集群接入接口签发
        if not cluster_id:
            raise ValueError(
                "K8s 接入请使用「集群管理 → 添加集群 → Agent 接入」；"
                "当前 endpoint 未关联集群，无法生成安装清单")
        command = f"kubectl apply -f {base}/api/v1/clusters/{int(cluster_id)}/agent/install.yaml?token={tk}"
        notes = [
            "需要集群出站访问 agent 隧道（默认 9095）",
            "安装清单由 api-server 按接入令牌签发，令牌可吊销",
        ]
    elif runtime_type in ("docker", "swarm"):
        raise ValueError(
            f"{runtime_type} 独立 Agent 接入尚未实现，当前仅支持端点登记；"
            "请勿使用 K8s Agent 安装命令代替容器管理客户端")
    elif runtime_type == "host":
        raise ValueError(
            "独立 Host 接入脚本尚未提供；已有 Agent 主机代采请在「主机与虚拟机」中管理")
    else:
        raise ValueError(f"不支持的 runtime_type：{runtime_type}")

    return {
        "runtime_type": runtime_type,
        "platform": tunnel,
        "token": token,
        "command": command,
        "notes": notes,
    }
