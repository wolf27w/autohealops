# -*- coding: utf-8 -*-
"""A2-2/A2-3 审批引擎纯逻辑单测（离线可跑）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.approval_engine_service import (  # noqa: E402
    canonical_payload,
    next_state,
    params_hash,
    parse_target,
    target_resource,
)


class TestParamsHash(unittest.TestCase):
    def test_order_insensitive(self):
        a = params_hash("restart", {"cluster_id": 1, "namespace": "default"}, {"replicas": 2})
        b = params_hash("restart", {"namespace": "default", "cluster_id": 1}, {"replicas": 2})
        self.assertEqual(a, b)
        self.assertEqual(len(a), 64)

    def test_action_changes_hash(self):
        t = {"host_id": 1}
        self.assertNotEqual(params_hash("start", t), params_hash("stop", t))

    def test_params_change_hash(self):
        t = {"app_id": 1}
        self.assertNotEqual(params_hash("upgrade", t, {"tag": "v1"}),
                            params_hash("upgrade", t, {"tag": "v2"}))

    def test_canonical_format(self):
        self.assertEqual(
            canonical_payload("x", {"b": 1, "a": 2}),
            '{"action":"x","params":{},"target":{"a":2,"b":1}}',
        )


class TestStateMachine(unittest.TestCase):
    def test_legal(self):
        self.assertEqual(next_state("pending", "approve"), "approved")
        self.assertEqual(next_state("pending", "reject"), "rejected")
        self.assertEqual(next_state("pending", "cancel"), "cancelled")
        self.assertEqual(next_state("approved", "execute_ok"), "executed")
        self.assertEqual(next_state("approved", "execute_fail"), "failed")
        self.assertEqual(next_state("approved", "cancel"), "cancelled")

    def test_illegal_unchanged(self):
        self.assertEqual(next_state("pending", "execute_ok"), "pending")
        self.assertEqual(next_state("executed", "approve"), "executed")


class TestTargetParsing(unittest.TestCase):
    def test_both_shapes(self):
        wrapped = '{"target": {"cluster_id": 1, "namespace": "ns"}, "params": {"replicas": 2}}'
        target, params = parse_target(wrapped)
        self.assertEqual(target["cluster_id"], 1)
        self.assertEqual(params["replicas"], 2)

        bare, p = parse_target('{"host_id": 3}')
        self.assertEqual(bare, {"host_id": 3})
        self.assertEqual(p, {})

    def test_invalid(self):
        self.assertEqual(parse_target("oops"), ({}, {}))

    def test_resource_priority(self):
        self.assertEqual(target_resource({"app_id": 2, "host_id": 3}), ("app", 2, ""))
        self.assertEqual(target_resource({"db_conn_id": 4}), ("db", 4, ""))
        self.assertEqual(target_resource({"host_id": 5}), ("host", 5, ""))
        self.assertEqual(target_resource({"cluster_id": 6, "namespace": "n"}),
                         ("cluster_ns", 6, "n"))
        self.assertIsNone(target_resource({"foo": 1}))


if __name__ == "__main__":
    unittest.main()
