# -*- coding: utf-8 -*-
"""P1/P2 Agent 协议与护栏单测（离线可跑，使用进程内计数）。"""
import os
import sys
import asyncio
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import agent_protocol as ap  # noqa: E402


async def _no_redis_incr(key, amount):
    return None


async def _mem_counter(key):
    return ap._mem_get(key)


async def _mem_set_once(key, value):
    existing = ap._mem_get(key)
    if existing:
        return existing
    ap._mem_set(key, value)
    return value


class _Base(unittest.TestCase):
    def setUp(self):
        ap.reset_memory_store()
        self.patches = [
            patch.object(ap, "_redis_incr", _no_redis_incr),
            patch.object(ap, "_get_counter", _mem_counter),
            patch.object(ap, "_set_once", _mem_set_once),
        ]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)


class TestValidateCall(unittest.TestCase):
    def _call(self, **kw):
        base = dict(run_id=1, from_agent="lead", to_agent="metric", intent="collect", payload={})
        base.update(kw)
        return ap.AgentCall(**base)

    def test_valid(self):
        self.assertIsNone(ap.validate_call(self._call()))

    def test_missing_fields(self):
        self.assertIsNotNone(ap.validate_call(self._call(run_id=0)))
        self.assertIsNotNone(ap.validate_call(self._call(from_agent="")))
        self.assertIsNotNone(ap.validate_call(self._call(to_agent="")))
        self.assertIsNotNone(ap.validate_call(self._call(intent="")))

    def test_depth_limit(self):
        self.assertIsNotNone(ap.validate_call(self._call(depth=3)))
        self.assertIsNone(ap.validate_call(self._call(depth=2)))

    def test_payload_type(self):
        self.assertIsNotNone(ap.validate_call(self._call(payload=["x"])))


class TestBudget(_Base):
    def test_call_limit(self):
        for _ in range(ap.max_calls()):
            self.assertTrue(asyncio.run(ap.consume_call(1)))
        with self.assertRaises(ap.AgentBudgetExceeded) as ctx:
            asyncio.run(ap.consume_call(1))
        self.assertEqual(ctx.exception.limit, "calls")

    def test_depth_rejected(self):
        with self.assertRaises(ap.AgentBudgetExceeded) as ctx:
            asyncio.run(ap.consume_call(2, depth=3))
        self.assertEqual(ctx.exception.limit, "depth")

    def test_time_limit(self):
        asyncio.run(ap.consume_call(3, now=1000.0))
        with self.assertRaises(ap.AgentBudgetExceeded) as ctx:
            asyncio.run(ap.consume_call(3, now=1000.0 + ap.max_seconds() + 1))
        self.assertEqual(ctx.exception.limit, "seconds")

    def test_token_limit(self):
        asyncio.run(ap.consume_tokens(4, ap.max_tokens() - 1000))
        with self.assertRaises(ap.AgentBudgetExceeded) as ctx:
            asyncio.run(ap.consume_tokens(4, 2000))
        self.assertEqual(ctx.exception.limit, "tokens")

    def test_runs_isolated(self):
        for _ in range(ap.max_calls()):
            asyncio.run(ap.consume_call(10))
        self.assertTrue(asyncio.run(ap.consume_call(11)))


if __name__ == "__main__":
    unittest.main()
