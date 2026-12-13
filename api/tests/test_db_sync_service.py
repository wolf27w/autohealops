# -*- coding: utf-8 -*-
"""R17 数据库同步服务单测（MySQL → MySQL 单向，源库优先）。

覆盖：
- parse_tables：JSON/列表解析、去重保序、非法输入
- build_upsert_sql：反引号转义、主键不参与 UPDATE、异常分支
- run_task：用假连接跑通分批 upsert、无主键跳过、非 MySQL 拒绝

不连真实数据库。

运行：cd api && ./.venv/bin/python -m unittest tests.test_db_sync_service -v
"""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.services import db_sync_service as svc


class TestParseTables(unittest.TestCase):
    def test_json_string(self):
        self.assertEqual(
            svc.parse_tables('["db1.users", "orders"]'),
            ["db1.users", "orders"],
        )

    def test_list_input_dedup_keeps_order(self):
        self.assertEqual(
            svc.parse_tables(["b", "a", "b", " db.t "]),
            ["b", "a", "db.t"],
        )

    def test_empty_values(self):
        self.assertEqual(svc.parse_tables(None), [])
        self.assertEqual(svc.parse_tables(""), [])
        self.assertEqual(svc.parse_tables("   "), [])
        self.assertEqual(svc.parse_tables("[]"), [])

    def test_invalid_json_raises(self):
        with self.assertRaises(ValueError):
            svc.parse_tables('["a",')

    def test_invalid_names_raise(self):
        for raw in (
            '["a.b.c"]',
            '["bad-name"]',
            '[""]',
            '["a..b"]',
            '["a b"]',
            '[123]',
            '"a"',  # JSON 字符串但不是数组
        ):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                svc.parse_tables(raw)


class TestBuildUpsertSql(unittest.TestCase):
    def test_basic(self):
        sql = svc.build_upsert_sql("db.users", ["id", "name"], ["id"])
        self.assertEqual(
            sql,
            "INSERT INTO `db`.`users` (`id`, `name`) VALUES (%s, %s) "
            "ON DUPLICATE KEY UPDATE `name`=VALUES(`name`)",
        )

    def test_composite_pk_excluded_from_update(self):
        sql = svc.build_upsert_sql("t", ["a", "b", "c"], ["a", "b"])
        self.assertNotIn("`a`=VALUES(`a`)", sql)
        self.assertNotIn("`b`=VALUES(`b`)", sql)
        self.assertIn("`c`=VALUES(`c`)", sql)

    def test_backtick_escaping(self):
        sql = svc.build_upsert_sql("we`ird", ["co`l", "v"], ["co`l"])
        self.assertIn("`we``ird`", sql)
        self.assertIn("`co``l`", sql)
        self.assertIn("`v`=VALUES(`v`)", sql)

    def test_no_non_pk_column_raises(self):
        with self.assertRaises(ValueError):
            svc.build_upsert_sql("t", ["id"], ["id"])

    def test_empty_inputs_raise(self):
        with self.assertRaises(ValueError):
            svc.build_upsert_sql("t", [], [])
        with self.assertRaises(ValueError):
            svc.build_upsert_sql("", ["a"], [])


# ---------------------------------------------------------------- run_task 假连接

class FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self._rows = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, sql, args=None):
        self._rows = self.conn.handle(sql, args)

    async def executemany(self, sql, seq):
        self.conn.writes.append((sql, list(seq)))
        self.conn.written_rows += len(seq)

    async def fetchall(self):
        return self._rows


class FakeConn:
    """模拟 aiomysql 连接：按 SQL 前缀返回预设结果。"""

    def __init__(self, columns=None, pk=None, rows=None):
        self.columns = columns or []
        self.pk = pk or []
        self.rows = rows or []
        self.writes = []
        self.written_rows = 0
        self.commits = 0
        self.closed = False

    def cursor(self, *args, **kwargs):
        return FakeCursor(self)

    def handle(self, sql, args):
        if sql.startswith("SHOW COLUMNS"):
            return [{"Field": c, "Extra": ""} for c in self.columns]
        if sql.startswith("SHOW KEYS"):
            return [
                {"Column_name": c, "Seq_in_index": i + 1} for i, c in enumerate(self.pk)
            ]
        if sql.startswith("SELECT"):
            limit, offset = args
            return self.rows[offset: offset + limit]
        return []

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        pass

    def close(self):
        self.closed = True


def _cfg(db_type="mysql"):
    return SimpleNamespace(
        id=1, name="c", db_type=db_type, host="127.0.0.1", port=3306,
        database="demo", username="u", password_encrypted="x",
        readonly_username="", readonly_password_encrypted="",
    )


class TestRunTask(unittest.IsolatedAsyncioTestCase):
    async def _run(self, tables, src, tgt, source_type="mysql", target_type="mysql"):
        task = SimpleNamespace(
            id=7, name="t", tables=tables,
            source=_cfg(source_type), target=_cfg(target_type),
        )
        saved = AsyncMock()
        with patch.object(svc, "_load_task", AsyncMock(return_value=task)), \
             patch.object(svc, "_save_task", saved), \
             patch.object(svc, "_connect", AsyncMock(side_effect=[src, tgt])):
            result = await svc.run_task(7, batch_size=2)
        return result, saved

    async def test_batched_upsert_and_status(self):
        src = FakeConn(columns=["id", "name"], pk=["id"], rows=[
            {"id": 1, "name": "a"},
            {"id": 2, "name": "b"},
            {"id": 3, "name": "c"},
        ])
        tgt = FakeConn()
        result, saved = await self._run('["db.t1"]', src, tgt)

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["tables"]["db.t1"]["read"], 3)
        self.assertEqual(result["tables"]["db.t1"]["written"], 3)
        # batch_size=2 → 两批（2 + 1）
        self.assertEqual(len(tgt.writes), 2)
        self.assertEqual(tgt.commits, 2)
        self.assertIn("ON DUPLICATE KEY UPDATE `name`=VALUES(`name`)", tgt.writes[0][0])
        self.assertEqual(saved.await_args_list[0].kwargs["status"], "running")
        self.assertEqual(saved.await_args_list[-1].kwargs["status"], "success")
        self.assertTrue(src.closed and tgt.closed)

    async def test_table_without_pk_skipped(self):
        src = FakeConn(columns=["id", "v"], pk=[], rows=[{"id": 1, "v": "x"}])
        tgt = FakeConn()
        result, saved = await self._run('["nopk"]', src, tgt)

        self.assertEqual(result["status"], "failed")
        self.assertIn("主键", result["tables"]["nopk"]["error"])
        self.assertEqual(tgt.writes, [])
        self.assertEqual(saved.await_args_list[-1].kwargs["status"], "failed")

    async def test_non_mysql_rejected(self):
        src, tgt = FakeConn(), FakeConn()
        result, saved = await self._run('["t1"]', src, tgt, target_type="pg")

        self.assertEqual(result["status"], "failed")
        self.assertIn("MySQL", result["error"])
        self.assertEqual(tgt.writes, [])
        last = saved.await_args_list[-1].kwargs
        self.assertEqual(last["status"], "failed")
        payload = json.loads(last["last_result"])
        self.assertEqual(payload["status"], "failed")

    async def test_per_table_error_does_not_stop_others(self):
        bad = FakeConn(columns=["id"], pk=[])
        src = FakeConn(columns=["id", "v"], pk=["id"], rows=[{"id": 1, "v": "a"}])

        # 第一个表用 bad（无主键），第二个表用正常连接：按调用顺序返回
        task = SimpleNamespace(
            id=7, name="t", tables='["bad", "good"]',
            source=_cfg(), target=_cfg(),
        )
        saved = AsyncMock()

        class SrcRouter(FakeConn):
            def __init__(self):
                super().__init__()
                self.calls = 0

            def handle(self, sql, args):
                if sql.startswith("SHOW COLUMNS") and "`bad`" in sql:
                    return [{"Field": "id", "Extra": ""}]
                if sql.startswith("SHOW KEYS") and "`bad`" in sql:
                    return []
                return src.handle(sql, args)

        with patch.object(svc, "_load_task", AsyncMock(return_value=task)), \
             patch.object(svc, "_save_task", saved), \
             patch.object(svc, "_connect", AsyncMock(side_effect=[SrcRouter(), FakeConn()])):
            result = await svc.run_task(7, batch_size=10)

        self.assertEqual(result["status"], "failed")
        self.assertIn("主键", result["tables"]["bad"]["error"])
        self.assertEqual(result["tables"]["good"]["written"], 1)


if __name__ == "__main__":
    unittest.main()
