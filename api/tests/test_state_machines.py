# -*- coding: utf-8 -*-
"""状态机表驱动单测（纯逻辑，不连库）。"""
import unittest

from app.services.state_machines import MACHINES, TICKET, get_machine


class TestTicketStateMachine(unittest.TestCase):
    def test_initial_and_states(self):
        self.assertEqual(TICKET.initial, "open")
        self.assertIn("pending_approval", TICKET.states)
        self.assertIn("in_progress", TICKET.states)
        self.assertIn("closed", TICKET.terminal)

    def test_valid_transitions(self):
        for frm, to in [
            ("open", "pending_approval"),
            ("open", "processing"),
            ("pending_approval", "in_progress"),
            ("pending_approval", "open"),
            ("in_progress", "resolved"),
            ("processing", "resolved"),
            ("resolved", "closed"),
        ]:
            self.assertTrue(TICKET.can(frm, to), f"{frm}->{to} 应允许")

    def test_invalid_transitions(self):
        for frm, to in [
            ("closed", "open"),
            ("resolved", "open"),
            ("in_progress", "open"),
            ("open", "unknown"),
        ]:
            self.assertFalse(TICKET.can(frm, to), f"{frm}->{to} 应禁止")

    def test_ensure_raises(self):
        with self.assertRaises(ValueError):
            TICKET.ensure("closed", "open")
        with self.assertRaises(ValueError):
            TICKET.ensure("open", "bogus")
        TICKET.ensure("open", "processing")  # 合法不抛

    def test_next_states_sorted(self):
        self.assertEqual(TICKET.next_states("open"),
                         ["closed", "pending_approval", "processing", "resolved"])
        self.assertEqual(TICKET.next_states("closed"), [])

    def test_describe(self):
        d = TICKET.describe()
        self.assertEqual(d["name"], "ticket")
        self.assertIn("open", d["states"])
        self.assertEqual(d["labels"]["pending_approval"], "待审批")

    def test_registry(self):
        self.assertIs(get_machine("ticket"), TICKET)
        self.assertIsNone(get_machine("nope"))
        self.assertEqual(set(MACHINES), {"ticket"})


if __name__ == "__main__":
    unittest.main()
