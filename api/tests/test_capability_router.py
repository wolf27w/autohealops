# -*- coding: utf-8 -*-
"""P6 能力路由纯逻辑单测。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import capability_router_service as svc  # noqa: E402


class TestRouter(unittest.TestCase):
    def test_k8s_exec_allowed(self):
        d = svc.check("k8s", "exec_in_pod")
        self.assertTrue(d.allowed)

    def test_db_cannot_exec_pod(self):
        d = svc.check("db", "exec_in_pod")
        self.assertFalse(d.allowed)
        self.assertIn("不允许", d.reason)

    def test_jar_systemctl(self):
        self.assertTrue(svc.check("jar", "systemctl_status").allowed)
        self.assertTrue(svc.check("jar", "journalctl").allowed)

    def test_docker_not_available(self):
        d = svc.check("docker", "docker_exec")
        self.assertFalse(d.allowed)
        self.assertIn("E1", d.reason)

    def test_unknown_resource(self):
        d = svc.check("weird", "anything")
        self.assertFalse(d.allowed)

    def test_unknown_capability(self):
        d = svc.check("k8s", "reboot_node")
        self.assertFalse(d.allowed)

    def test_list(self):
        names = {c["name"] for c in svc.list_for("node")}
        self.assertIn("ssh_exec", names)
        self.assertIn("node_metrics", names)


if __name__ == "__main__":
    unittest.main()
