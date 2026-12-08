# -*- coding: utf-8 -*-
"""B-5 DB 双账号按环境分流纯逻辑单测。"""
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import db_access_service as svc  # noqa: E402


def _conn(**kw):
    base = dict(env_tag="prod", username="writer", password_encrypted="x",
                readonly_username="reader", readonly_password_encrypted="y")
    base.update(kw)
    return SimpleNamespace(**base)


class TestEnv(unittest.TestCase):
    def test_prod_tokens(self):
        for v in ("prod", "PROD", "production", "生产", "线上"):
            self.assertTrue(svc.is_production(v), v)
        for v in ("test", "uat", "", None):
            self.assertFalse(svc.is_production(v), v)


class TestCredentials(unittest.TestCase):
    def test_prod_both_ok(self):
        self.assertIsNone(svc.validate_credentials(_conn()))

    def test_prod_missing_collector(self):
        err = svc.validate_credentials(_conn(readonly_username="", readonly_password_encrypted=""))
        self.assertIn("采集账号", err)

    def test_prod_missing_executor(self):
        err = svc.validate_credentials(_conn(username="", password_encrypted=""))
        self.assertIn("执行账号", err)

    def test_prod_same_user(self):
        err = svc.validate_credentials(_conn(readonly_username="writer"))
        self.assertIn("不能是同一个", err)

    def test_test_single_account_ok(self):
        c = _conn(env_tag="test", readonly_username="", readonly_password_encrypted="")
        self.assertIsNone(svc.validate_credentials(c))

    def test_no_credentials(self):
        c = _conn(env_tag="test", username="", password_encrypted="",
                  readonly_username="", readonly_password_encrypted="")
        self.assertIn("至少", svc.validate_credentials(c))


class TestWriteAllowed(unittest.TestCase):
    def test_prod_missing_executor_blocked(self):
        c = _conn(username="", password_encrypted="")
        self.assertIn("未配置执行账号", svc.validate_write_allowed(c))

    def test_prod_missing_collector_blocked(self):
        c = _conn(readonly_username="", readonly_password_encrypted="")
        self.assertIn("采集账号", svc.validate_write_allowed(c))

    def test_prod_ok(self):
        self.assertIsNone(svc.validate_write_allowed(_conn()))

    def test_test_fallback_allowed(self):
        c = _conn(env_tag="test", username="", password_encrypted="")
        self.assertIsNone(svc.validate_write_allowed(c))
        self.assertTrue(svc.execution_uses_fallback(c))

    def test_test_readwrite_mode(self):
        c = _conn(env_tag="test")
        self.assertFalse(svc.execution_uses_fallback(c))
        self.assertEqual(svc.describe(c)["execution_mode"], "readwrite")

    def test_describe_prod(self):
        d = svc.describe(_conn())
        self.assertTrue(d["is_production"])
        self.assertTrue(d["write_allowed"])
        self.assertEqual(d["execution_mode"], "separated")


if __name__ == "__main__":
    unittest.main()
