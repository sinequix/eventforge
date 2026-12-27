"""An always-allow covers one target, and the prompt names it."""

from __future__ import annotations

import unittest

from support import FakeClient, hooks, make_plane

WORKFLOW = "11111111-1111-1111-1111-111111111111"
EVENT = "22222222-2222-2222-2222-222222222222"

CALLS = {
    "ef_emit_event": (
        {"topic": "check_run", "payload": {}},
        ({"topic": "issues"}, {"provider": "github"}, {"workspaceId": "other"}, {"projectId": "p2"}),
    ),
    "ef_spawn_subagent": (
        {"workflowId": WORKFLOW, "eventId": EVENT},
        ({"workflowId": EVENT}, {"eventId": WORKFLOW}),
    ),
    "ef_forge_mcp": (
        {"prompt": "Read deployment status"},
        ({"prompt": "Read billing status"}, {"workspaceId": "other"}),
    ),
    "ef_listen_for_webhook": ({"provider": "github"}, ({"provider": "sentry"},)),
}


class TargetKeyTest(unittest.TestCase):
    def ask(self, name, args, **overrides):
        plane = make_plane(FakeClient(), **overrides)
        return hooks.pre_tool_call(tool_name=name, args=args, open_plane=lambda: plane)

    def test_the_key_follows_the_target_and_never_matches_the_old_bare_name(self):
        for name, (args, changes) in CALLS.items():
            with self.subTest(tool=name):
                key = self.ask(name, args)["rule_key"]
                self.assertEqual(self.ask(name, dict(args))["rule_key"], key)
                self.assertNotEqual(key, name)
                for change in changes:
                    self.assertNotEqual(self.ask(name, {**args, **change})["rule_key"], key, change)

    def test_the_key_follows_the_configured_workspace_and_plane(self):
        args = {"topic": "check_run", "payload": {}}
        key = self.ask("ef_emit_event", args)["rule_key"]
        for override in ({"workspace_id": "other"}, {"api_url": "https://plane.example.test"}):
            with self.subTest(override=override):
                self.assertNotEqual(self.ask("ef_emit_event", args, **override)["rule_key"], key)

    def test_the_prompt_names_the_target(self):
        message = self.ask("ef_emit_event", {"topic": "check_run", "payload": {}})["message"]
        for expected in ('"check_run"', '"custom"', '"demo-workspace"', '"eventforge-demo-service"'):
            self.assertIn(expected, message)
        self.assertIn('"github"', self.ask("ef_listen_for_webhook", {"provider": "github"})["message"])

    def test_an_unreadable_target_is_never_reusable(self):
        for name in CALLS:
            with self.subTest(tool=name):
                self.assertNotEqual(self.ask(name, {})["rule_key"], self.ask(name, {})["rule_key"])


if __name__ == "__main__":
    unittest.main()
