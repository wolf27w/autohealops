# -*- coding: utf-8 -*-
"""统一待办视图：归一化函数单测（不连库）。"""
import unittest
from types import SimpleNamespace

from app.services.request_view import norm_approval, norm_db_approval, norm_ticket


class TestNormalize(unittest.TestCase):
    def test_ticket(self):
        t = {"id": 5, "ticket_no": "TK123", "title": "Pod 崩溃", "status": "open",
             "creator_name": "alice", "assignee_name": "", "created_at": "2026-12-12 10:00:00"}
        r = norm_ticket(t)
        self.assertEqual(r["kind"], "ticket")
        self.assertEqual(r["status_label"], "待受理")
        self.assertIn("/tickets?id=5", r["link"])

    def test_approval(self):
        a = SimpleNamespace(id=9, action="重启服务", biz_type="k8s_change", status="pending",
                            project_id=12, requested_by="bob", created_at="2026-12-12 11:00:00")
        r = norm_approval(a)
        self.assertEqual(r["kind_label"], "审批单")
        self.assertEqual(r["title"], "重启服务")
        self.assertEqual(r["status_label"], "待审批")
        self.assertEqual(r["project_id"], 12)

    def test_db_approval(self):
        r = SimpleNamespace(id=3, kind="ddl", conn_name="mysql", conn_id=2, status="executed",
                            requested_by="carol", requested_at="2026-12-12 12:00:00")
        d = norm_db_approval(r)
        self.assertEqual(d["code"], "DB-3")
        self.assertEqual(d["status_label"], "已执行")
        self.assertIn("ddl @ mysql", d["title"])


if __name__ == "__main__":
    unittest.main()
