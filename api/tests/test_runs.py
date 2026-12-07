# -*- coding: utf-8 -*-
"""Run 服务纯逻辑单测（离线可跑）。"""
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.models.diagnosis_run import RUN_STATUSES, RUN_TYPES, STEP_STATUSES  # noqa: E402
from app.services import run_service as svc  # noqa: E402


class TestValidateCreate(unittest.TestCase):
    def test_valid_minimal(self):
        self.assertIsNone(svc.validate_create({"title": "内存偏高"}))

    def test_missing_title(self):
        self.assertEqual(svc.validate_create({"title": "  "}), "title 不能为空")

    def test_bad_source(self):
        self.assertEqual(svc.validate_create({"title": "x", "source": "cron"}), "source 仅支持 alert / manual")

    def test_bad_resource_type(self):
        self.assertEqual(
            svc.validate_create({"title": "x", "resource_type": "vm"}),
            "resource_type 仅支持 k8s, docker, jar, db, node",
        )

    def test_all_types_accepted(self):
        for t in RUN_TYPES:
            self.assertIsNone(svc.validate_create({"title": "x", "resource_type": t}))


class TestDict(unittest.TestCase):
    def _run(self, **kw):
        defaults = dict(
            id=1, title="t", source="alert", resource_type="k8s", object_name="obj",
            target_json='{"cluster_id": 3}', status="running", progress=40, confidence=0.7,
            conclusion="c", result_json='{"mem":"42%"}', cause_json='{"main":"m"}',
            action_json='{"a":"x"}', alert_id=9, ticket_id=None, project_id=12,
            created_by=1, started_at=None, resolved_at=None, created_at=None, updated_at=None,
        )
        defaults.update(kw)
        return SimpleNamespace(**defaults)

    def test_run_to_dict(self):
        d = svc.run_to_dict(self._run())
        self.assertEqual(d["resource_type"], "k8s")
        self.assertEqual(d["target"], {"cluster_id": 3})
        self.assertEqual(d["result"], {"mem": "42%"})
        self.assertEqual(d["confidence"], 0.7)
        self.assertNotIn("steps", d)

    def test_bad_json_tolerated(self):
        d = svc.run_to_dict(self._run(result_json="{bad", target_json=None))
        self.assertIsNone(d["result"])
        self.assertIsNone(d["target"])

    def test_step_to_dict(self):
        s = SimpleNamespace(
            id=7, run_id=1, seq=2, agent="metric", call_no=2, depth=1, status="done",
            action="查内存", tool="query_prometheus", result_summary="61%→97%",
            started_at=None, finished_at=None,
        )
        d = svc.step_to_dict(s)
        self.assertEqual(d["agent"], "metric")
        self.assertEqual(d["call_no"], 2)
        self.assertEqual(d["depth"], 1)
        self.assertEqual(d["status"], "done")


class TestConstants(unittest.TestCase):
    def test_statuses(self):
        self.assertEqual(set(RUN_STATUSES), {"pending", "running", "resolved", "failed"})
        self.assertEqual(set(STEP_STATUSES), {"running", "done", "failed", "blocked"})
        self.assertEqual(set(RUN_TYPES), {"k8s", "docker", "jar", "db", "node"})


if __name__ == "__main__":
    unittest.main()
