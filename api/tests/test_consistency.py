# -*- coding: utf-8 -*-
"""A4 幂等/Outbox 纯逻辑单测（离线可跑）。"""
import os
import sys
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.idempotency_service import classify, normalize_key  # noqa: E402
from app.services.outbox_service import backoff_seconds, serializer  # noqa: E402

NOW = datetime(2026, 12, 6, 12, 0, 0)


def _row(status, expires_at=None):
    return SimpleNamespace(status=status, expires_at=expires_at)


class TestIdempotencyClassify(unittest.TestCase):
    def test_new(self):
        self.assertEqual(classify(None, NOW), "new")

    def test_replay_done(self):
        self.assertEqual(classify(_row("done"), NOW), "replay")

    def test_in_progress(self):
        self.assertEqual(classify(_row("pending", NOW + timedelta(minutes=1)), NOW), "in_progress")
        self.assertEqual(classify(_row("pending", None), NOW), "in_progress")

    def test_expired_claimable(self):
        self.assertEqual(classify(_row("pending", NOW - timedelta(seconds=1)), NOW), "claimable")

    def test_failed_claimable(self):
        self.assertEqual(classify(_row("failed", NOW + timedelta(hours=1)), NOW), "claimable")


class TestNormalizeKey(unittest.TestCase):
    def test_blank(self):
        self.assertIsNone(normalize_key("  "))
        self.assertIsNone(normalize_key(None))

    def test_trim_and_limit(self):
        self.assertEqual(normalize_key(" abc "), "abc")
        self.assertEqual(len(normalize_key("x" * 300)), 128)


class TestOutboxHelpers(unittest.TestCase):
    def test_backoff(self):
        self.assertEqual(backoff_seconds(0), 5)
        self.assertEqual(backoff_seconds(1), 10)
        self.assertEqual(backoff_seconds(3), 40)
        self.assertEqual(backoff_seconds(20), 300)

    def test_serializer(self):
        self.assertEqual(serializer("raw"), "raw")
        self.assertEqual(serializer({"a": 1}), '{"a": 1}')


if __name__ == "__main__":
    unittest.main()
