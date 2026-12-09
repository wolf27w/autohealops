# -*- coding: utf-8 -*-
"""主机交互式终端的 agent 传输层（R4）。

agent 在集群内建立 SSH PTY，平台通过隧道收发字节；凭据仍只在 agent 侧。
本模块提供一个「伪 asyncssh process」，尽量保持 host_terminal 现有录屏/命令拦截/审计逻辑不变。
"""
from __future__ import annotations

import asyncio
import base64
import json
import queue
import threading


_END = object()


class _AgentStdout:
    def __init__(self, q: asyncio.Queue):
        self._q = q

    async def read(self, _n: int = 8192) -> bytes:
        item = await self._q.get()
        if item is _END:
            return b""
        if isinstance(item, Exception):
            raise item
        return item


class _AgentStdin:
    def __init__(self, proc: "AgentHostProcess"):
        self._proc = proc

    def write(self, data: bytes) -> None:
        self._proc.write(data)


class AgentHostProcess:
    """把 agent 的 HostTerminalStream 包装成 host_terminal 需要的 proc 接口。"""

    def __init__(self, cluster_id: int, key: str, cols: int, rows: int,
                 term: str = "xterm-256color"):
        if not cluster_id or not key:
            raise RuntimeError("agent 主机缺少集群/key 归属信息")
        self._cluster_id = int(cluster_id)
        self._key = key
        self._in_q: queue.Queue = queue.Queue()
        self._out_q: asyncio.Queue = asyncio.Queue()
        self._loop = asyncio.get_running_loop()
        self._done = asyncio.Event()
        self._closed = False
        self.stdout = _AgentStdout(self._out_q)
        self.stdin = _AgentStdin(self)
        self._open_payload = json.dumps({
            "key": key, "cols": int(cols or 120), "rows": int(rows or 32), "term": term,
        }, ensure_ascii=False).encode()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _requests(self):
        while True:
            item = self._in_q.get()
            if item is None:
                yield json.dumps({"type": "close"}).encode()
                return
            yield item

    def _run(self) -> None:
        try:
            from app.clients.executor_client import _gateway_bidi_call
            for raw in _gateway_bidi_call(
                self._cluster_id, "HostTerminalStream", self._requests(),
                open_payload=self._open_payload,
            ):
                data = raw if isinstance(raw, (bytes, bytearray)) else bytes(raw)
                self._loop.call_soon_threadsafe(self._out_q.put_nowait, bytes(data))
        except Exception as e:  # noqa: BLE001
            self._loop.call_soon_threadsafe(self._out_q.put_nowait, e)
        finally:
            self._loop.call_soon_threadsafe(self._out_q.put_nowait, _END)
            self._loop.call_soon_threadsafe(self._done.set)

    def write(self, data: bytes) -> None:
        if self._closed:
            return
        self._in_q.put(json.dumps({
            "type": "input", "data": base64.b64encode(data).decode("ascii"),
        }).encode())

    def change_terminal_size(self, cols: int, rows: int) -> None:
        if self._closed:
            return
        self._in_q.put(json.dumps({"type": "resize", "cols": int(cols), "rows": int(rows)}).encode())

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._in_q.put(None)

    async def wait_closed(self) -> None:
        try:
            await asyncio.wait_for(self._done.wait(), timeout=5)
        except asyncio.TimeoutError:
            pass


class AgentConn:
    """伪 asyncssh connection：host_terminal 的 finally 只需要 close/wait_closed。"""

    def __init__(self, proc: AgentHostProcess):
        self._proc = proc

    def close(self) -> None:
        self._proc.close()

    async def wait_closed(self) -> None:
        await self._proc.wait_closed()
