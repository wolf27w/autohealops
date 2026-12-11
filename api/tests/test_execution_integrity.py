"""执行闭环回归：所有外部执行、数据库和模型调用均替换为 mock。"""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.services import action_verify, autonomy_gate, convergence_service, plan_runner


class PlanIntegrity(unittest.TestCase):
    def test_mixed_order_and_global_indices(self):
        order = []
        def shell(cluster, plan, body, trace):
            for i, step in enumerate(json.loads(body)['steps']):
                order.append(step['command'])
                yield {'step_index': i, 'success': True}
            yield {'step_index': -1, 'success': True, 'finished': True}
        def platform(*args):
            order.append('platform')
            return True, 'ok'
        with patch.object(plan_runner.executor_client, 'execute_plan', shell), patch.object(plan_runner, '_run_platform_action', platform):
            out = plan_runner.run_plan(1, 1, json.dumps({'steps': [
                {'command': 'prepare'}, {'platform_action': 'update_probe'}, {'command': 'finish'}]}))
        self.assertEqual(order, ['prepare', 'platform', 'finish'])
        self.assertEqual([p['step_index'] for p in out if p['step_index'] >= 0], [0, 1, 2])
        self.assertEqual(sum(bool(p['finished']) for p in out), 1)

    def test_failure_stops_platform_and_rolls_back_only_successes(self):
        steps = [{'command': 'a', 'rollback_command': 'undo a'},
                 {'command': 'b', 'rollback_command': 'undo b'}, {'platform_action': 'update_probe'}]
        with patch.object(plan_runner.executor_client, 'execute_plan', return_value=iter([
            {'step_index': 0, 'success': True}, {'step_index': 1, 'success': False, 'message': 'failed'}
        ])), patch.object(plan_runner, '_run_platform_action') as platform, patch.object(
            plan_runner.executor_client, 'rollback_plan', return_value={'success': True}) as rollback, patch.object(
            plan_runner, 'AUTO_ROLLBACK_ON_FAILURE', True):
            out = plan_runner.run_plan(1, 1, json.dumps({'steps': steps}))
        platform.assert_not_called()
        self.assertEqual(json.loads(rollback.call_args.args[2])['steps'], steps[:1])
        self.assertTrue(plan_runner.execution_error(out))

    def test_empty_stream_is_not_success(self):
        with patch.object(plan_runner.executor_client, 'execute_plan', return_value=iter([])):
            out = plan_runner.run_plan(1, 1, '{"steps":[{"command":"check"}]}')
        self.assertTrue(plan_runner.execution_error(out))
        self.assertTrue(plan_runner.execution_error([]))

    def test_control_failure_is_not_ignored(self):
        self.assertTrue(plan_runner.execution_error([{'step_index': -1, 'success': False}]))


class VerificationIntegrity(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.alert = SimpleNamespace(cluster_id=1, namespace='ns', resource_name='web-old', resource_type='pod', deployment_name='web')

    async def test_action_resolves_rule_and_replacement_workload(self):
        with patch.object(action_verify, '_list_workload_pods', AsyncMock(return_value=[
            {'name': 'web-new', 'phase': 'Running', 'ready': True}])) as pods:
            ok, _, _ = await action_verify.verify_action('rebuild_pod', self.alert)
        self.assertTrue(ok)
        pods.assert_awaited_once_with(1, 'ns', 'web')

    async def test_delete_transport_error_is_not_success(self):
        from app.clients.executor_client import executor_client
        with patch.object(executor_client, 'acall', AsyncMock(return_value={'success': False, 'error': 'timeout'})):
            ok, _, _ = await action_verify.verify_action('delete_stuck_pod', self.alert)
        self.assertFalse(ok)

    async def test_delete_requires_successful_absence_check(self):
        from app.clients.executor_client import executor_client
        with patch.object(executor_client, 'acall', AsyncMock(return_value={'success': True, 'pods': []})):
            ok, _, _ = await action_verify.verify_action('delete_stuck_pod', self.alert)
        self.assertTrue(ok)

    async def test_unknown_verifier_fails_closed(self):
        ok, _, _ = await action_verify.verify_action('drain_traffic', self.alert)
        self.assertFalse(ok)

    def test_missing_readiness_is_not_ready(self):
        self.assertFalse(action_verify._pods_ready([{'phase': 'Running'}])[0])

    async def test_convergence_respects_requested_threshold(self):
        with patch.object(convergence_service.run_service, 'get_run', AsyncMock(return_value={'resource_type': 'k8s'})), patch.object(
            convergence_service.evidence_service, 'list_findings', AsyncMock(return_value={'items': [], 'total': 0})):
            result = await convergence_service.converge(1, threshold=95)
        self.assertEqual(result['assessment']['threshold'], 95)


class AuthorizationIntegrity(unittest.TestCase):
    def test_override_does_not_bypass_confidence_floor(self):
        for confidence in (None, 0.01, float('nan'), float('inf')):
            with self.subTest(confidence=confidence):
                result = autonomy_gate.evaluate(action_key='rebuild_pod', confidence=confidence,
                    env='prod', user_impacting=False, mode='assist', overrides={'rebuild_pod': {'prod': 'auto'}})
                self.assertEqual(result['decision'], 'manual')

    def test_valid_override_still_works(self):
        result = autonomy_gate.evaluate(action_key='rebuild_pod', confidence=.95,
            env='prod', user_impacting=False, mode='assist', overrides={'rebuild_pod': {'prod': 'auto'}})
        self.assertEqual(result['decision'], 'auto')


class ApprovalIntegrity(unittest.IsolatedAsyncioTestCase):
    async def _execute(self, progress, verified):
        from contextlib import ExitStack
        from unittest.mock import MagicMock
        from app.models import RepairPlan, Alert, AIDiagnosisResult
        from app.services import approval_service, alert_auto_service
        plan = SimpleNamespace(id=1, status='pending', alert_id=2, diagnosis_id=3,
                               trace_id='trace', plan_json='{"steps":[{"command":"repair"}]}')
        alert = SimpleNamespace(id=2, cluster_id=1, fault_type='OOMKilled', namespace='ns',
                                resource_name='web', resource_type='pod', status='pending', message='')
        approval = SimpleNamespace(id=4, status='approved', params_hash='', approved_by='[]')
        diag = SimpleNamespace(diagnosis_json='{"root_cause":"cause","suggestions":["fix"]}')
        session = AsyncMock()
        session.__aenter__.return_value = session
        first = MagicMock(); first.scalar_one_or_none.return_value = plan
        following = MagicMock(); following.scalar_one_or_none.return_value = approval
        session.execute.side_effect = [first, following, following]
        async def get(model, key):
            return {RepairPlan: plan, Alert: alert, AIDiagnosisResult: diag}.get(model)
        session.get.side_effect = get
        knowledge = AsyncMock()
        async def verify(*args):
            self.assertEqual(plan.status, 'executing')
            knowledge.assert_not_awaited()
            return verified, 'verification'
        verifier = AsyncMock(side_effect=verify)
        with ExitStack() as stack:
            stack.enter_context(patch.object(approval_service, 'async_session', return_value=session))
            stack.enter_context(patch.object(plan_runner, 'run_plan', return_value=progress))
            stack.enter_context(patch.object(alert_auto_service, 'verify_repair_outcome', verifier))
            stack.enter_context(patch.object(alert_auto_service, 'record_repair_verification', AsyncMock()))
            stack.enter_context(patch.object(approval_service.knowledge_service, 'add_knowledge', knowledge))
            stack.enter_context(patch.object(approval_service, '_notify_manual_required', AsyncMock()))
            stack.enter_context(patch.object(approval_service, '_writeback_approval', AsyncMock()))
            stack.enter_context(patch.object(approval_service.audit_service, 'create_audit_record', AsyncMock()))
            stack.enter_context(patch.object(approval_service.notification_service, 'send_repair_complete_notification', AsyncMock()))
            from app.services import diagnosis_feedback_service
            stack.enter_context(patch.object(diagnosis_feedback_service, 'implicit_feedback', AsyncMock()))
            await approval_service.execute_approved_plan(1)
        return plan, alert, knowledge, verifier

    async def test_returned_failure_does_not_enter_verification(self):
        plan, alert, kb, verify = await self._execute([{'step_index': 0, 'success': False}], True)
        self.assertEqual(plan.status, 'failed')
        self.assertEqual(alert.status, 'pending')
        kb.assert_not_awaited()
        verify.assert_not_awaited()

    async def test_unavailable_verification_keeps_alert_open(self):
        plan, alert, kb, _ = await self._execute([{'step_index': 0, 'success': True}], None)
        self.assertEqual(plan.status, 'failed')
        self.assertEqual(alert.status, 'pending')
        self.assertTrue(alert.manual_required)
        kb.assert_not_awaited()

    async def test_knowledge_only_after_verified_recovery(self):
        plan, alert, kb, verify = await self._execute([{'step_index': 0, 'success': True}], True)
        self.assertEqual(plan.status, 'completed')
        self.assertEqual(alert.status, 'resolved')
        verify.assert_awaited_once()
        kb.assert_awaited_once()
