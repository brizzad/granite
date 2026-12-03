"""Minimal Model Context Protocol server framework (stdio, JSON-RPC 2.0, newline-delimited). Stdlib only.

    srv = Server("clover-x", "0.2.0", instructions="...")
    @srv.tool("name", "description", {"arg": {"type": "string"}}, required=["arg"], read_only=True)
    def name(args): return "text"            # or mcplib.image(png_bytes), or a list of content items
    srv.run()
"""
from __future__ import annotations

import base64
import json
import sys
import threading
import time
import traceback
from typing import Callable

PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
MAX_TEXT = 80_000
_CALL_CTX = threading.local()


def current_cancel_event() -> threading.Event:
    """Return the cooperative cancellation event for the current MCP tool call (or a never-set dummy event)."""
    ev = getattr(_CALL_CTX, "cancel_event", None)
    return ev if ev is not None else threading.Event()


class ToolError(Exception):
    """Raise inside a tool to return an error result (isError) to the model."""


def text(s: str) -> dict:
    s = str(s)
    return {"type": "text", "text": s if len(s) <= MAX_TEXT else s[:MAX_TEXT] + "\n[truncated]"}


def image(data: bytes, mime: str = "image/png") -> dict:
    return {"type": "image", "data": base64.b64encode(data).decode(), "mimeType": mime}


class Server:
    def __init__(self, name: str, version: str, instructions: str = ""):
        self.info = {"name": name, "version": version}
        self.instructions = instructions
        self.tools: dict[str, dict] = {}
        self.handlers: dict[str, Callable] = {}
        self.out_lock = threading.Lock()
        self.cancel_lock = threading.Lock()
        self.inflight_cancels: dict = {}
        self.dynamic: Callable[[], list[dict]] | None = None       # extra tools (e.g. hub-proxied)
        self.dynamic_call: Callable[[str, dict], list | None] | None = None
        self.client_caps: dict = {}
        self.categories: dict = {}                     # tool -> AI-permission category (or args -> category)

    def tool(self, name: str, description: str, props: dict | None = None, required: list[str] | None = None,
             read_only: bool = False, destructive: bool = False, open_world: bool = False,
             category=None):
        """category: AI-permission category (clover_aipolicy) checked before every call of this tool, or a
        function args -> category | None for tools whose read-only actions need no permission."""
        def deco(fn):
            if category:
                self.categories[name] = category
            self.tools[name] = {"name": name, "description": description,
                                "inputSchema": {"type": "object", "properties": props or {}, "required": required or [],
                                                "additionalProperties": False},
                                "annotations": {"readOnlyHint": read_only, "destructiveHint": destructive,
                                                "openWorldHint": open_world}}
            self.handlers[name] = fn
            return fn
        return deco

    def gate(self, name: str, args: dict) -> None:
        """Apply the user's/administrator's AI permission policy (allow / confirm on screen / deny)."""
        import clover_aipolicy
        cat = self.categories[name]
        cat = cat(args) if callable(cat) else cat
        if not cat:
            return
        try:
            clover_aipolicy.check(self.info["name"], name, cat, args)
        except clover_aipolicy.Denied as e:
            raise ToolError(str(e)) from None

    # -- transport
    def send(self, msg: dict) -> None:
        with self.out_lock:
            try:
                sys.stdout.write(json.dumps(msg) + "\n")
                sys.stdout.flush()
            except (BrokenPipeError, OSError):
                pass

    def notify_tools_changed(self) -> None:
        self.send({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"})

    def all_tools(self) -> list[dict]:
        return list(self.tools.values()) + (self.dynamic() if self.dynamic else [])

    def call(self, name: str, args: dict) -> dict:
        try:
            if name in self.handlers:
                spec = self.tools[name]["inputSchema"]
                missing = [r for r in spec["required"] if r not in args]
                if missing:
                    raise ToolError(f"missing argument(s): {', '.join(missing)}")
                if name in self.categories:
                    self.gate(name, args)
                res = self.handlers[name](args)
            elif self.dynamic_call:
                res = self.dynamic_call(name, args)
                if res is None:
                    raise ToolError(f"unknown tool: {name}")
            else:
                raise ToolError(f"unknown tool: {name}")
            if isinstance(res, dict) and "content" in res:          # already a full MCP result (proxied)
                return res
            content = [text(res)] if isinstance(res, str) else ([res] if isinstance(res, dict) else list(res))
            return {"content": content, "isError": False}
        except ToolError as e:
            return {"content": [text(str(e))], "isError": True}
        except Exception as e:  # noqa: BLE001 — report tool failures to the model instead of crashing
            return {"content": [text(f"error: {e}\n{traceback.format_exc(limit=3)}")], "isError": True}

    def handle(self, msg: dict) -> dict | None:
        if not isinstance(msg, dict):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "invalid request"}}
        method, mid = msg.get("method"), msg.get("id")
        raw_params = msg.get("params")
        if raw_params is not None and not isinstance(raw_params, dict):
            if mid is None:
                return None
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "params must be an object"}}
        p = raw_params or {}
        if mid is None:
            if method == "notifications/cancelled":
                req_id = p.get("requestId")
                with self.cancel_lock:
                    ev = self.inflight_cancels.get(req_id)
                if ev is not None:
                    ev.set()
            return None
        if method == "initialize":
            caps = p.get("capabilities")
            self.client_caps = caps if isinstance(caps, dict) else {}
            v = p.get("protocolVersion")
            return {"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": v if v in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
                "capabilities": {"tools": {"listChanged": True}}, "serverInfo": self.info,
                "instructions": self.instructions}}
        if method == "ping":
            return {"jsonrpc": "2.0", "id": mid, "result": {}}
        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": mid, "result": {"tools": self.all_tools()}}
        if method == "tools/call":
            name = p.get("name")
            if not isinstance(name, str) or (name not in self.handlers and not self.dynamic_call):
                return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"unknown tool: {name}"}}
            raw_args = p.get("arguments")
            if raw_args is not None and not isinstance(raw_args, dict):
                return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "arguments must be an object"}}
            return {"jsonrpc": "2.0", "id": mid, "result": self.call(name, raw_args or {})}
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}

    def _respond(self, msg: dict, cancel_event: threading.Event | None = None) -> None:
        mid = msg.get("id")
        _CALL_CTX.cancel_event = cancel_event or threading.Event()
        try:
            resp = self.handle(msg)
            if resp:
                self.send(resp)
        finally:
            _CALL_CTX.cancel_event = None
            if mid is not None:
                with self.cancel_lock:
                    self.inflight_cancels.pop(mid, None)

    def run(self) -> int:
        # Windows defaults stdio to the legacy ANSI codepage (e.g. cp1252) and CRLF,
        # which crashes on emojis or confuses strict JSON-RPC parsers. Force UTF-8 & LF.
        for stream in (sys.stdin, sys.stdout, sys.stderr):
            if hasattr(stream, "reconfigure"):
                try:
                    if stream is sys.stdout:
                        stream.reconfigure(encoding="utf-8", errors="replace", newline="\n")
                    else:
                        stream.reconfigure(encoding="utf-8", errors="replace")
                except Exception:
                    pass
        workers: list[threading.Thread] = []
        try:
            self._loop(workers)
        finally:
            with self.cancel_lock:
                for ev in self.inflight_cancels.values():
                    ev.set()
            deadline = time.monotonic() + 5.0
            for t in workers:
                remaining = max(0.0, deadline - time.monotonic())
                if remaining <= 0.0:
                    break
                t.join(timeout=remaining)
        return 0

    def _loop(self, workers: list) -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                self.send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
                continue
            batch = msg if isinstance(msg, list) else [msg]
            for m in batch:
                if not isinstance(m, dict):
                    self.send({"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "invalid request"}})
                    continue
                if m.get("method") == "tools/call":   # tool calls may be slow: don't block pings/other calls
                    ev = threading.Event()
                    if m.get("id") is not None:
                        with self.cancel_lock:
                            self.inflight_cancels[m["id"]] = ev
                    t = threading.Thread(target=self._respond, args=(m, ev), daemon=True)
                    t.start()
                    workers[:] = [w for w in workers if w.is_alive()] + [t]
                else:
                    self._respond(m)
