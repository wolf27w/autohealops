# -*- coding: utf-8 -*-
"""R17 数据库同步：MySQL → MySQL 单向（源库优先）。

口径（2026-12-13）：
- 只支持 MySQL 系（mysql/mariadb/tidb/oceanbase/达梦/polardb）→ MySQL 系，单方向 source → target；
- 表清单显式配置（`db.table` 或 `table`），不同步整库；
- 主键冲突以源库为准（INSERT ... ON DUPLICATE KEY UPDATE，源值覆盖目标值）；
- 不做 DDL、不自动建表；源连接只读，目标连接只写数据。

对外接口：
- `parse_tables(raw)`：解析/校验表清单（纯函数）
- `build_upsert_sql(table, columns, pk_columns)`：生成 upsert SQL（纯函数）
- `run_task(task_id, batch_size=500)`：执行一次同步任务
"""
import json
import re
from datetime import datetime
from types import SimpleNamespace

import aiomysql

from app.core.database import async_session
from app.core.logging import get_logger
from app.core.security import decrypt_aes256_gcm
from app.models.db_connection import DBConnection
from app.models.db_sync_task import DBSyncTask

logger = get_logger("api-server.db_sync")

# 视为 MySQL 协议/语法兼容的 db_type（连接层均为 aiomysql）
MYSQL_TYPES = {
    "mysql", "mariadb", "tidb", "oceanbase", "polardb", "dm", "dameng",
}

# 标识符：字母/数字/下划线/$，长度 1~64（MySQL 上限）
_IDENT_RE = re.compile(r"^[A-Za-z0-9_$]{1,64}$")

_MAX_BATCH = 5000
_MAX_ERROR_LEN = 2000


# ---------------------------------------------------------------- 纯函数

def _quote(name: str) -> str:
    """反引号包裹标识符，内部反引号双写转义。"""
    if not name or not str(name).strip():
        raise ValueError("标识符不能为空")
    s = str(name).strip()
    return "`" + s.replace("`", "``") + "`"


def _quote_table(table: str) -> str:
    """`db.table` / `table` → 反引号限定名。"""
    parts = str(table or "").strip().split(".")
    if len(parts) == 1:
        return _quote(parts[0])
    if len(parts) == 2:
        return f"{_quote(parts[0])}.{_quote(parts[1])}"
    raise ValueError(f"非法表名: {table!r}（只允许 db.table 或 table）")


def parse_tables(raw) -> list[str]:
    """解析表清单，返回去重保序列表。

    接受 JSON 字符串（`'["db.a","b"]'`）或 Python 列表；空值返回 []。
    每项必须是 `table` 或 `db.table`，否则抛 ValueError。
    """
    if raw is None:
        return []
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError(f"表清单不是合法 JSON: {exc}") from exc
    elif isinstance(raw, (list, tuple)):
        data = list(raw)
    else:
        raise ValueError(f"表清单类型不支持: {type(raw).__name__}")

    if not isinstance(data, list):
        raise ValueError("表清单必须是 JSON 数组")

    out: list[str] = []
    for item in data:
        if not isinstance(item, str):
            raise ValueError(f"表名必须是字符串: {item!r}")
        name = item.strip()
        if not name:
            raise ValueError("表名不能为空")
        parts = name.split(".")
        if len(parts) > 2:
            raise ValueError(f"非法表名: {item!r}（只允许 db.table 或 table）")
        for part in parts:
            if not _IDENT_RE.match(part):
                raise ValueError(f"非法表名: {item!r}")
        if name not in out:
            out.append(name)
    return out


def build_upsert_sql(table: str, columns: list[str], pk_columns: list[str]) -> str:
    """生成 MySQL upsert：冲突时用源值覆盖目标值（主键列不参与 UPDATE）。

    INSERT INTO `t` (`a`,`b`) VALUES (%s,%s)
    ON DUPLICATE KEY UPDATE `b`=VALUES(`b`)
    """
    cols = [str(c).strip() for c in (columns or []) if str(c or "").strip()]
    if not cols:
        raise ValueError("列清单不能为空")

    pk_set = {str(p).strip() for p in (pk_columns or []) if str(p or "").strip()}
    update_cols = [c for c in cols if c not in pk_set]
    if not update_cols:
        raise ValueError("所有列都是主键，无法生成 upsert（无可更新列）")

    col_sql = ", ".join(_quote(c) for c in cols)
    placeholders = ", ".join(["%s"] * len(cols))
    update_sql = ", ".join(f"{_quote(c)}=VALUES({_quote(c)})" for c in update_cols)
    return (
        f"INSERT INTO {_quote_table(table)} ({col_sql}) VALUES ({placeholders}) "
        f"ON DUPLICATE KEY UPDATE {update_sql}"
    )


# ---------------------------------------------------------------- 连接与持久化

def _is_mysql(db_type: str) -> bool:
    return (db_type or "").strip().lower() in MYSQL_TYPES


def _snapshot_conn(c: DBConnection | None):
    if c is None:
        return None
    return SimpleNamespace(
        id=c.id, name=c.name, db_type=c.db_type, host=c.host, port=c.port,
        database=c.database, username=c.username,
        password_encrypted=c.password_encrypted,
        readonly_username=c.readonly_username,
        readonly_password_encrypted=c.readonly_password_encrypted,
    )


async def _load_task(task_id: int):
    """加载任务 + 源/目标连接快照；不存在返回 None。"""
    async with async_session() as session:
        task = await session.get(DBSyncTask, task_id)
        if task is None:
            return None
        source = await session.get(DBConnection, task.source_conn_id)
        target = await session.get(DBConnection, task.target_conn_id)
        return SimpleNamespace(
            id=task.id,
            name=task.name,
            tables=task.tables or "[]",
            source=_snapshot_conn(source),
            target=_snapshot_conn(target),
        )


async def _save_task(task_id: int, **fields) -> None:
    """更新任务状态字段（独立短事务，失败不掩盖主流程结果）。"""
    async with async_session() as session:
        task = await session.get(DBSyncTask, task_id)
        if task is None:
            return
        for key, value in fields.items():
            setattr(task, key, value)
        await session.commit()


async def _connect(conn, *, readonly: bool, autocommit: bool):
    """建立 aiomysql 连接。源库优先只读账号，目标库用主账号。"""
    if readonly and (conn.readonly_username or conn.readonly_password_encrypted):
        user = conn.readonly_username or conn.username
        encrypted = conn.readonly_password_encrypted or conn.password_encrypted
    else:
        user = conn.username
        encrypted = conn.password_encrypted
    password = decrypt_aes256_gcm(encrypted) if encrypted else ""
    return await aiomysql.connect(
        host=conn.host,
        port=int(conn.port or 3306),
        user=user,
        password=password,
        db=conn.database or None,
        charset="utf8mb4",
        autocommit=autocommit,
        connect_timeout=10,
    )


def _columns_of(rows) -> list[str]:
    """SHOW COLUMNS 结果 → 可写列（跳过 GENERATED 生成列）。"""
    cols: list[str] = []
    for row in rows or []:
        field = row.get("Field") or row.get("field")
        extra = (row.get("Extra") or row.get("extra") or "").upper()
        if field and "GENERATED" not in extra:
            cols.append(field)
    return cols


def _pk_of(rows) -> list[str]:
    """SHOW KEYS ... PRIMARY 结果 → 按 Seq_in_index 排序的主键列。"""
    items = []
    for row in rows or []:
        name = row.get("Column_name") or row.get("column_name")
        seq = row.get("Seq_in_index") or row.get("seq_in_index") or 0
        if name:
            items.append((int(seq), name))
    items.sort(key=lambda x: x[0])
    return [name for _, name in items]


# ---------------------------------------------------------------- 单表同步

async def _sync_table(src, tgt, table: str, batch_size: int) -> dict:
    stats = {"read": 0, "written": 0, "skipped": 0, "error": ""}
    quoted = _quote_table(table)

    async with src.cursor(aiomysql.DictCursor) as cur:
        await cur.execute(f"SHOW COLUMNS FROM {quoted}")
        columns = _columns_of(await cur.fetchall())
        await cur.execute(f"SHOW KEYS FROM {quoted} WHERE Key_name = 'PRIMARY'")
        pk_columns = _pk_of(await cur.fetchall())

    if not columns:
        stats["error"] = f"表 {table} 不存在或无可同步列"
        return stats
    if not pk_columns:
        stats["error"] = f"表 {table} 无主键，已跳过（不做无主键同步）"
        return stats

    try:
        upsert_sql = build_upsert_sql(table, columns, pk_columns)
    except ValueError as exc:
        stats["error"] = str(exc)
        return stats

    col_sql = ", ".join(_quote(c) for c in columns)
    order_sql = ", ".join(_quote(c) for c in pk_columns)
    select_sql = (
        f"SELECT {col_sql} FROM {quoted} ORDER BY {order_sql} LIMIT %s OFFSET %s"
    )

    offset = 0
    while True:
        async with src.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(select_sql, (batch_size, offset))
            rows = await cur.fetchall()
        if not rows:
            break

        values = [tuple(row[c] for c in columns) for row in rows]
        try:
            async with tgt.cursor() as cur:
                await cur.executemany(upsert_sql, values)
            await tgt.commit()
        except Exception:
            await tgt.rollback()
            raise

        stats["read"] += len(rows)
        stats["written"] += len(values)
        offset += len(rows)
        if len(rows) < batch_size:
            break
    return stats


# ---------------------------------------------------------------- 任务执行

async def run_task(task_id: int, batch_size: int = 500) -> dict:
    """执行一次同步任务。

    返回 `{"status": "success|failed", "tables": {table: {read,written,skipped,error}}, "error": str}`。
    task.status / last_run_at / last_result 同步落库；任何异常都记为 failed。
    """
    try:
        batch_size = max(1, min(int(batch_size or 500), _MAX_BATCH))
    except (TypeError, ValueError):
        batch_size = 500

    task = await _load_task(int(task_id))
    if task is None:
        return {"status": "failed", "tables": {}, "error": f"同步任务不存在: {task_id}"}

    started = datetime.now()
    await _save_task(task_id, status="running", last_run_at=started, last_result="")

    tables_stats: dict[str, dict] = {}
    overall_error = ""
    src_conn = tgt_conn = None
    try:
        src_cfg, tgt_cfg = task.source, task.target
        if src_cfg is None or tgt_cfg is None:
            raise ValueError("同步任务的源库或目标库连接不存在")
        if not _is_mysql(src_cfg.db_type) or not _is_mysql(tgt_cfg.db_type):
            raise ValueError(
                f"仅支持 MySQL 系：source={src_cfg.db_type}, target={tgt_cfg.db_type}"
            )

        tables = parse_tables(task.tables)
        if not tables:
            overall_error = ""
            status = "success"
            await _save_task(
                task_id,
                status=status,
                last_run_at=started,
                last_result=json.dumps(
                    {"status": status, "tables": {}, "error": "表清单为空，未同步任何表"},
                    ensure_ascii=False,
                ),
            )
            return {"status": status, "tables": {}, "error": "表清单为空，未同步任何表"}

        src_conn = await _connect(src_cfg, readonly=True, autocommit=True)
        tgt_conn = await _connect(tgt_cfg, readonly=False, autocommit=False)

        for table in tables:
            try:
                tables_stats[table] = await _sync_table(
                    src_conn, tgt_conn, table, batch_size
                )
            except Exception as exc:  # 单表失败不影响其它表
                logger.warning("db_sync 表 %s 同步失败: %s", table, exc)
                tables_stats[table] = {
                    "read": 0, "written": 0, "skipped": 0, "error": str(exc)[:_MAX_ERROR_LEN],
                }

        errors = [
            f"{t}: {s['error']}" for t, s in tables_stats.items() if s.get("error")
        ]
        status = "failed" if errors else "success"
        overall_error = "; ".join(errors)[:_MAX_ERROR_LEN]
        result = {"status": status, "tables": tables_stats, "error": overall_error}
        await _save_task(
            task_id,
            status=status,
            last_run_at=datetime.now(),
            last_result=json.dumps(result, ensure_ascii=False, default=str),
        )
        return result
    except Exception as exc:
        logger.exception("db_sync 任务 %s 执行失败", task_id)
        overall_error = str(exc)[:_MAX_ERROR_LEN]
        result = {"status": "failed", "tables": tables_stats, "error": overall_error}
        try:
            await _save_task(
                task_id,
                status="failed",
                last_run_at=datetime.now(),
                last_result=json.dumps(result, ensure_ascii=False, default=str),
            )
        except Exception:  # 落库失败也不能再抛，避免掩盖原始错误
            logger.exception("db_sync 任务 %s 状态落库失败", task_id)
        return result
    finally:
        for conn in (src_conn, tgt_conn):
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
