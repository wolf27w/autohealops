# -*- coding: utf-8 -*-
"""主机非交互命令 agent 代理回归（不依赖真实 SSH/agent）。

运行：cd api && ./.venv/bin/python -m unittest tests.test_host_exec_agent -v
"""
import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app.services import host_exec_service


class TestHostExecAgent(unittest.TestCase):
    def _host(self):
        return SimpleNamespace(id=1, name="vm-1", source="agent", cluster_id=7,
                               source_key="vm-1-key", address="10.0.0.1", ssh_port=22)

    def test_agent_command_payload(self):
        calls = []

        def fake_call(cluster_id, method, payload, timeout):
            calls.append((cluster_id, method, json.loads(payload.decode()), timeout))
            return json.dumps({"exit_code": 0, "stdout": "active\n", "stderr": ""}).encode()

        with patch("app.clients.executor_client.check_agent_feature", return_value=None), \
             patch("app.hub.call", side_effect=fake_call):
            r = asyncio.run(host_exec_service.run_command(self._host(), "systemctl is-active app", 15))

        self.assertEqual(r["exit_code"], 0)
        self.assertEqual(r["stdout"], "active\n")
        self.assertEqual(len(calls), 1)
        cluster_id, method, payload, timeout = calls[0]
        self.assertEqual((cluster_id, method), (7, "ExecHostCommand"))
        self.assertEqual(payload, {"key": "vm-1-key", "command": "systemctl is-active app", "timeout_sec": 15})
        self.assertEqual(timeout, 20.0)

    def test_missing_key_rejected(self):
        host = self._host()
        host.source_key = ""
        with self.assertRaises(RuntimeError) as ctx:
            asyncio.run(host_exec_service.run_command(host, "uptime", 10))
        self.assertIn("缺少集群/key", str(ctx.exception))

    def test_old_agent_capability_error(self):
        with patch("app.clients.executor_client.check_agent_feature",
                   return_value="该集群 agent 版本过低，不支持Agent 主机命令，请升级 agent 后重试"):
            with self.assertRaises(RuntimeError) as ctx:
                asyncio.run(host_exec_service.run_command(self._host(), "uptime", 10))
        self.assertIn("升级 agent", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
