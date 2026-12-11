# -*- coding: utf-8 -*-
"""AgentEndpoint 服务（B1）：token 一次性下发（仅存 sha256）、轮换、吊销、K8s 同步。"""
import hashlib
import json
import secrets

from sqlalchemy import func, select

from app.core.database import async_session
from app.models import AgentEndpoint, Cluster, ProjectClusterNS

RUNTIME_TYPES = ("k8s", "docker", "swarm", "host")
STATUSES = ("pending", "connected", "disconnected", "revoked", "expired")


def new_token() -> tuple[str, str]:
    """生成一次性 token 与其 sha256。"""
    token = "ae_" + secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def management_capability(ep: AgentEndpoint) -> dict:
    """登记、连接与真实资源适配能力分开；不能把登记记录算作已纳管资源。"""
    available = ep.runtime_type == "k8s" and bool(ep.cluster_id)
    notes = {
        "k8s": "资源与接入凭据由对应 K8s 集群管理。" if available else "尚未关联 K8s 集群，请从集群接入流程登记。",
        "host": "独立 Host 端点尚未接通；已有 Agent 代采的主机请在主机与虚拟机中查看。",
        "docker": "Docker 端点仅登记，独立客户端与容器资源适配尚未接通。",
        "swarm": "Swarm 端点仅登记，节点、服务及任务资源适配尚未接通。",
    }
    return {"resource_management_available": available,
            "integration_note": notes.get(ep.runtime_type, "未知客户端类型，尚无资源管理适配。")}


def endpoint_to_dict(ep: AgentEndpoint, include_target: bool = True) -> dict:
    data = {
        **management_capability(ep),
        "id": ep.id,
        "name": ep.name,
        "runtime_type": ep.runtime_type,
        "project_id": ep.project_id,
        "environment": ep.environment or "",
        "status": ep.status,
        "version": ep.version or "",
        "last_seen_at": str(ep.last_seen_at) if ep.last_seen_at else None,
        "cluster_id": ep.cluster_id,
        "token_expires_at": str(ep.token_expires_at) if ep.token_expires_at else None,
        "created_at": str(ep.created_at) if ep.created_at else "",
        "updated_at": str(ep.updated_at) if ep.updated_at else "",
    }
    if include_target:
        data["target"] = _loads(ep.target_json)
        data["labels"] = _loads(ep.labels_json)
    return data


def _loads(raw):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None


async def create_endpoint(name: str, runtime_type: str, project_id: int | None = None,
                          environment: str = "", target: dict | None = None,
                          labels: dict | None = None) -> tuple[AgentEndpoint, str]:
    """创建 endpoint，返回 (记录, 明文 token)。token 不落库。"""
    token, token_hash = new_token()
    async with async_session() as session:
        ep = AgentEndpoint(
            name=name.strip(), runtime_type=runtime_type, project_id=project_id,
            environment=(environment or "").strip(), status="pending",
            token_hash=token_hash,
            target_json=json.dumps(target, ensure_ascii=False) if target else None,
            labels_json=json.dumps(labels, ensure_ascii=False) if labels else None,
        )
        session.add(ep)
        await session.commit()
        await session.refresh(ep)
    return ep, token


async def rotate_token(endpoint_id: int) -> str | None:
    """轮换 token（旧 token 立即失效），返回新明文 token；endpoint 不存在返回 None。"""
    token, token_hash = new_token()
    async with async_session() as session:
        ep = await session.get(AgentEndpoint, endpoint_id)
        if not ep:
            return None
        ep.token_hash = token_hash
        ep.status = "pending"
        await session.commit()
    return token


async def revoke(endpoint_id: int) -> bool:
    async with async_session() as session:
        ep = await session.get(AgentEndpoint, endpoint_id)
        if not ep:
            return False
        ep.status = "revoked"
        ep.token_hash = ""
        await session.commit()
    return True


async def sync_from_clusters() -> int:
    """K8s 集群 → endpoint 单向同步：新增缺失项、更新状态/版本/心跳/token 哈希。

    返回新增数量。回填/同步都取项目关联的最小 project_id，保持 A3 可见性口径。
    """
    added = 0
    async with async_session() as session:
        clusters = list((await session.execute(
            select(Cluster).where(Cluster.source == "agent")
        )).scalars())
        existing = {ep.cluster_id: ep for ep in (await session.execute(
            select(AgentEndpoint).where(AgentEndpoint.cluster_id.is_not(None))
        )).scalars()}
        project_map = dict((await session.execute(
            select(ProjectClusterNS.cluster_id, func.min(ProjectClusterNS.project_id))
            .group_by(ProjectClusterNS.cluster_id)
        )).all())
        for cluster in clusters:
            project_id = project_map.get(cluster.id)
            ep = existing.get(cluster.id)
            if ep is None:
                endpoint = AgentEndpoint(
                    name=f"k8s-{cluster.name}", runtime_type="k8s",
                    project_id=project_id, environment="",
                    status=(cluster.agent_status or "pending"),
                    token_hash=cluster.agent_token_hash or "",
                    version=cluster.agent_version or "",
                    last_seen_at=cluster.agent_last_seen_at,
                    cluster_id=cluster.id,
                )
                session.add(endpoint)
                added += 1
            else:
                ep.name = f"k8s-{cluster.name}"
                ep.project_id = project_id
                ep.status = cluster.agent_status or "pending"
                ep.token_hash = cluster.agent_token_hash or ""
                ep.version = cluster.agent_version or ""
                ep.last_seen_at = cluster.agent_last_seen_at
        await session.commit()
    return added
