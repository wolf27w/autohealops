# -*- coding: utf-8 -*-
"""告警合并的项目隔离 回归测试（批次 A2，2026-12-13）

背景：`GET /alerts?group=true` 原来按「集群 + namespace + fault_type + 服务」分组，
两个项目下的同名服务（尤其 DB 告警：cluster_id 为空、按连接名聚合）会被并成一组，
一组的 group_count / group_ids 跨项目混算。

口径：合并键必须在最前面带上**项目归属**——
同项目 + 同集群 + 同 namespace + 同故障类型 + 同服务 → 合并；
项目不同（哪怕集群/namespace/服务名完全一样）→ 不合并。
归属模型复用 ProjectClusterNS / ProjectDBConnection（不新增归属表）。
"""
import unittest
from collections import defaultdict

from app.services.alert_merge import merge_key, project_scope


class TestMergeKeyProjectIsolation(unittest.TestCase):
    def test_same_project_merges(self):
        a = merge_key(project_id=7, cluster_id=1, namespace="prod",
                      fault_type="CrashLoopBackOff", service="api")
        b = merge_key(project_id=7, cluster_id=1, namespace="prod",
                      fault_type="CrashLoopBackOff", service="api")
        self.assertEqual(a, b)

    def test_different_project_does_not_merge(self):
        """同集群 + 同 namespace + 同服务名，仅项目不同 → 必须是两个组。"""
        a = merge_key(project_id=7, cluster_id=1, namespace="prod",
                      fault_type="CrashLoopBackOff", service="api")
        b = merge_key(project_id=8, cluster_id=1, namespace="prod",
                      fault_type="CrashLoopBackOff", service="api")
        self.assertNotEqual(a, b)

    def test_db_alerts_same_name_different_project(self):
        """DB 告警没有集群：两个项目各有一个同名实例，不能被并成一组。"""
        a = merge_key(project_id=1, cluster_id=None, namespace="",
                      fault_type="DBConnFailed", service="mysql-prod")
        b = merge_key(project_id=2, cluster_id=None, namespace="",
                      fault_type="DBConnFailed", service="mysql-prod")
        self.assertNotEqual(a, b)

    def test_unowned_alert_grouped_separately(self):
        """未归属项目的告警 project_id=None，不与任何项目告警同组。"""
        self.assertNotEqual(
            merge_key(project_id=None, cluster_id=1, namespace="prod", fault_type="X", service="api"),
            merge_key(project_id=3, cluster_id=1, namespace="prod", fault_type="X", service="api"),
        )

    def test_grouping_by_key(self):
        rows = [
            (7, 1, "prod", "CrashLoopBackOff", "api"),
            (7, 1, "prod", "CrashLoopBackOff", "api"),
            (8, 1, "prod", "CrashLoopBackOff", "api"),
            (7, 1, "prod", "OOMKilled", "api"),
            (7, 1, "staging", "CrashLoopBackOff", "api"),
        ]
        groups = defaultdict(list)
        for pid, cid, ns, ft, svc in rows:
            groups[merge_key(project_id=pid, cluster_id=cid, namespace=ns,
                             fault_type=ft, service=svc)].append(pid)
        self.assertEqual(len(groups), 4)
        self.assertEqual(sorted(len(v) for v in groups.values()), [1, 1, 1, 2])


class TestProjectScopeSql(unittest.TestCase):
    """project_scope 只做 SQL 表达式拼装，不需要真库：锁住结构即可。"""

    def test_scope_builds_joins_and_column(self):
        joins, project_col = project_scope()
        self.assertEqual(len(joins), 2)          # ProjectClusterNS + ProjectDBConnection
        self.assertIsNotNone(project_col)
        sql = str(project_col.compile(compile_kwargs={"literal_binds": True}))
        self.assertIn("CASE", sql.upper())
        self.assertIn("cluster_id", sql)


if __name__ == "__main__":
    unittest.main()
