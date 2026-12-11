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


class TestManagementCapability(unittest.TestCase):
    def test_connected_does_not_imply_runtime_supported(self):
        from app.services.agent_endpoint_service import management_capability
        for runtime in ('host', 'docker', 'swarm'):
            ep = SimpleNamespace(runtime_type=runtime, cluster_id=None, status='connected')
            self.assertFalse(management_capability(ep)['resource_management_available'])

    def test_k8s_requires_linked_cluster(self):
        from app.services.agent_endpoint_service import management_capability
        self.assertFalse(management_capability(SimpleNamespace(runtime_type='k8s', cluster_id=None))['resource_management_available'])
        self.assertTrue(management_capability(SimpleNamespace(runtime_type='k8s', cluster_id=1))['resource_management_available'])


class TestEndpointCredentialBoundaries(unittest.IsolatedAsyncioTestCase):
    async def test_synced_k8s_mutations_do_not_change_mirror_credentials(self):
        from unittest.mock import AsyncMock, patch
        from app.api import agent_endpoints as api
        session = AsyncMock()
        session.__aenter__.return_value = session
        session.get.return_value = SimpleNamespace(id=1, runtime_type='k8s', project_id=1)
        admin = SimpleNamespace(id=1, role='admin')
        with patch.object(api, 'async_session', return_value=session), patch.object(api.svc, 'rotate_token', AsyncMock()) as rotate, patch.object(api.svc, 'revoke', AsyncMock()) as revoke:
            self.assertEqual((await api.rotate_endpoint_token(1, admin))['code'], 409)
            self.assertEqual((await api.revoke_endpoint(1, admin))['code'], 409)
            self.assertEqual((await api.install_endpoint(1, True, admin))['code'], 409)
            rotate.assert_not_awaited()
            revoke.assert_not_awaited()

    async def test_non_member_cannot_read_endpoint(self):
        from unittest.mock import AsyncMock, patch
        from app.api import agent_endpoints as api
        session = AsyncMock()
        session.__aenter__.return_value = session
        session.get.return_value = SimpleNamespace(id=1, runtime_type='docker', project_id=3)
        with patch.object(api, 'async_session', return_value=session), patch.object(api, '_can_view', AsyncMock(return_value=False)):
            result = await api.get_endpoint(1, SimpleNamespace(id=2, role='viewer'))
        self.assertEqual(result['code'], 403)
