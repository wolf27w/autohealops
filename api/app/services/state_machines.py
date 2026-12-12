# -*- coding: utf-8 -*-
"""状态机表驱动（A3，2026-12-12）

背景：状态与流转原来散落在服务里手写（`VALID_STATUSES` / `VALID_TRANSITIONS`），
出现过「审批通过写入 in_progress，但状态机没定义 → 工单消失」的问题。

口径：
- 状态、流转、展示文案只在这里定义一次；
- 服务层只调 `machine.ensure(from, to)` / `machine.can(from, to)`；
- 前端通过 `GET /api/v1/meta/state-machine/{name}` 取同一份定义，不再手写按钮。
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class StateMachine:
    name: str
    initial: str
    states: frozenset[str]
    transitions: dict[str, frozenset[str]]
    terminal: frozenset[str]
    labels: dict[str, str]

    def can(self, from_state: str, to_state: str) -> bool:
        return to_state in self.transitions.get(from_state, frozenset())

    def ensure(self, from_state: str, to_state: str) -> None:
        """非法流转抛 ValueError（调用方转成业务错误）。"""
        if to_state not in self.states:
            raise ValueError(f"未知状态：{to_state}")
        if not self.can(from_state, to_state):
            raise ValueError(f"不允许从 {from_state} 流转到 {to_state}")

    def next_states(self, state: str) -> list[str]:
        return sorted(self.transitions.get(state, frozenset()))

    def describe(self) -> dict:
        return {
            "name": self.name,
            "initial": self.initial,
            "states": sorted(self.states),
            "transitions": {k: sorted(v) for k, v in self.transitions.items()},
            "terminal": sorted(self.terminal),
            "labels": dict(self.labels),
        }


# ---------------- 工单 ----------------
TICKET_LABELS = {
    "open": "待受理",
    "pending_approval": "待审批",
    "in_progress": "处理中（审批通过）",
    "processing": "处理中",
    "resolved": "已解决",
    "closed": "已关闭",
}

TICKET = StateMachine(
    name="ticket",
    initial="open",
    states=frozenset(TICKET_LABELS),
    transitions={
        "open": frozenset({"pending_approval", "processing", "resolved", "closed"}),
        # 待审批：通过 → in_progress；驳回 → open；取消 → closed
        "pending_approval": frozenset({"in_progress", "open", "closed"}),
        # 审批已通过、待执行/执行中（审批引擎写入）
        "in_progress": frozenset({"resolved", "closed"}),
        "processing": frozenset({"pending_approval", "resolved", "closed"}),
        "resolved": frozenset({"closed"}),
        "closed": frozenset(),
    },
    terminal=frozenset({"closed"}),
    labels=TICKET_LABELS,
)

MACHINES: dict[str, StateMachine] = {m.name: m for m in (TICKET,)}


def get_machine(name: str) -> StateMachine | None:
    return MACHINES.get((name or "").strip().lower())
