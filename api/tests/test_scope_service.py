# -*- coding: utf-8 -*-
"""可见性统一入口纯函数单测（不连库）。"""
import unittest

from app.services.scope_service import (
    Scope,
    allowed_namespaces,
    cluster_ids_of,
    db_ids_of,
    ns_map_of,
    project_ids_of,
    scope_alert_conds,
    scope_cluster_conds,
    scope_db_conds,
)


class _Col:
    """模拟 SQLAlchemy 列，只记录 in_ 调用。"""

    def __init__(self):
        self.calls = []

    def in_(self, values):
        self.calls.append(list(values))
        return ("in", list(values))

    def __eq__(self, other):  # noqa: D401
        return ("eq", other)


class _Alert:
    id = _Col()
    cluster_id = _Col()


def _scope(**kw):
    base = dict(is_admin=False, cluster_ids=set(), ns_by_cluster={}, db_ids=set(), project_ids=set())
    base.update(kw)
    return Scope(**base)


class TestScopeConds(unittest.TestCase):
    def test_admin_no_limits(self):
        s = _scope(is_admin=True, cluster_ids=None, ns_by_cluster=None, db_ids=None, project_ids=None)
        self.assertEqual(scope_cluster_conds(s, _Col()), [])
        self.assertEqual(scope_db_conds(s, _Col()), [])
        self.assertEqual(scope_alert_conds(s, _Alert), [])
        self.assertIsNone(allowed_namespaces(s, 1))

    def test_empty_cluster_set_matches_nothing(self):
        s = _scope(cluster_ids=set())
        col = _Col()
        conds = scope_cluster_conds(s, col)
        self.assertEqual(conds, [("in", [-1])])

    def test_cluster_set(self):
        s = _scope(cluster_ids={3, 1})
        col = _Col()
        self.assertEqual(scope_cluster_conds(s, col), [("in", [1, 3])])

    def test_alert_empty_matches_nothing(self):
        s = _scope(cluster_ids=set())
        conds = scope_alert_conds(s, _Alert)
        self.assertEqual(conds, [("eq", -1)])

    def test_namespace_map(self):
        s = _scope(ns_by_cluster={1: None, 2: {"a", "b"}})
        self.assertIsNone(allowed_namespaces(s, 1))
        self.assertEqual(allowed_namespaces(s, 2), {"a", "b"})
        self.assertEqual(allowed_namespaces(s, 9), set())

    def test_scope_helpers_admin_none(self):
        s = _scope(is_admin=True, cluster_ids=None, ns_by_cluster=None, db_ids=None, project_ids=None)
        self.assertIsNone(cluster_ids_of(s))
        self.assertIsNone(project_ids_of(s))
        self.assertIsNone(db_ids_of(s))
        self.assertIsNone(ns_map_of(s))

    def test_scope_helpers_sorted(self):
        s = _scope(cluster_ids={3, 1}, project_ids={9, 2}, db_ids={7, 5})
        self.assertEqual(cluster_ids_of(s), [1, 3])
        self.assertEqual(project_ids_of(s), [2, 9])
        self.assertEqual(db_ids_of(s), [5, 7])


if __name__ == "__main__":
    unittest.main()
