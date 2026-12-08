# -*- coding: utf-8 -*-
"""R2 告警 → Run 桥接纯逻辑单测（离线可跑）。"""
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import run_bridge_service as svc  # noqa: E402


def _alert(**kw):
    defaults = dict(
        id=11,
        cluster_id=3,
        env="test",
        resource_type="pod",
        resource_name="api-7d9f-x2k",
        deployment_name="api",
        namespace="prod",
        fault_type="CrashLoopBackOff",
        severity="critical",
        status="pending",
        message="container keeps restarting",
        occurred_at=None,
        detected_at=None,
        dedup_key="dk-abc",
    )
    defaults.update(kw)
    return SimpleNamespace(**defaults)


class TestMapping(unittest.TestCase):
    def test_pod_to_k8s(self):
        self.assertEqual(svc.map_resource_type(_alert()), "k8s")

    def test_node_and_db(self):
        self.assertEqual(svc.map_resource_type(_alert(resource_type="node")), "node")
        self.assertEqual(svc.map_resource_type(_alert(resource_type="db")), "db")

    def test_unknown_falls_back_k8s(self):
        self.assertEqual(svc.map_resource_type(_alert(resource_type="weird")), "k8s")


class TestContext(unittest.TestCase):
    def test_context_fields(self):
        ctx = svc.build_incident_context(_alert())
        self.assertEqual(ctx["cluster_id"], 3)
        self.assertEqual(ctx["namespace"], "prod")
        self.assertEqual(ctx["deployment"], "api")
        self.assertEqual(ctx["fault_type"], "CrashLoopBackOff")
        self.assertEqual(ctx["alert_id"], 11)

    def test_message_truncated(self):
        ctx = svc.build_incident_context(_alert(message="x" * 2000))
        self.assertEqual(len(ctx["message"]), 800)


class TestDedup(unittest.TestCase):
    def test_prefers_alert_dedup_key(self):
        self.assertEqual(svc.compute_dedup_key(_alert(dedup_key="dk-abc")), "dk-abc")

    def test_fallback_is_stable(self):
        a = _alert(dedup_key=None)
        b = _alert(dedup_key="", id=99)
        self.assertEqual(svc.compute_dedup_key(a), svc.compute_dedup_key(b))
        self.assertTrue(svc.compute_dedup_key(a).startswith("alert:"))

    def test_fallback_differs_by_fault(self):
        a = svc.compute_dedup_key(_alert(dedup_key=None))
        b = svc.compute_dedup_key(_alert(dedup_key=None, fault_type="OOMKilled"))
        self.assertNotEqual(a, b)

    def test_should_create(self):
        self.assertTrue(svc.should_create_run(None, False))
        self.assertFalse(svc.should_create_run(5, False))
        self.assertFalse(svc.should_create_run(None, True))


class TestTitle(unittest.TestCase):
    def test_title_with_namespace(self):
        self.assertEqual(svc.build_run_title(_alert()), "CrashLoopBackOff · prod/api")

    def test_title_without_namespace(self):
        self.assertEqual(
            svc.build_run_title(_alert(namespace="")),
            "CrashLoopBackOff · api",
        )

    def test_title_truncated(self):
        self.assertLessEqual(len(svc.build_run_title(_alert(deployment_name="d" * 300))), 255)


if __name__ == "__main__":
    unittest.main()
