# -*- coding: utf-8 -*-
"""数据库同步任务 API（R17，MySQL 系 → MySQL 系单向）。

契约：
- GET    /api/v1/db-sync/tasks            列表（require_operator）
- POST   /api/v1/db-sync/tasks            新建（require_operator）
- PUT    /api/v1/db-sync/tasks/{id}       编辑（require_operator，字段可选）
- DELETE /api/v1/db-sync/tasks/{id}       删除（require_operator）
- POST   /api/v1/db-sync/tasks/{id}/run   立即运行（require_operator）

口径：
- 只允许 MySQL 系（mysql/mariadb/tidb）连接，且源、目标不能是同一个连接；
- tables 显式配置（["db.table", ...]），落库为 JSON 字符串，返回时解析成数组；
- 运行失败返回 code 400 + 错误信息，不抛 500。
"""
import json
import logging

from fastapi import APIRouter, Depends
from sqlalchemy import select

from app.core.database import async_session
from app.middleware.permission import require_operator
from app.models import DBConnection, DBSyncTask
from app.services import db_sync_service
from app.services.user_permission_service import check_db_permission, visible_db_ids

router = APIRouter(prefix="/api/v1/db-sync")
logger = logging.getLogger(__name__)

# db_type 的 MySQL 系取值（与 db_sync_service.MYSQL_TYPES 对齐）
_MYSQL_FAMILY = {"mysql", "mariadb", "tidb", "oceanbase", "polardb", "dm", "dameng"}


def _parse_tables(raw) -> list[str]:
    """tables 落库是 JSON 字符串；也接受已是数组的入参。"""
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    return [str(x).strip() for x in data if str(x).strip()]


def _clean_tables(raw) -> list[str]:
    """去空行、去重（保序）；每项是 db.table 或 table。"""
    out: list[str] = []
    for item in _parse_tables(raw):
        parts = [p.strip() for p in item.split(".")]
        if len(parts) > 2 or not all(parts):
            raise ValueError(f"表名格式应为 db.table（当前 {item}）")
        key = ".".join(parts)
        if key not in out:
            out.append(key)
    return out


def _serialize(t: DBSyncTask) -> dict:
    return {
        "id": t.id,
        "name": t.name,
        "source_conn_id": t.source_conn_id,
        "target_conn_id": t.target_conn_id,
        "tables": _parse_tables(t.tables),
        "status": t.status or "idle",
        "last_run_at": str(t.last_run_at) if t.last_run_at else None,
        "last_result": t.last_result or "",
        "created_at": str(t.created_at) if t.created_at else None,
    }


async def _load_mysql_conns(session, ids: list[int]) -> dict[int, DBConnection]:
    if not ids:
        return {}
    rows = (await session.execute(select(DBConnection).where(DBConnection.id.in_(ids)))).scalars().all()
    return {c.id: c for c in rows}


def _check_conn(conns: dict[int, DBConnection], cid: int, label: str) -> str | None:
    c = conns.get(cid)
    if c is None:
        return f"{label}连接不存在（id={cid}）"
    if (c.db_type or "mysql").lower() not in _MYSQL_FAMILY:
        return f"{label}连接 {c.name} 不是 MySQL 系（当前 {c.db_type}）"
    return None


async def _validate(session, name: str, source_conn_id: int, target_conn_id: int,
                    tables: list[str]) -> str | None:
    if not name:
        return "名称不能为空"
    if source_conn_id == target_conn_id:
        return "源库和目标库不能是同一个连接"
    if not tables:
        return "表清单不能为空（每行一个 db.table）"
    conns = await _load_mysql_conns(session, [source_conn_id, target_conn_id])
    err = _check_conn(conns, source_conn_id, "源库")
    if err:
        return err
    return _check_conn(conns, target_conn_id, "目标库")


async def _check_db_perms(user, source_conn_id: int, target_conn_id: int) -> str | None:
    """源库需 read、目标库需 manage（admin 全量）；返回错误信息，None 表示通过。"""
    if not await check_db_permission(user, source_conn_id, "read"):
        return "无权访问该源库连接"
    if not await check_db_permission(user, target_conn_id, "manage"):
        return "无权操作该目标库连接"
    return None


@router.get("/tasks")
async def list_tasks(user=Depends(require_operator)):
    """同步任务列表（按创建时间倒序）"""
    async with async_session() as session:
        rows = (await session.execute(
            select(DBSyncTask).order_by(DBSyncTask.id.desc())
        )).scalars().all()
    scope = await visible_db_ids(user)
    if scope is not None:
        allowed = set(scope)
        rows = [t for t in rows
                if t.source_conn_id in allowed and t.target_conn_id in allowed]
    return {"code": 200, "message": "success", "data": [_serialize(t) for t in rows]}


@router.post("/tasks")
async def create_task(payload: dict, user=Depends(require_operator)):
    """新建同步任务"""
    name = (payload.get("name") or "").strip()[:100]
    try:
        source_conn_id = int(payload.get("source_conn_id"))
        target_conn_id = int(payload.get("target_conn_id"))
    except (TypeError, ValueError):
        return {"code": 400, "message": "源库 / 目标库必填", "data": None}
    try:
        tables = _clean_tables(payload.get("tables"))
    except ValueError as e:
        return {"code": 400, "message": str(e), "data": None}

    perm_err = await _check_db_perms(user, source_conn_id, target_conn_id)
    if perm_err:
        return {"code": 403, "message": perm_err, "data": None}

    async with async_session() as session:
        err = await _validate(session, name, source_conn_id, target_conn_id, tables)
        if err:
            return {"code": 400, "message": err, "data": None}
        t = DBSyncTask(
            name=name,
            source_conn_id=source_conn_id,
            target_conn_id=target_conn_id,
            tables=json.dumps(tables, ensure_ascii=False),
            status="idle",
            last_result="",
            created_by=user.id,
        )
        session.add(t)
        await session.commit()
        await session.refresh(t)
        return {"code": 200, "message": "success", "data": _serialize(t)}


@router.put("/tasks/{task_id}")
async def update_task(task_id: int, payload: dict, user=Depends(require_operator)):
    """编辑同步任务（字段可选，未提交的保持不变）"""
    async with async_session() as session:
        t = await session.get(DBSyncTask, task_id)
        if t is None:
            return {"code": 404, "message": "任务不存在", "data": None}

        name = (payload.get("name") or "").strip()[:100] if "name" in payload else t.name
        try:
            source_conn_id = int(payload["source_conn_id"]) if "source_conn_id" in payload else t.source_conn_id
            target_conn_id = int(payload["target_conn_id"]) if "target_conn_id" in payload else t.target_conn_id
        except (TypeError, ValueError):
            return {"code": 400, "message": "源库 / 目标库参数非法", "data": None}
        if "tables" in payload:
            try:
                tables = _clean_tables(payload.get("tables"))
            except ValueError as e:
                return {"code": 400, "message": str(e), "data": None}
        else:
            tables = _parse_tables(t.tables)

        perm_err = await _check_db_perms(user, source_conn_id, target_conn_id)
        if perm_err:
            return {"code": 403, "message": perm_err, "data": None}

        err = await _validate(session, name, source_conn_id, target_conn_id, tables)
        if err:
            return {"code": 400, "message": err, "data": None}

        t.name = name
        t.source_conn_id = source_conn_id
        t.target_conn_id = target_conn_id
        t.tables = json.dumps(tables, ensure_ascii=False)
        await session.commit()
        await session.refresh(t)
        return {"code": 200, "message": "success", "data": _serialize(t)}


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: int, user=Depends(require_operator)):
    """删除同步任务"""
    async with async_session() as session:
        t = await session.get(DBSyncTask, task_id)
        if t is None:
            return {"code": 404, "message": "任务不存在", "data": None}
        await session.delete(t)
        await session.commit()
    return {"code": 200, "message": "success", "data": None}


@router.post("/tasks/{task_id}/run")
async def run_task(task_id: int, user=Depends(require_operator)):
    """立即运行：调服务层同步，返回最新任务 + 本次结果。"""
    async with async_session() as session:
        exists = await session.get(DBSyncTask, task_id)
        if exists is None:
            return {"code": 404, "message": "任务不存在", "data": None}
        source_conn_id = exists.source_conn_id
        target_conn_id = exists.target_conn_id

    # 运行前重新校验（授权可能已回收）
    perm_err = await _check_db_perms(user, source_conn_id, target_conn_id)
    if perm_err:
        return {"code": 403, "message": perm_err, "data": None}

    try:
        # 服务层自管会话与状态落库：run_task(task_id) -> {status, tables, error}
        result = await db_sync_service.run_task(task_id)
    except Exception as e:  # noqa: BLE001 —— 运行失败按 400 返回，不冒 500
        logger.warning("db-sync 任务 #%s 运行失败：%s", task_id, e)
        return {"code": 400, "message": str(e) or "同步失败", "data": None}

    if isinstance(result, dict) and result.get("status") == "failed":
        return {"code": 400, "message": str(result.get("error") or "同步失败"), "data": None}

    # 服务层已提交新状态，重新开会话取最新值
    async with async_session() as session:
        t = await session.get(DBSyncTask, task_id)
        task_data = _serialize(t) if t is not None else None
    return {
        "code": 200,
        "message": "success",
        "data": {"task": task_data, "result": result if result is not None else {}},
    }
