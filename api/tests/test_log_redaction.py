# -*- coding: utf-8 -*-
"""日志脱敏单测（2026-12-11）。"""
import logging
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.logging import redact  # noqa: E402


class TestRedact(unittest.TestCase):
    def test_feishu_ws_url(self):
        """真实踩到的飞书长连接日志：access_key / ticket 必须打码。"""
        line = (
            "[Lark] connected to wss://msg-frontier.feishu.cn/ws/v2?fpid=493&aid=552564"
            "&device_id=7717988464781053169&access_key=df31f93ef94b6119615da333a9b821eb"
            "&service_id=33554678&ticket=c845cf88-2ccf-428d-9873-20e5c4aa63d4 [conn_id=77]"
        )
        out = redact(line)
        self.assertNotIn("df31f93ef94b6119615da333a9b821eb", out)
        self.assertNotIn("c845cf88", out)
        self.assertIn("access_key=***", out)
        self.assertIn("ticket=***", out)
        # 非敏感参数保持原样
        self.assertIn("service_id=33554678", out)
        self.assertIn("fpid=493", out)

    def test_kv_variants(self):
        self.assertEqual(redact("password=abc123"), "password=***")
        self.assertEqual(redact("pwd: hunter2"), "pwd: ***")
        self.assertEqual(redact("TOKEN=abcdef"), "TOKEN=***")
        # 相似字段不应误伤
        self.assertEqual(redact("ticket_id=123"), "ticket_id=123")
        self.assertEqual(redact("token_count=8"), "token_count=8")

    def test_json_body(self):
        out = redact('{"api_key": "sk-abcdef123456", "model": "x"}')
        self.assertIn('"api_key": "***"', out)
        self.assertIn('"model": "x"', out)

    def test_bearer(self):
        out = redact("Authorization: Bearer abcdefghijklmnop123456")
        self.assertNotIn("abcdefghijklmnop123456", out)

    def test_url_credentials(self):
        out = redact("connect mysql://root:toor@192.168.6.99:3306/db")
        self.assertEqual(out, "connect mysql://***:***@192.168.6.99:3306/db")

    def test_internal_header(self):
        out = redact("X-Internal-Token: 0123456789abcdef")
        self.assertNotIn("0123456789abcdef", out)

    def test_empty(self):
        self.assertEqual(redact(""), "")


class TestFactoryInstalled(unittest.TestCase):
    def test_log_record_redacted(self):
        logger = logging.getLogger("test.redaction")
        logger.setLevel(logging.INFO)
        devnull = open(os.devnull, "w")  # noqa: SIM115
        handler = logging.StreamHandler(devnull)
        logger.addHandler(handler)
        try:
            record = logger.makeRecord(
                logger.name, logging.INFO, __file__, 0,
                "token=%s", ("secret-value-123",), None,
            )
            self.assertNotIn("secret-value-123", record.getMessage())
            self.assertIn("***", record.getMessage())
        finally:
            logger.removeHandler(handler)
            devnull.close()


if __name__ == "__main__":
    unittest.main()
