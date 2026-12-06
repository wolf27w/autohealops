# -*- coding: utf-8 -*-
"""B2 接入向导命令生成单测（离线可跑）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.agent_onboard_service import build_install  # noqa: E402

ARGS = dict(platform="gw.example.com:9095", https_base="https://gw.example.com",
            image="autohealops/agent:0.2.21")


class TestBuildInstall(unittest.TestCase):
    def test_k8s(self):
        d = build_install("k8s", "tk", **ARGS)
        self.assertIn("kubectl apply -f https://gw.example.com/install/agent.yaml", d["command"])
        self.assertIn("token=tk", d["command"])
        self.assertEqual(d["runtime_type"], "k8s")

    def test_docker(self):
        d = build_install("docker", "tk", **ARGS)
        self.assertIn("AGENT_RUNTIME=docker", d["command"])
        self.assertIn("AGENT_PLATFORM=gw.example.com:9095", d["command"])
        self.assertIn("autohealops/agent:0.2.21", d["command"])
        self.assertTrue(any("socket proxy" in n for n in d["notes"]))

    def test_swarm(self):
        d = build_install("swarm", "tk", **ARGS)
        self.assertIn("docker service create", d["command"])
        self.assertIn("AGENT_RUNTIME=swarm", d["command"])

    def test_host(self):
        d = build_install("host", "tk", **ARGS)
        self.assertIn("/install/agent.sh", d["command"])
        self.assertTrue(any("[Service]" in n for n in d["notes"]))

    def test_no_token_placeholder(self):
        d = build_install("docker", None, **ARGS)
        self.assertIn("<token>", d["command"])
        self.assertIsNone(d["token"])

    def test_unknown_runtime(self):
        with self.assertRaises(ValueError):
            build_install("vm", "tk", **ARGS)


if __name__ == "__main__":
    unittest.main()
