# -*- coding: utf-8 -*-
"""Run 级鉴权单测（C-1 越权修复）。

覆盖 `_deny_run_access`：admin / 创建人 / 集群授权 / 项目成员 / 全部拒绝。
"""
import os
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.api import runs  # noqa: E402


class FakeUser:
    def __init__(self, uid=2, role="viewer"):
        self.id = uid
        self.role = role
        self.username = f"u{uid}"


def run_dict(**kw):
    base = {
        "id": 10,
        "created_by": 1,
        "project_id": None,
        "target": {"cluster_id": 5, "namespace": "prod", "name": "web-1"},
    }
    base.update(kw)
    return base


class TestDenyRunAccess(unittest.IsolatedAsyncioTestCase):
    async def test_admin_always_allowed(self):
        with patch.object(runs, "check_cluster_permission", AsyncMock(return_value=False)):
            self.assertIsNone(await runs._deny_run_access(FakeUser(role="admin"), run_dict()))

    async def test_creator_allowed(self):
        with patch.object(runs, "check_cluster_permission", AsyncMock(return_value=False)):
            self.assertIsNone(await runs._deny_run_access(FakeUser(uid=1), run_dict()))

    async def test_cluster_denied(self):
        with patch.object(runs, "check_cluster_permission", AsyncMock(return_value=False)):
            denied = await runs._deny_run_access(FakeUser(uid=9), run_dict())
        self.assertEqual(denied["code"], 403)

    async def test_cluster_allowed(self):
        with patch.object(runs, "check_cluster_permission", AsyncMock(return_value=True)):
            self.assertIsNone(await runs._deny_run_access(FakeUser(uid=9), run_dict()))

    async def test_cluster_check_uses_target_ns(self):
        fake = AsyncMock(return_value=True)
        with patch.object(runs, "check_cluster_permission", fake):
            await runs._deny_run_access(FakeUser(uid=9), run_dict())
        args = fake.await_args
        self.assertEqual(args.args[1], 5)
        self.assertEqual(args.args[2], "prod")
        self.assertEqual(args.args[3], "read")
        self.assertFalse(args.kwargs["allow_any_namespace"])

    async def test_no_cluster_but_project_member(self):
        with patch.object(runs, "get_project_role", AsyncMock(return_value="read")):
            self.assertIsNone(await runs._deny_run_access(
                FakeUser(uid=9), run_dict(target={}, project_id=3)))

    async def test_no_cluster_not_project_member(self):
        with patch.object(runs, "get_project_role", AsyncMock(return_value=None)):
            denied = await runs._deny_run_access(FakeUser(uid=9), run_dict(target={}, project_id=3))
        self.assertEqual(denied["code"], 403)

    async def test_no_cluster_no_project_denied(self):
        denied = await runs._deny_run_access(FakeUser(uid=9), run_dict(target={}, project_id=None))
        self.assertEqual(denied["code"], 403)

    async def test_bad_target_type_denied(self):
        denied = await runs._deny_run_access(FakeUser(uid=9), run_dict(target="not-a-dict", project_id=None))
        self.assertEqual(denied["code"], 403)


if __name__ == "__main__":
    unittest.main()
