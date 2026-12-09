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
        self.assertEqual(svc.validate_create({"title": "x", "source": "cron"}), "source 仅支持 alert / manual / proactive / inspection")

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


class TestNormalizePayload(unittest.TestCase):
    def test_description_becomes_title(self):
        p = svc.normalize_payload({"description": "api 一直重启\n日志里有 OOM"})
        self.assertEqual(p["title"], "api 一直重启")
        self.assertEqual(p["target"]["description"], "api 一直重启\n日志里有 OOM")

    def test_auto_type_db(self):
        p = svc.normalize_payload({"title": "x", "resource_type": "auto", "description": "MySQL 慢查询很多"})
        self.assertEqual(p["resource_type"], "db")

    def test_auto_type_node(self):
        p = svc.normalize_payload({"title": "x", "resource_type": "auto", "description": "节点 node-1 磁盘满了"})
        self.assertEqual(p["resource_type"], "node")

    def test_auto_type_default_k8s(self):
        p = svc.normalize_payload({"title": "x", "resource_type": "auto", "description": "Pod 一直 CrashLoop"})
        self.assertEqual(p["resource_type"], "k8s")

    def test_parse_ns_name(self):
        p = svc.normalize_payload({"title": "x", "description": "prod/api-7d9 一直重启"})
        self.assertEqual(p["target"]["namespace"], "prod")
        self.assertEqual(p["target"]["name"], "api-7d9")
        self.assertEqual(p["object_name"], "prod/api-7d9")

    def test_explicit_title_kept(self):
        p = svc.normalize_payload({"title": "自定义", "description": "数据库死锁"})
        self.assertEqual(p["title"], "自定义")


class TestTraceTree(unittest.TestCase):
    def test_build_tree(self):
        steps = [
            {"id": 1, "seq": 1, "parent_step_id": None},
            {"id": 2, "seq": 2, "parent_step_id": 1},
            {"id": 3, "seq": 3, "parent_step_id": 2},
            {"id": 4, "seq": 4, "parent_step_id": None},
        ]
        roots = svc.build_trace_tree(steps)
        self.assertEqual([r["id"] for r in roots], [1, 4])
        self.assertEqual(roots[0]["children"][0]["id"], 2)
        self.assertEqual(roots[0]["children"][0]["children"][0]["id"], 3)

    def test_orphan_becomes_root(self):
        roots = svc.build_trace_tree([{"id": 5, "seq": 1, "parent_step_id": 99}])
        self.assertEqual(roots[0]["id"], 5)
