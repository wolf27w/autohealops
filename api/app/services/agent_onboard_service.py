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
                  image: str | None = None) -> dict:
    """返回 {runtime_type, platform, token, command, notes}。"""
    tunnel = platform or platform_tunnel()
    base = (https_base or platform_https()).rstrip("/")
    img = image or agent_image()
    tk = token or "<token>"

    if runtime_type == "k8s":
        command = f"kubectl apply -f {base}/install/agent.yaml?token={tk}&runtime=k8s"
        notes = [
            "需要集群出站访问 agent 隧道（默认 9095）",
            "安装清单由 api-server 按接入令牌签发，令牌可吊销",
        ]
    elif runtime_type == "docker":
        command = (
            "docker run -d --name autohealops-agent --restart=always \\\n"
            "  -e AGENT_RUNTIME=docker \\\n"
            f"  -e AGENT_PLATFORM={tunnel} \\\n"
            f"  -e AGENT_TOKEN={tk} \\\n"
            "  -e AGENT_CA=/etc/autohealops/ca.crt \\\n"
            "  -e DOCKER_HOST=tcp://socket-proxy:2375 \\\n"
            "  -v /etc/autohealops/ca.crt:/etc/autohealops/ca.crt:ro \\\n"
            f"  {img}"
        )
        notes = [
            "生产建议使用 socket proxy（不要直接挂 docker.sock）",
            "需要开放出站 9095 到平台",
        ]
    elif runtime_type == "swarm":
        command = (
            "docker service create --name autohealops-agent \\\n"
            "  --mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock \\\n"
            f"  -e AGENT_RUNTIME=swarm -e AGENT_PLATFORM={tunnel} -e AGENT_TOKEN={tk} \\\n"
            f"  {img}"
        )
        notes = [
            "挂载 docker.sock 权限很大，生产建议 socket proxy（需在部署文档标注风险）",
            "需要开放出站 9095 到平台",
        ]
    elif runtime_type == "host":
        command = (
            f"curl -fsSL {base}/install/agent.sh | sudo bash -s -- \\\n"
            f"  --runtime host --platform {tunnel} --token {tk}"
        )
        notes = [
            "安装后注册 systemd 服务 autohealops-agent",
            "需要开放出站 9095 到平台",
            "systemd unit:\n"
            "[Unit]\nDescription=AutoHealOps Agent\nAfter=network.target\n\n"
            "[Service]\nEnvironment=AGENT_RUNTIME=host\n"
            f"Environment=AGENT_PLATFORM={tunnel}\nEnvironment=AGENT_TOKEN={tk}\n"
            "ExecStart=/usr/local/bin/autohealops-agent\nRestart=always\n\n"
            "[Install]\nWantedBy=multi-user.target",
        ]
    else:
        raise ValueError(f"不支持的 runtime_type：{runtime_type}")

    return {
        "runtime_type": runtime_type,
        "platform": tunnel,
        "token": token,
        "command": command,
        "notes": notes,
    }
