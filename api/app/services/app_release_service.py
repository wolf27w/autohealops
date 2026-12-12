# -*- coding: utf-8 -*-
"""app_release 审批执行器（A2-3 / F3，2026-12-08）。

发布审批通过后触发 Jenkins 构建。参数：
- target: {jenkins_instance_id, job_name}
- params: {jenkins 参数键值对}

安全约束：
- job_name 仅允许字母数字、_ . / -（支持 folder/job），禁止空白与 shell 元字符
- 参数键值统一转字符串；不接受嵌套结构
"""
from __future__ import annotations

import re

from app.core.database import async_session
from app.core.logging import get_logger
from app.models import JenkinsInstance

logger = get_logger("api-server.app_release")

_JOB_RE = re.compile(r"^[A-Za-z0-9_./-]+$")


def validate_release_target(job_name: str, params: dict | None) -> str | None:
    """校验发布目标。返回错误信息；合法返回 None。纯函数。"""
    if not _JOB_RE.match((job_name or "").strip()):
        return "job_name 非法或缺失"
    if params is None:
        return None
    if not isinstance(params, dict):
        return "params 必须是对象"
    for k, v in params.items():
        if not isinstance(k, str) or not k.strip():
            return "params 存在非法键"
        if isinstance(v, (dict, list)):
            return f"参数 {k} 不支持嵌套结构"
    return None


async def execute(approval) -> str:
    """执行审批单：触发 Jenkins 构建。"""
    from app.core.security import decrypt_aes256_gcm
    from app.services import jenkins_client
    from app.services.approval_engine_service import parse_target

    target, params = parse_target(approval.target_json)
    job_name = str(target.get("job_name") or "").strip()
    err = validate_release_target(job_name, params)
    if err:
        raise ValueError(err)

    try:
        instance_id = int(target.get("jenkins_instance_id"))
    except (TypeError, ValueError):
        raise ValueError("target 缺少合法 jenkins_instance_id")

    async with async_session() as session:
        inst = await session.get(JenkinsInstance, instance_id)
    if inst is None:
        raise ValueError(f"Jenkins 实例 {instance_id} 不存在")

    token = decrypt_aes256_gcm(inst.api_token_encrypted) if inst.api_token_encrypted else ""
    client = jenkins_client.JenkinsClient(inst.url, inst.username, token, bool(inst.ignore_ssl),
                                          cluster_id=getattr(inst, "cluster_id", None),
                                          mode=getattr(inst, "mode", "direct") or "direct",
                                          agent_key=getattr(inst, "agent_key", "") or "")
    str_params = {str(k): str(v) for k, v in (params or {}).items() if v is not None}
    try:
        number = await client.trigger_build(job_name, str_params)
    finally:
        try:
            await client.close()
        except Exception:  # noqa: BLE001
            pass

    logger.info("app_release 审批 %s 触发成功：%s #%s", approval.id, job_name, number)
    return f"已触发 Jenkins 构建：{job_name} #{number}"
