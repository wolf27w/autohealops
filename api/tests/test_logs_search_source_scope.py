# -*- coding: utf-8 -*-
"""A4：日志查询默认源边界（非 admin 不得回退到 is_default / 全局 ES）

非 admin 只传 cluster_id 时，必须收敛到该集群绑定的日志源；查不到直接 403。
admin 路径不变（仍可走默认/全局源）。

运行：cd api && ./.venv/bin/python -m unittest tests.test_logs_search_source_scope -v
"""
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.api.logs import search_logs  # noqa: E402


class _FakeResult:
    def __init__(self, src):
        self._src = src

    def scalars(self):
        return self

    def first(self):
        return self._src


class _FakeSession:
    """async_session() 替身：execute() 返回集群绑定源；get() 返回按 id 的源。"""

    def __init__(self, cluster_src=None, by_id=None):
        self._cluster_src = cluster_src
        self._by_id = by_id or {}

    async def execute(self, _stmt):
        return _FakeResult(self._cluster_src)

    async def get(self, _model, pk):
        return self._by_id.get(int(pk))

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


def _user(role: str):
    return SimpleNamespace(id=1, role=role, username=role)


def _src(src_id: int, cluster_id):
    return SimpleNamespace(id=src_id, cluster_id=cluster_id, enabled=True, is_default=False)


class LogsSearchSourceScopeTest(unittest.IsolatedAsyncioTestCase):
    async def _call(self, **kwargs):
        session = kwargs.pop("_session")
        perm = kwargs.pop("_perm", True)
        with patch("app.api.logs.async_session", lambda: session), \
                patch("app.api.logs.check_cluster_permission", AsyncMock(return_value=perm)), \
                patch("app.api.logs.es_client.search_logs_result",
                      AsyncMock(return_value={"logs": "a\nb", "error": "", "source": "src:7"})) as mocked:
            req = {"cluster_name": "", "namespace": "default", "pod": "p", "tail": 10,
                   "cluster_id": None, "log_source_id": None, "index": ""}
            req.update(kwargs)
            user = req.pop("user")
            res = await search_logs(**req, user=user)
        return res, mocked

    async def test_non_admin_cluster_id_uses_cluster_bound_source(self):
        """非 admin 只传 cluster_id → 用该集群绑定源（id=7），不回退默认/全局。"""
        session = _FakeSession(cluster_src=_src(7, 3))
        res, mocked = await self._call(user=_user("viewer"), cluster_id=3, _session=session)
        self.assertEqual(res["code"], 200)
        self.assertEqual(mocked.await_args.kwargs["log_source_id"], 7)

    async def test_non_admin_cluster_id_without_source_denied(self):
        """非 admin 只传 cluster_id 但集群无绑定源 → 403，且不发起 ES 查询。"""
        session = _FakeSession(cluster_src=None)
        res, mocked = await self._call(user=_user("viewer"), cluster_id=3, _session=session)
        self.assertEqual(res["code"], 403)
        self.assertEqual(res["message"], "请指定日志源")
        mocked.assert_not_called()

    async def test_non_admin_without_cluster_or_source_denied(self):
        """两者都不传 → 保持原 403。"""
        res, mocked = await self._call(user=_user("viewer"), _session=_FakeSession())
        self.assertEqual(res["code"], 403)
        mocked.assert_not_called()

    async def test_admin_still_falls_back_to_default_source(self):
        """admin 不传参数 → 仍走默认/全局源（log_source_id=None），行为不变。"""
        res, mocked = await self._call(user=_user("admin"), _session=_FakeSession())
        self.assertEqual(res["code"], 200)
        self.assertIsNone(mocked.await_args.kwargs["log_source_id"])

    async def test_non_admin_cross_cluster_source_denied(self):
        """非 admin 显式指定别集群日志源 → 403（既有收敛逻辑回归）。"""
        session = _FakeSession(by_id={9: _src(9, 4)})
        res, mocked = await self._call(user=_user("viewer"), cluster_id=3, log_source_id=9,
                                       _session=session)
        self.assertEqual(res["code"], 403)
        mocked.assert_not_called()


if __name__ == "__main__":
    unittest.main()
