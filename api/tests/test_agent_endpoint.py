# -*- coding: utf-8 -*-
"""B1 AgentEndpoint 纯逻辑单测（离线可跑）。"""
import hashlib
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.agent_endpoint_service import (  # noqa: E402
    endpoint_to_dict,
    hash_token,
    new_token,
)


class TestToken(unittest.TestCase):
    def test_new_token_shape(self):
        token, digest = new_token()
        self.assertTrue(token.startswith("ae_"))
        self.assertEqual(len(digest), 64)
        self.assertEqual(digest, hashlib.sha256(token.encode()).hexdigest())

    def test_tokens_unique(self):
        self.assertNotEqual(new_token()[0], new_token()[0])

    def test_hash_stable(self):
        self.assertEqual(hash_token("abc"), hash_token("abc"))
        self.assertNotEqual(hash_token("abc"), hash_token("abd"))


class TestEndpointDict(unittest.TestCase):
    def test_parse_target_and_labels(self):
        ep = SimpleNamespace(
            id=1, name="e1", runtime_type="docker", project_id=2, environment="prod",
            status="pending", version="0.1", last_seen_at=None, cluster_id=None,
            token_expires_at=None, created_at=None, updated_at=None,
            target_json='{"address": "10.0.0.1"}', labels_json='{"env": "prod"}',
        )
        data = endpoint_to_dict(ep)
        self.assertEqual(data["target"], {"address": "10.0.0.1"})
        self.assertEqual(data["labels"], {"env": "prod"})

    def test_bad_json_tolerated(self):
        ep = SimpleNamespace(
            id=2, name="e2", runtime_type="host", project_id=None, environment="",
            status="pending", version="", last_seen_at=None, cluster_id=None,
            token_expires_at=None, created_at=None, updated_at=None,
            target_json="{bad", labels_json=None,
        )
        data = endpoint_to_dict(ep)
        self.assertIsNone(data["target"])
        self.assertIsNone(data["labels"])


if __name__ == "__main__":
    unittest.main()
