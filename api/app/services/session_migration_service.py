# -*- coding: utf-8 -*-
"""R7：旧「应用诊断助手」会话 → 故障处理 Run 迁移（2026-12-08）。

口径：
- 一条历史会话 = 一条 Run（source=manual/alert，按原会话 alert_id 判断）
- 历史记录按 resolved 归档，结论取最后一条 assistant 消息摘要，避免污染待处理列表
- 会话写回 run_id，后续可在 Run 详情里「追问」继续原会话
- 幂等：只处理 run_id IS NULL 的会话，可重复执行
"""
import json

from sqlalchemy import select

from app.core.database import async_session
from app.core.logging import get_logger
from app.models import DiagnosisMessage, DiagnosisRun, DiagnosisSession

logger = get_logger("api-server.session_migration")

_CATEGORY_TO_TYPE = {"app": "k8s", "node": "node", "db": "db", "cluster": "k8s"}


def _target(sess: DiagnosisSession) -> dict:
    return {
        "cluster_id": sess.cluster_id,
        "namespace": sess.namespace or "",
        "name": sess.service or sess.pod_name or "",
        "pod_name": sess.pod_name or "",
        "container": sess.container or "",
        "session_id": sess.id,
    }


async def migrate_sessions_to_runs(limit: int = 1000, dry_run: bool = False) -> dict:
    """把未绑定 Run 的历史会话迁移为归档 Run。返回统计。"""
    async with async_session() as session:
        sessions = list((await session.execute(
            select(DiagnosisSession)
            .where(DiagnosisSession.run_id.is_(None))
            .order_by(DiagnosisSession.id.asc())
            .limit(limit)
        )).scalars())
        if not sessions:
            return {"migrated": 0, "skipped": 0, "dry_run": dry_run}

        # 每个会话最后一条 assistant 消息作为结论摘要（一次查询，避免 N+1）
        from sqlalchemy import func
        sub = (
            select(DiagnosisMessage.session_id, func.max(DiagnosisMessage.id).label("mid"))
            .where(DiagnosisMessage.role == "assistant")
            .group_by(DiagnosisMessage.session_id)
            .subquery()
        )
        rows = (await session.execute(
            select(DiagnosisMessage.session_id, DiagnosisMessage.content)
            .join(sub, DiagnosisMessage.id == sub.c.mid)
        )).all()
        last_answer = {sid: (content or "").strip() for sid, content in rows}

        migrated = 0
        for sess in sessions:
            conclusion = last_answer.get(sess.id) or "历史诊断会话（迁移归档）"
            conclusion = conclusion[:2000]

            if dry_run:
                migrated += 1
                continue

            run = DiagnosisRun(
                title=(sess.title or f"会话 #{sess.id}")[:255],
                source=("alert" if sess.alert_id else "manual"),
                resource_type=_CATEGORY_TO_TYPE.get((sess.category or "app"), "k8s"),
                object_name=((sess.namespace + "/" + (sess.service or sess.pod_name)) if sess.namespace else (sess.service or sess.pod_name or ""))[:255],
                target_json=json.dumps(_target(sess), ensure_ascii=False),
                status="resolved",
                progress=100,
                confidence=0,
                conclusion=conclusion,
                alert_id=sess.alert_id,
                created_by=sess.user_id or 0,
                started_at=sess.created_at,
                resolved_at=sess.updated_at or sess.created_at,
                created_at=sess.created_at,
            )
            session.add(run)
            await session.flush()
            sess.run_id = run.id
            migrated += 1

        if not dry_run:
            await session.commit()
        else:
            await session.rollback()

    logger.info("旧会话迁移完成：migrated=%d dry_run=%s", migrated, dry_run)
    return {"migrated": migrated, "skipped": 0, "dry_run": dry_run}


async def enrich_migrated_conclusions(limit: int = 2000) -> int:
    """补充迁移 Run 的结论：DB 无消息时从会话文件（agent_session_store）取最后一条 assistant。"""
    from app.services import agent_session_store as store

    updated = 0
    async with async_session() as session:
        runs = list((await session.execute(
            select(DiagnosisRun)
            .where(DiagnosisRun.conclusion == "历史诊断会话（迁移归档）")
            .order_by(DiagnosisRun.id.asc())
            .limit(limit)
        )).scalars())
        for run in runs:
            try:
                target = json.loads(run.target_json or "{}")
                sid = int(target.get("session_id") or 0)
            except (TypeError, ValueError, json.JSONDecodeError):
                continue
            if not sid:
                continue
            msgs = store.read_messages(sid) or []
            answer = ""
            for m in reversed(msgs):
                if m.get("role") == "assistant" and (m.get("content") or "").strip():
                    answer = m["content"].strip()
                    break
            if answer:
                run.conclusion = answer[:2000]
                updated += 1
        if updated:
            await session.commit()
    logger.info("迁移 Run 结论补充：updated=%d", updated)
    return updated
