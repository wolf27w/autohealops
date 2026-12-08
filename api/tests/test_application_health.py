# -*- coding: utf-8 -*-
"""应用健康探测纯逻辑单测。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import application_health_service as svc  # noqa: E402


class TestDeriveK8s(unittest.TestCase):
    def test_ready(self):
        status, _ = svc.derive_k8s_status({"success": True, "ready": True, "replicas": 3, "ready_replicas": 3})
        self.assertEqual(status, "ok")

    def test_not_ready(self):
        status, _ = svc.derive_k8s_status({"success": True, "ready": False, "replicas": 3, "ready_replicas": 1})
        self.assertEqual(status, "unreachable")

    def test_probe_failed(self):
        status, _ = svc.derive_k8s_status({"success": False, "message": "timeout"})
        self.assertEqual(status, "unreachable")


class TestDerivePods(unittest.TestCase):
    def test_some_ready(self):
        status, _ = svc.derive_pods_status([{"ready": True}, {"ready": False}])
        self.assertEqual(status, "ok")

    def test_none_ready(self):
        status, _ = svc.derive_pods_status([{"ready": False}])
        self.assertEqual(status, "unreachable")

    def test_empty(self):
        status, _ = svc.derive_pods_status([])
        self.assertEqual(status, "unreachable")


class TestSystemd(unittest.TestCase):
    def test_active(self):
        self.assertEqual(svc.derive_systemd_status("active\n", "app.service")[0], "ok")

    def test_inactive(self):
        self.assertEqual(svc.derive_systemd_status("inactive", "app.service")[0], "unreachable")

    def test_empty(self):
        self.assertEqual(svc.derive_systemd_status("", "app.service")[0], "unreachable")


if __name__ == "__main__":
    unittest.main()
