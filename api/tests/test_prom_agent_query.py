# -*- coding: utf-8 -*-
"""Prometheus 即时查询 agent 代理回归（不依赖真实集群）。

运行：cd api && ./.venv/bin/python -m unittest tests.test_prom_agent_query -v
"""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

from app.services import prometheus_service as ps


class TestPromAgentQuery(unittest.TestCase):
    def test_query_uses_agent_when_connected(self):
        calls = []

        def fake_call(cluster_id, method, payload, timeout):
            calls.append((cluster_id, method, json.loads(payload.decode())))
            return json.dumps({"status": "success", "data": {"resultType": "vector",
                              "result": [{"metric": {"pod": "a"}, "value": [1, "2.5"]}]}}).encode()

        with patch.object(ps, "resolve_source", AsyncMock(return_value="")), \
             patch("app.hub.is_connected", return_value=True), \
             patch("app.clients.executor_client.check_agent_feature", return_value=None), \
             patch("app.hub.call", side_effect=fake_call):
            r = asyncio.run(ps.query(7, "up"))

        self.assertTrue(r["success"])
        self.assertEqual(r["result"], [{"metric": {"pod": "a"}, "value": 2.5}])
        self.assertEqual(calls, [(7, "PromQuery", {"query": "up"})])

    def test_old_agent_falls_back(self):
        with patch.object(ps, "resolve_source", AsyncMock(return_value="")), \
             patch("app.hub.is_connected", return_value=True), \
             patch("app.clients.executor_client.check_agent_feature",
                   return_value="agent 版本过低，请升级"), \
             patch("app.clients.executor_client.acall", AsyncMock(return_value={"success": False, "error": "no kubeconfig"})):
            r = asyncio.run(ps.query(7, "up"))
        self.assertFalse(r["success"])


if __name__ == "__main__":
    unittest.main()
