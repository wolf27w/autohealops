# -*- coding: utf-8 -*-
"""日志源 agent 代查回归：平台侧请求封装（不依赖真实 agent/ES）。

运行：cd api && ./.venv/bin/python -m unittest tests.test_es_agent_proxy -v
"""
import asyncio
import json
import unittest
from unittest.mock import patch

from app.services.es_client import ESClient


def _run(coro):
    return asyncio.run(coro)


class TestESAgentProxy(unittest.TestCase):
    def test_agent_request_payload_and_response(self):
        calls = []

        def fake_call(cluster_id, method, payload, timeout):
            calls.append((cluster_id, method, json.loads(payload.decode()), timeout))
            return json.dumps({"status": 200, "body": {"hits": {"total": {"value": 1}}}}).encode()

        cfg = {"base_url": "http://es:9200", "index": "k8s-*", "username": "u", "password": "p",
               "source": "agent", "cluster_id": 7}
        with patch("app.clients.executor_client.check_agent_feature", return_value=None), \
             patch("app.hub.call", side_effect=fake_call):
            resp = _run(ESClient()._request(cfg, "POST", "http://es:9200/k8s-*/_search",
                                           json_body={"query": {"match_all": {}}}, timeout=8))

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["hits"]["total"]["value"], 1)
        self.assertEqual(len(calls), 1)
        cluster_id, method, payload, timeout = calls[0]
        self.assertEqual((cluster_id, method), (7, "ESRequest"))
        self.assertEqual(payload["url"], "http://es:9200/k8s-*/_search")
        self.assertEqual(payload["method"], "POST")
        self.assertEqual(payload["username"], "u")
        self.assertEqual(payload["timeout_sec"], 8)
        self.assertEqual(timeout, 13.0)

    def test_old_agent_capability_error(self):
        cfg = {"base_url": "http://es:9200", "index": "k8s-*", "username": "", "password": "",
               "source": "agent", "cluster_id": 7}
        with patch("app.clients.executor_client.check_agent_feature",
                   return_value="该集群 agent 版本过低，不支持Agent 日志源，请升级 agent 后重试"):
            with self.assertRaises(RuntimeError) as ctx:
                _run(ESClient()._request(cfg, "GET", "http://es:9200/", timeout=8))
        self.assertIn("升级 agent", str(ctx.exception))

    def test_agent_error_response_raises(self):
        cfg = {"base_url": "http://es:9200", "index": "k8s-*", "username": "", "password": "",
               "source": "agent", "cluster_id": 7}
        with patch("app.clients.executor_client.check_agent_feature", return_value=None), \
             patch("app.hub.call", return_value=json.dumps({"error": "dial tcp: timeout"}).encode()):
            with self.assertRaises(RuntimeError) as ctx:
                _run(ESClient()._request(cfg, "GET", "http://es:9200/", timeout=8))
        self.assertIn("timeout", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
