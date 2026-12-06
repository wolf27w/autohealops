# -*- coding: utf-8 -*-
"""D2 Evidence Bus 纯逻辑单测（离线可跑）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.evidence_service import _confidence, mask_sensitive  # noqa: E402


class TestMask(unittest.TestCase):
    def test_password(self):
        out = mask_sensitive("connect password=hunter2 host=db")
        self.assertNotIn("hunter2", out)
        self.assertIn("password=***", out)

    def test_token_and_apikey(self):
        out = mask_sensitive("token: abc123 api_key=xyz")
        self.assertNotIn("abc123", out)
        self.assertNotIn("xyz", out)

    def test_bearer(self):
        out = mask_sensitive("Authorization: Bearer eyJhbGciOi.abc.def")
        self.assertNotIn("eyJhbGciOi", out)
        self.assertIn("Bearer ***", out)

    def test_truncate(self):
        self.assertEqual(len(mask_sensitive("x" * 100, limit=10)), 10)

    def test_none(self):
        self.assertIsNone(mask_sensitive(None))


class TestConfidence(unittest.TestCase):
    def test_clamp(self):
        self.assertEqual(_confidence(1.5), 1.0)
        self.assertEqual(_confidence(-1), 0.0)
        self.assertEqual(_confidence("bad"), 0.0)
        self.assertAlmostEqual(_confidence("0.85"), 0.85)


if __name__ == "__main__":
    unittest.main()
