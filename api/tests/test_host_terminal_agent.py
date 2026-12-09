# -*- coding: utf-8 -*-
"""主机交互终端 agent 传输层回归（不依赖真实 SSH/agent）。

运行：cd api && ./.venv/bin/python -m unittest tests.test_host_terminal_agent -v
"""
import asyncio
import json
import unittest
from unittest.mock import patch

from app.services.host_terminal_agent import AgentHostProcess


class TestHostTerminalAgent(unittest.TestCase):
    def test_open_payload_and_output(self):
        seen = {}

        def fake_bidi(cluster_id, method, request_iterator, timeout=None, open_payload=b""):
            seen.update(cluster_id=cluster_id, method=method,
                        payload=json.loads(open_payload.decode()))
            yield b"hello"
            yield b" world"

        async def main():
            with patch("app.hub.bidi_call", side_effect=fake_bidi):
                proc = AgentHostProcess(7, "vm-1-key", 100, 30)
                first = await asyncio.wait_for(proc.stdout.read(8192), timeout=2)
                second = await asyncio.wait_for(proc.stdout.read(8192), timeout=2)
                third = await asyncio.wait_for(proc.stdout.read(8192), timeout=2)
                proc.close()
                await proc.wait_closed()
                return first, second, third

        first, second, third = asyncio.run(main())
        self.assertEqual(first + second, b"hello world")
        self.assertEqual(third, b"")
        self.assertEqual(seen["cluster_id"], 7)
        self.assertEqual(seen["method"], "HostTerminalStream")
        self.assertEqual(seen["payload"], {"key": "vm-1-key", "cols": 100, "rows": 30, "term": "xterm-256color"})


if __name__ == "__main__":
    unittest.main()
