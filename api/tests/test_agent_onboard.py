# -*- coding: utf-8 -*-
"""B2 接入向导命令生成单测（A-4：不再输出 404 根路径）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import agent_onboard_service as svc  # noqa: E402


class TestK8sInstall(unittest.TestCase):
    def test_requires_cluster_id(self):
        with self.assertRaises(ValueError) as ctx:
            svc.build_install("k8s", token="tk")
        self.assertIn("集群管理", str(ctx.exception))

    def test_uses_cluster_install_endpoint(self):
        data = svc.build_install("k8s", token="tk", cluster_id=999025,
                                 https_base="http://platform:8080")
        self.assertIn("/api/v1/clusters/999025/agent/install.yaml", data["command"])
        self.assertNotIn("/install/agent.yaml", data["command"])


class TestDockerSwarm(unittest.TestCase):
    def test_docker(self):
        data = svc.build_install("docker", token="tk")
        self.assertIn("docker run", data["command"])
        self.assertIn("tk", data["command"])

    def test_swarm(self):
        data = svc.build_install("swarm", token="tk")
        self.assertIn("docker service create", data["command"])


class TestHostInstall(unittest.TestCase):
    def test_host_not_supported(self):
        with self.assertRaises(ValueError) as ctx:
            svc.build_install("host", token="tk")
        self.assertIn("节点管理", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
