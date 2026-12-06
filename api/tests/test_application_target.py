# -*- coding: utf-8 -*-
"""C1 应用登记：target 校验单测（离线可跑，不依赖 DB）。"""
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.application_service import (  # noqa: E402
    application_to_dict,
    parse_target,
    validate_target,
)


class TestParseTarget(unittest.TestCase):
    def test_dict_passthrough(self):
        self.assertEqual(parse_target({"a": 1}), {"a": 1})

    def test_json_string(self):
        self.assertEqual(parse_target('{"cluster_id": 2}'), {"cluster_id": 2})

    def test_invalid(self):
        self.assertEqual(parse_target("not-json"), {})
        self.assertEqual(parse_target([1, 2]), {})
        self.assertEqual(parse_target(None), {})


class TestValidateTarget(unittest.TestCase):
    def test_runtime_enum(self):
        errors = validate_target("vm", {})
        self.assertTrue(errors)
        self.assertIn("runtime_type", errors[0])

    def test_k8s_ok(self):
        self.assertEqual(validate_target(
            "k8s", {"cluster_id": 1, "namespace": "default", "kind": "deployment", "name": "app"}
        ), [])

    def test_k8s_missing_fields(self):
        errors = validate_target("k8s", {"cluster_id": 1})
        joined = "；".join(errors)
        for field in ("namespace", "kind", "name"):
            self.assertIn(field, joined)

    def test_k8s_cluster_id_type(self):
        errors = validate_target(
            "k8s", {"cluster_id": "abc", "namespace": "default", "kind": "deployment", "name": "app"}
        )
        self.assertTrue(any("整数" in e for e in errors))

    def test_docker_ok(self):
        self.assertEqual(validate_target("docker", {"endpoint_id": 5, "container_name": "nginx"}), [])

    def test_swarm_ok(self):
        self.assertEqual(validate_target("swarm", {"endpoint_id": 6, "service_name": "web"}), [])

    def test_jar_unit_or_path(self):
        self.assertTrue(validate_target("jar", {"host_id": 3}))
        self.assertEqual(validate_target("jar", {"host_id": 3, "unit_name": "app.service"}), [])
        self.assertEqual(validate_target("jar", {"host_id": 3, "jar_path": "/opt/app.jar"}), [])

    def test_target_must_be_object(self):
        self.assertTrue(validate_target("k8s", "[]"))
        self.assertTrue(validate_target("k8s", None))

    def test_json_string_target_accepted(self):
        self.assertEqual(validate_target(
            "docker", '{"endpoint_id": 1, "container_name": "redis"}'
        ), [])


class TestApplicationDict(unittest.TestCase):
    def test_dict_shape(self):
        app = SimpleNamespace(
            id=1, project_id=2, environment="test", name="demo", runtime_type="k8s",
            target_json='{"cluster_id": 1}', health_check_json=None, log_path="",
            config_json=None, status="unknown", created_by=9,
            created_at=None, updated_at=None,
        )
        data = application_to_dict(app, "p1")
        self.assertEqual(data["id"], 1)
        self.assertEqual(data["project_name"], "p1")
        self.assertEqual(data["target"], {"cluster_id": 1})
        self.assertIsNone(data["health_check"])


if __name__ == "__main__":
    unittest.main()
