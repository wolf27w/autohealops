# -*- coding: utf-8 -*-
"""P3/P4：证据去重与收敛判定纯逻辑单测。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import convergence_service as conv  # noqa: E402
from app.services.evidence_service import compute_dedup_key  # noqa: E402


class TestDedupKey(unittest.TestCase):
    def test_stable(self):
        a = compute_dedup_key("run:1", "metric", "prometheus", {"q": "cpu"}, {"pod": "x"})
        b = compute_dedup_key("run:1", "metric", "prometheus", {"q": "cpu"}, {"pod": "x"})
        self.assertEqual(a, b)

    def test_differs_by_incident(self):
        a = compute_dedup_key("run:1", "metric", "prometheus", {"q": "cpu"})
        b = compute_dedup_key("run:2", "metric", "prometheus", {"q": "cpu"})
        self.assertNotEqual(a, b)

    def test_differs_by_query(self):
        a = compute_dedup_key("run:1", "metric", "prometheus", {"q": "cpu"})
        b = compute_dedup_key("run:1", "metric", "prometheus", {"q": "memory"})
        self.assertNotEqual(a, b)


class TestClassify(unittest.TestCase):
    def test_slow_sql(self):
        self.assertEqual(conv.classify_dimension({"query_text": "慢查询 top10 explain"}), "slow_sql")

    def test_lock(self):
        self.assertEqual(conv.classify_dimension({"result_summary": "InnoDB 死锁等待"}), "lock")

    def test_log(self):
        self.assertEqual(conv.classify_dimension({"agent": "log", "result_summary": "异常栈"}), "log")

    def test_event(self):
        self.assertEqual(conv.classify_dimension({"source": "k8s", "query_text": "event BackOff"}), "event")

    def test_metric(self):
        self.assertEqual(conv.classify_dimension({"source": "prometheus", "query_text": "cpu 使用率"}), "metric")

    def test_to_dict_query_key(self):
        # 回归：to_dict 返回字段是 query（不是 query_text）
        self.assertEqual(conv.classify_dimension({"query": "event BackOff"}), "event")
        self.assertEqual(conv.classify_dimension({"query": "deployment yaml spec"}), "spec")

    def test_other(self):
        self.assertEqual(conv.classify_dimension({"source": "x", "query_text": "???"}), "other")


class TestAssess(unittest.TestCase):
    def _f(self, text, conf=0.8):
        return {"source": "x", "agent": "app", "query_text": text, "confidence": conf}

    def test_insufficient(self):
        r = conv.assess([self._f("cpu 指标")], "k8s")
        self.assertFalse(r["sufficient"])
        self.assertIn("log", r["missing"])
        self.assertTrue(r["recommendations"])

    def test_sufficient(self):
        items = [
            self._f("cpu 指标", 0.9),
            self._f("日志 异常栈", 0.8),
            self._f("K8s event BackOff", 0.9),
            self._f("deployment yaml spec", 0.85),
        ]
        r = conv.assess(items, "k8s")
        self.assertTrue(r["sufficient"], r)
        self.assertEqual(r["missing"], [])
        self.assertGreaterEqual(r["score"], 80)

    def test_db_dims(self):
        r = conv.assess([self._f("慢查询 explain")], "db")
        self.assertIn("lock", r["missing"])
        self.assertIn("config", r["missing"])

    def test_threshold_override(self):
        items = [self._f("cpu 指标", 0.9)]
        self.assertTrue(conv.assess(items, "k8s", threshold=30)["sufficient"])
        self.assertFalse(conv.assess(items, "k8s", threshold=95)["sufficient"])


if __name__ == "__main__":
    unittest.main()
