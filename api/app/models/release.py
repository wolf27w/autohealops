# -*- coding: utf-8 -*-
"""发布（R19）模型：Jenkins 实例 + 服务↔Job 映射（按 namespace）+ 发布记录。"""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class JenkinsInstance(Base):
    """Jenkins 连接实例（全局配置，系统设置 → 发布）"""

    __tablename__ = "jenkins_instances"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    url: Mapped[str] = mapped_column(String(300), nullable=False)            # 如 http://jenkins:8080（不带尾斜杠）
    # api_token / credential_id / service_account
    auth_type: Mapped[str] = mapped_column(String(20), default="api_token", server_default="api_token")
    username: Mapped[str] = mapped_column(String(100), default="", server_default="")
    # API Token（AES 加密）；credential_id 模式存 Jenkins 凭据 ID；service_account 用统一服务账号
    api_token_encrypted: Mapped[str] = mapped_column(Text, default="")
    credential_id: Mapped[str] = mapped_column(String(200), default="", server_default="")
    ignore_ssl: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # 接入方式（2026-12-12）：direct=平台直连；agent=经被管集群 agent 代理（集群内网 Jenkins）
    mode: Mapped[str] = mapped_column(String(10), default="direct", server_default="direct")
    # agent 模式下必填：该 Jenkins 所在集群
    cluster_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    # agent 侧的配置标识（agent.yaml 里 jenkins[].name）；隧道请求靠它路由到正确的 Jenkins 与令牌
    agent_key: Mapped[str] = mapped_column(String(100), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class ReleaseMapping(Base):
    """服务 ↔ Job 映射（按 namespace 配）。多个服务名可指向同一 job。"""

    __tablename__ = "release_mappings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    cluster_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    namespace: Mapped[str] = mapped_column(String(100), nullable=False)
    service_name: Mapped[str] = mapped_column(String(300), nullable=False)
    jenkins_instance_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    job_name: Mapped[str] = mapped_column(String(300), nullable=False)
    service_param: Mapped[str] = mapped_column(String(100), default="SERVICE_NAME", server_default="SERVICE_NAME")
    branch_param: Mapped[str] = mapped_column(String(100), default="BRANCH_TAG", server_default="BRANCH_TAG")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    created_by: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class ReleaseBuild(Base):
    """一次发布记录（谁、哪个集群/ns/服务、分支、job、构建号、状态）。"""

    __tablename__ = "release_builds"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    cluster_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    namespace: Mapped[str] = mapped_column(String(100), nullable=False)
    service_name: Mapped[str] = mapped_column(String(300), nullable=False)
    jenkins_instance_id: Mapped[int] = mapped_column(Integer, nullable=False)
    job_name: Mapped[str] = mapped_column(String(300), nullable=False)
    branch: Mapped[str] = mapped_column(String(300), default="", server_default="")
    build_number: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # queued / running / success / failure / aborted / unknown
    status: Mapped[str] = mapped_column(String(20), default="queued", server_default="queued")
    triggered_by: Mapped[int] = mapped_column(Integer, nullable=False)         # user id
    triggered_by_name: Mapped[str] = mapped_column(String(100), default="", server_default="")
    # R19 回滚：本次发布是基于哪条历史记录做的回滚（NULL = 正常发布）
    rollback_of_build_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    rollback_reason: Mapped[str] = mapped_column(String(200), default="", server_default="")
    # R60 P2a 发布基线：发布前后镜像 + 对应 commit（都可空/默认空串，不阻断存量数据）
    image_tag_before: Mapped[str] = mapped_column(String(500), default="", server_default="")
    image_tag_after: Mapped[str] = mapped_column(String(500), default="", server_default="")
    # 2026-11-23 R60 P3-11：记录镜像 digest，防 tag 被覆盖/清理后无法回溯
    image_digest_before: Mapped[str] = mapped_column(String(120), default="", server_default="")
    image_digest_after: Mapped[str] = mapped_column(String(120), default="", server_default="")
    commit_sha: Mapped[str] = mapped_column(String(64), default="", server_default="")
    commit_subject: Mapped[str] = mapped_column(String(500), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class UserJenkinsToken(Base):
    """每用户的 Jenkins API Token（R19 认证：用当前登录用户身份发布，不存 LDAP 密码）。"""

    __tablename__ = "user_jenkins_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    jenkins_instance_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    # Jenkins 用户名（默认=平台用户名；LDAP 同源通常一致）
    username: Mapped[str] = mapped_column(String(100), default="", server_default="")
    api_token_encrypted: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
