"""Reads stay in the configured workspace, and loopback never goes through a proxy."""

from __future__ import annotations

import json
import os
import threading
import unittest
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from support import FakeClient, Memory, client, commands, hooks, make_plane, tools

_PROXY_NAMES = ("http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY")


def _workspaces(calls):
    return {
        path.split("?")[0]: urllib.parse.parse_qs(urllib.parse.urlparse(path).query).get("workspaceId")
        for _method, path, _body in calls
    }


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        self.fake = FakeClient()
        self.plane = make_plane(self.fake, workspace_id="team a&b")

    def assert_scoped(self, *paths):
        self.assertEqual(_workspaces(self.fake.calls), {path: ["team a&b"] for path in paths})

    def test_the_prompt_context_reads_the_configured_workspace(self):
        hooks.pre_llm_call(self.plane, Memory())
        self.assert_scoped("/events")

    def test_the_decision_prompt_reads_the_configured_workspace(self):
        for tool, key, path in (
            ("ef_approve_action", "actionId", "/actions"),
            ("ef_approve_forge", "forgeId", "/forge"),
        ):
            with self.subTest(path=path):
                self.fake.calls.clear()
                hooks.pre_tool_call(
                    tool_name=tool,
                    args={key: "11111111-1111-1111-1111-111111111111", "approved": True},
                    open_plane=lambda: self.plane,
                )
                self.assert_scoped(path)

    def test_slash_commands_read_the_configured_workspace(self):
        commands.handle_command(self.plane, "events")
        self.assert_scoped("/events")
        self.fake.calls.clear()
        self.fake.routes[("GET", "/events")] = [{"id": "e1", "workspaceId": "team a&b"}]
        commands.handle_command(self.plane, "replay e1")
        self.assert_scoped("/events", "/runs", "/actions", "/audit")

    def test_read_tools_default_to_the_configured_workspace(self):
        for handler, path in (
            (tools.list_events, "/events"),
            (tools.list_pending_actions, "/actions"),
            (tools.list_workflows, "/workflows"),
        ):
            with self.subTest(path=path):
                self.fake.calls.clear()
                handler(self.plane, {})
                self.assert_scoped(path)
                self.fake.calls.clear()
                handler(self.plane, {"workspaceId": "other"})
                self.assertEqual(_workspaces(self.fake.calls), {path: ["other"]})


class _Server:
    def __init__(self, test):
        seen = self.seen = []

        class _Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append((self.path, self.headers.get("authorization")))
                body = json.dumps({"ok": True}).encode()
                self.send_response(200)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        test.addCleanup(server.server_close)
        test.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_address[1]}"


class ProxyTest(unittest.TestCase):
    def setUp(self):
        self.proxy = _Server(self)
        environment = {
            key: value
            for key, value in os.environ.items()
            if key.lower() not in {"no_proxy", "request_method"}
        }
        environment.update({name: self.proxy.url for name in _PROXY_NAMES})
        patcher = mock.patch.dict(os.environ, environment, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_a_loopback_request_and_its_token_skip_the_proxy(self):
        plane = _Server(self)
        for host in ("127.0.0.1", "localhost"):
            with self.subTest(host=host):
                url = plane.url.replace("127.0.0.1", host)
                body = client.ControlPlaneClient(url, token="secret", timeout=5).health()
                self.assertEqual(body, {"ok": True})
        self.assertEqual(self.proxy.seen, [])
        self.assertEqual(plane.seen, [("/health", "Bearer secret")] * 2)

    def test_the_ipv6_loopback_gets_no_proxy(self):
        self.assertEqual(_proxies("http://[::1]:4310"), {})

    def test_other_hosts_still_use_the_proxy(self):
        self.assertEqual(_proxies("https://plane.example")["https"], self.proxy.url)

    def test_loopback_still_refuses_redirects(self):
        handlers = client._opener("http://127.0.0.1:4310").handlers
        self.assertTrue(any(isinstance(item, client._RejectRedirects) for item in handlers))


def _proxies(base_url):
    found = {}
    for handler in client._opener(base_url).handlers:
        if isinstance(handler, urllib.request.ProxyHandler):
            found.update(handler.proxies)
    return found


if __name__ == "__main__":
    unittest.main()
