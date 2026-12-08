# -*- coding: utf-8 -*-
"""A2-3 审批执行器纯逻辑单测（离线可跑）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import app_release_service as release_svc  # noqa: E402
from app.services import k8s_change_service as k8s_svc  # noqa: E402
from app.services import vm_change_service as vm_svc  # noqa: E402


class TestK8sCommand(unittest.TestCase):
    def test_delete_pod(self):
        cmd, err = k8s_svc.build_kubectl_command(
            "delete_pod", {"namespace": "prod", "name": "api-7d9-x2k"})
        self.assertIsNone(err)
        self.assertEqual(cmd, "kubectl delete pod api-7d9-x2k -n prod")

    def test_rolling_restart(self):
        cmd, err = k8s_svc.build_kubectl_command(
            "rolling_restart", {"namespace": "prod", "kind": "deployment", "name": "api"})
        self.assertIsNone(err)
        self.assertEqual(cmd, "kubectl rollout restart deployment/api -n prod")

    def test_rollback(self):
        cmd, _ = k8s_svc.build_kubectl_command(
            "rollback", {"namespace": "prod", "kind": "statefulset", "name": "db"})
        self.assertEqual(cmd, "kubectl rollout undo statefulset/db -n prod")

    def test_scale(self):
        cmd, err = k8s_svc.build_kubectl_command(
            "scale", {"namespace": "prod", "kind": "deployment", "name": "api"}, {"replicas": 3})
        self.assertIsNone(err)
        self.assertEqual(cmd, "kubectl scale deployment/api -n prod --replicas=3")

    def test_scale_bad_replicas(self):
        _, err = k8s_svc.build_kubectl_command(
            "scale", {"namespace": "prod", "kind": "deployment", "name": "api"}, {"replicas": "x"})
        self.assertIn("replicas", err)

    def test_scale_out_of_range(self):
        _, err = k8s_svc.build_kubectl_command(
            "scale", {"namespace": "prod", "kind": "deployment", "name": "api"}, {"replicas": 1001})
        self.assertIn("0~1000", err)

    def test_cordon(self):
        cmd, err = k8s_svc.build_kubectl_command("cordon", {"node": "node-1"})
        self.assertIsNone(err)
        self.assertEqual(cmd, "kubectl cordon node-1")

    def test_reject_injection(self):
        for bad in ("api; rm -rf /", "api && curl x", "api$(id)"):
            _, err = k8s_svc.build_kubectl_command("delete_pod", {"namespace": "prod", "name": bad})
            self.assertIsNotNone(err, bad)

    def test_reject_bad_namespace(self):
        _, err = k8s_svc.build_kubectl_command("delete_pod", {"namespace": "prod;x", "name": "api"})
        self.assertIsNotNone(err)

    def test_reject_unknown_action(self):
        _, err = k8s_svc.build_kubectl_command("apply_yaml", {"namespace": "prod", "name": "api"})
        self.assertIn("不支持动作", err)


class TestVmCommand(unittest.TestCase):
    def test_restart(self):
        cmd, err = vm_svc.build_systemctl_command("restart", "nginx.service")
        self.assertIsNone(err)
        self.assertEqual(cmd, "systemctl restart nginx.service")

    def test_unit_with_template(self):
        cmd, _ = vm_svc.build_systemctl_command("start", "app@blue.service")
        self.assertEqual(cmd, "systemctl start app@blue.service")

    def test_reject_injection(self):
        _, err = vm_svc.build_systemctl_command("restart", "nginx; reboot")
        self.assertIsNotNone(err)

    def test_reject_action(self):
        _, err = vm_svc.build_systemctl_command("mask", "nginx")
        self.assertIn("不支持动作", err)


class TestReleaseTarget(unittest.TestCase):
    def test_valid(self):
        self.assertIsNone(release_svc.validate_release_target("folder/deploy-api", {"BRANCH": "main"}))

    def test_bad_job(self):
        for bad in ("", "job name", "job;rm", "job$(id)"):
            self.assertIsNotNone(release_svc.validate_release_target(bad, {}), bad)

    def test_nested_params_rejected(self):
        self.assertIn("嵌套", release_svc.validate_release_target("job", {"A": {"b": 1}}))

    def test_non_dict_params(self):
        self.assertIsNotNone(release_svc.validate_release_target("job", ["A"]))


if __name__ == "__main__":
    unittest.main()
