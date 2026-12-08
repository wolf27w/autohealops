# -*- coding: utf-8 -*-
"""D3 Agent 封装纯逻辑单测。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import agent_runner_service as svc  # noqa: E402


class TestPlan(unittest.TestCase):
    def test_app_plan(self):
        names = [t[0] for t in svc.default_plan("app")]
        self.assertIn("get_pod_metrics", names)
        self.assertIn("describe_pod", names)

    def test_db_plan(self):
        names = [t[0] for t in svc.default_plan("db")]
        self.assertEqual(names, ["query_db_health"])


class TestContext(unittest.TestCase):
    def test_k8s_context(self):
        ctx = svc._context({"resource_type": "k8s", "created_by": 7, "target": {
            "cluster_id": 3, "namespace": "prod", "name": "api", "deployment": "api"}})
        self.assertEqual(ctx["cluster_id"], 3)
        self.assertEqual(ctx["namespace"], "prod")
        self.assertEqual(ctx["pod_name"], "api")
        self.assertEqual(ctx["user_id"], 7)

    def test_db_context(self):
        ctx = svc._context({"resource_type": "db", "created_by": 1, "target": {
            "db_connection_id": 21}})
        self.assertEqual(ctx["db_conn_id"], 21)
        self.assertEqual(ctx["pod_name"], "")


if __name__ == "__main__":
    unittest.main()
