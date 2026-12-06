# -*- coding: utf-8 -*-
"""A5 LLM 脱敏单测（离线可跑）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.redaction import redact, redact_prompts  # noqa: E402


class TestRedact(unittest.TestCase):
    def test_password_kv(self):
        out = redact("db password=Hunter2 host=10.0.0.1")
        self.assertNotIn("Hunter2", out)
        self.assertIn("password=***", out)
        self.assertIn("10.0.0.1", out)

    def test_env_upper(self):
        out = redact("MYSQL_PASSWORD=abc123 and API_KEY=xyz")
        self.assertNotIn("abc123", out)
        self.assertNotIn("xyz", out)

    def test_bearer(self):
        out = redact("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig")
        self.assertNotIn("eyJhbGciOiJIUzI1NiJ9", out)
        self.assertIn("Bearer ***", out)

    def test_uri_credentials(self):
        out = redact("mysql://root:Pa55w0rd@192.168.6.99:3306/app")
        self.assertNotIn("Pa55w0rd", out)
        self.assertIn("root:***@192.168.6.99", out)

    def test_private_key(self):
        text = ("-----BEGIN RSA PRIVATE KEY-----\nMIIEow...\n"
                "-----END RSA PRIVATE KEY-----")
        out = redact(text)
        self.assertNotIn("MIIEow", out)
        self.assertIn("***", out)

    def test_kubeconfig_data(self):
        out = redact("client-key-data: TUlJRXZ...\nserver: https://1.2.3.4:6443")
        self.assertNotIn("TUlJRXZ", out)
        self.assertIn("https://1.2.3.4:6443", out)

    def test_keep_diagnostic_fields(self):
        text = "pod web-7d9f OOMKilled namespace=prod restart=5"
        self.assertEqual(redact(text), text)

    def test_none(self):
        self.assertEqual(redact(None), "")

    def test_prompts(self):
        s, u = redact_prompts("token=abc", "password=def reasons")
        self.assertNotIn("abc", s)
        self.assertNotIn("def", u)


if __name__ == "__main__":
    unittest.main()
