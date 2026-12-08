# -*- coding: utf-8 -*-
"""D4 深度报告纯逻辑单测。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import diagnosis_report_service as svc  # noqa: E402


class TestRollback(unittest.TestCase):
    def test_k8s_deployment(self):
        tips = svc.rollback_advice("k8s", {"namespace": "prod", "name": "api", "kind": "deployment"})
        self.assertTrue(any("rollout undo" in t for t in tips))

    def test_k8s_pod(self):
        tips = svc.rollback_advice("k8s", {"namespace": "prod", "name": "api-1", "kind": "pod"})
        self.assertTrue(any("delete pod" in t for t in tips))

    def test_db(self):
        tips = svc.rollback_advice("db", {})
        self.assertTrue(any("回滚 SQL" in t for t in tips))

    def test_unknown(self):
        self.assertTrue(svc.rollback_advice("weird", {}))


class TestMarkdown(unittest.TestCase):
    def test_render(self):
        md = svc.render_markdown({
            "run_id": 1, "title": "t", "resource_type": "k8s", "object_name": "prod/api",
            "status": "resolved", "root_cause": "OOM", "confidence": 0.9,
            "evidence": [{"agent": "app", "source": "k8s", "summary": "restart 3"}],
            "timeline": [{"seq": 1, "agent": "lead", "action": "collect", "status": "done", "duration_ms": 12}],
            "gaps": {"missing": ["log"]},
            "rollback": ["回滚上一版本"],
        })
        self.assertIn("# 故障处理报告", md)
        self.assertIn("OOM", md)
        self.assertIn("## 证据缺口", md)
        self.assertIn("log", md)
        self.assertIn("回滚上一版本", md)


if __name__ == "__main__":
    unittest.main()
