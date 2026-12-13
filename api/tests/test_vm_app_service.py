# -*- coding: utf-8 -*-
"""R41 vm-app 只读探测服务回归（纯函数 + probe 编排，不连 DB/主机）。

运行：cd api && ./.venv/bin/python -m unittest tests.test_vm_app_service -v
"""
import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app.services import vm_app_service


def _app(**kw):
    base = dict(
        id=1,
        name="nginx-app",
        host_id=10,
        service_unit="nginx",
        deploy_dir="/srv/nginx",
        log_paths=json.dumps(["/var/log/nginx/access.log", "/var/log/nginx/error.log"]),
        ports="[80, 443]",
        enabled=True,
    )
    base.update(kw)
    return SimpleNamespace(**base)


class _FakeSession:
    """最小 async session：按模型返回预置对象。"""

    def __init__(self, mapping):
        self._mapping = mapping

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    async def get(self, model, pk):
        return self._mapping.get(model)


def _fake_session_factory(mapping):
    return lambda: _FakeSession(mapping)


class TestParsePaths(unittest.TestCase):
    def test_empty_inputs(self):
        for raw in (None, "", "   ", "[]"):
            self.assertEqual(vm_app_service.parse_paths(raw), [])
        self.assertEqual(vm_app_service.parse_paths([]), [])

    def test_json_string_dedup_keep_order(self):
        raw = json.dumps(["/b.log", "/a.log", "/b.log", " /c.log "])
        self.assertEqual(
            vm_app_service.parse_paths(raw), ["/b.log", "/a.log", "/c.log"]
        )

    def test_list_input(self):
        self.assertEqual(vm_app_service.parse_paths(["/x/y.log"]), ["/x/y.log"])

    def test_relative_path_rejected(self):
        for raw in ('["var/log/app.log"]', ["app.log"], ["../a.log"]):
            with self.assertRaises(ValueError):
                vm_app_service.parse_paths(raw)

    def test_bad_json_rejected(self):
        with self.assertRaises(ValueError):
            vm_app_service.parse_paths("[/var/log/a.log")

    def test_non_string_item_rejected(self):
        with self.assertRaises(ValueError):
            vm_app_service.parse_paths([123])

    def test_not_array_rejected(self):
        with self.assertRaises(ValueError):
            vm_app_service.parse_paths('{"a": 1}')


class TestBuildProbeCommand(unittest.TestCase):
    def test_proc_top_default_and_explicit(self):
        app = _app()
        self.assertEqual(
            vm_app_service.build_probe_command(app, "proc_top"),
            "ps -eo pid,pcpu,pmem,rss,args --sort=-pcpu | head -n 20",
        )
        self.assertEqual(
            vm_app_service.build_probe_command(app, "proc_top", {"n": 5}),
            "ps -eo pid,pcpu,pmem,rss,args --sort=-pcpu | head -n 5",
        )
        # n 边界：下夹 1 / 上夹 100
        self.assertIn("head -n 1", vm_app_service.build_probe_command(app, "proc_top", {"n": 0}))
        self.assertIn("head -n 1", vm_app_service.build_probe_command(app, "proc_top", {"n": -9}))
        self.assertIn("head -n 100", vm_app_service.build_probe_command(app, "proc_top", {"n": 500}))

    def test_proc_top_bad_n(self):
        with self.assertRaises(ValueError):
            vm_app_service.build_probe_command(_app(), "proc_top", {"n": "abc"})

    def test_service_status_default_unit(self):
        self.assertEqual(
            vm_app_service.build_probe_command(_app(), "service_status"),
            "systemctl status nginx --no-pager || true",
        )

    def test_service_status_params_override(self):
        self.assertEqual(
            vm_app_service.build_probe_command(_app(), "service_status", {"unit": "myapp@blue.service"}),
            "systemctl status myapp@blue.service --no-pager || true",
        )

    def test_service_status_empty_unit(self):
        with self.assertRaises(ValueError):
            vm_app_service.build_probe_command(_app(service_unit=""), "service_status")

    def test_service_status_illegal_unit(self):
        for unit in ("nginx; rm -rf /", "nginx && id", "nginx|sh", "a b", "../nginx", "nginx\nls"):
            with self.assertRaises(ValueError):
                vm_app_service.build_probe_command(_app(service_unit=unit), "service_status")
            with self.assertRaises(ValueError):
                vm_app_service.build_probe_command(_app(), "service_status", {"unit": unit})

    def test_read_log_ok(self):
        self.assertEqual(
            vm_app_service.build_probe_command(_app(), "read_log", {"path": "/var/log/nginx/error.log"}),
            "tail -n 200 /var/log/nginx/error.log",
        )
        self.assertEqual(
            vm_app_service.build_probe_command(
                _app(), "read_log", {"path": "/var/log/nginx/access.log", "n": 50}
            ),
            "tail -n 50 /var/log/nginx/access.log",
        )

    def test_read_log_n_bounds(self):
        app = _app()
        self.assertIn(
            "tail -n 1 ",
            vm_app_service.build_probe_command(app, "read_log", {"path": "/var/log/nginx/access.log", "n": 0}),
        )
        self.assertIn(
            "tail -n 2000 ",
            vm_app_service.build_probe_command(app, "read_log", {"path": "/var/log/nginx/access.log", "n": 5000}),
        )
        with self.assertRaises(ValueError):
            vm_app_service.build_probe_command(app, "read_log", {"path": "/var/log/nginx/access.log", "n": "x"})

    def test_read_log_not_in_whitelist(self):
        with self.assertRaises(ValueError):
            vm_app_service.build_probe_command(_app(), "read_log", {"path": "/etc/shadow"})

    def test_read_log_traversal_rejected(self):
        app = _app(log_paths=json.dumps(["/var/log/nginx/../../etc/passwd"]))
        for path in ("/var/log/nginx/../../etc/passwd", "/var/log/../log/nginx/access.log"):
            with self.assertRaises(ValueError):
                vm_app_service.build_probe_command(app, "read_log", {"path": path})

    def test_read_log_relative_and_missing(self):
        for params in ({}, {"path": "var/log/nginx/access.log"}, {"path": "/var/log/nginx/"}):
            with self.assertRaises(ValueError):
                vm_app_service.build_probe_command(_app(), "read_log", params)

    def test_disk_usage(self):
        self.assertEqual(vm_app_service.build_probe_command(_app(), "disk_usage"), "df -h")

    def test_unknown_tool(self):
        for tool in ("rm_rf", "", None, "exec"):
            with self.assertRaises(ValueError):
                vm_app_service.build_probe_command(_app(), tool)


class TestProbe(unittest.TestCase):
    def _run(self, app, host, tool, params=None, result=None):
        calls = []

        async def fake_run(host_arg, command, timeout=30.0, role=None):
            calls.append({"host": host_arg, "command": command, "timeout": timeout, "role": role})
            return result or {"exit_code": 0, "stdout": "ok\n", "stderr": ""}

        mapping = {}
        if app is not None:
            mapping[vm_app_service.VmApp] = app
        if host is not None:
            mapping[vm_app_service.Host] = host

        with patch.object(vm_app_service, "async_session", _fake_session_factory(mapping)), \
             patch("app.services.host_exec_service.run_command", side_effect=fake_run):
            out = asyncio.run(vm_app_service.probe(1, tool, params))
        return out, calls

    def _host(self):
        return SimpleNamespace(id=10, name="vm-1", source="direct", address="10.0.0.1", ssh_port=22)

    def test_probe_success_readonly(self):
        out, calls = self._run(_app(), self._host(), "disk_usage", result={"exit_code": 0, "stdout": "df out", "stderr": ""})
        self.assertEqual(out, {"tool": "disk_usage", "exit_code": 0, "stdout": "df out", "stderr": ""})
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["command"], "df -h")
        self.assertEqual(calls[0]["role"], "readonly")

    def test_probe_stdout_truncated(self):
        big = "x" * (vm_app_service.MAX_STDOUT_BYTES + 5000)
        out, _ = self._run(_app(), self._host(), "disk_usage", result={"exit_code": 0, "stdout": big, "stderr": ""})
        self.assertEqual(len(out["stdout"]), vm_app_service.MAX_STDOUT_BYTES)

    def test_probe_app_missing(self):
        out, calls = self._run(None, self._host(), "disk_usage")
        self.assertIn("不存在", out["error"])
        self.assertEqual(calls, [])

    def test_probe_disabled(self):
        out, calls = self._run(_app(enabled=False), self._host(), "disk_usage")
        self.assertIn("已禁用", out["error"])
        self.assertEqual(calls, [])

    def test_probe_host_missing(self):
        out, calls = self._run(_app(), None, "disk_usage")
        self.assertIn("主机", out["error"])
        self.assertEqual(calls, [])

    def test_probe_bad_tool(self):
        out, calls = self._run(_app(), self._host(), "drop_tables")
        self.assertIn("不支持", out["error"])
        self.assertEqual(calls, [])

    def test_probe_run_command_failure(self):
        async def boom(*a, **kw):
            raise RuntimeError("ssh 超时")

        with patch.object(vm_app_service, "async_session",
                          _fake_session_factory({vm_app_service.VmApp: _app(), vm_app_service.Host: self._host()})), \
             patch("app.services.host_exec_service.run_command", side_effect=boom):
            out = asyncio.run(vm_app_service.probe(1, "proc_top"))
        self.assertIn("ssh 超时", out["error"])

    def test_probe_nonzero_exit_passthrough(self):
        out, _ = self._run(
            _app(), self._host(), "service_status",
            result={"exit_code": 3, "stdout": "", "stderr": "inactive"},
        )
        self.assertEqual(out["exit_code"], 3)
        self.assertEqual(out["stderr"], "inactive")


if __name__ == "__main__":
    unittest.main()
