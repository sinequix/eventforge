"""The approval gate covers every side effect and fails closed."""

from __future__ import annotations

import unittest
from unittest import mock

from support import FakeClient, Memory, hooks, make_plane, plugin, tools

SIDE_EFFECT_TOOLS = (
    "ef_listen_for_webhook",
    "ef_emit_event",
    "ef_spawn_subagent",
    "ef_approve_action",
    "ef_forge_mcp",
    "ef_approve_forge",
)

# Sample arguments that let each read-only handler reach the control plane.
READ_ONLY_ARGS = {
    "ef_query_memory": {"query": "health check"},
    "ef_list_events": {},
    "ef_list_runs": {},
    "ef_list_audit": {},
    "ef_list_pending_actions": {},
    "ef_list_workflows": {},
    "ef_read_connector": {"forgeId": "11111111-1111-1111-1111-111111111111"},
    "ef_get_event": {"eventId": "11111111-1111-1111-1111-111111111111"},
}

MALFORMED_ARGS = (None, "approve", ["actionId"], 7, object())

ACTION_ID = "11111111-1111-1111-1111-111111111111"


class _Ctx:
    def __init__(self):
        self.hooks = {}
        self.state = Memory()

    def register_tool(self, **kwargs):
        pass

    def register_hook(self, name, callback):
        self.hooks[name] = callback

    def register_command(self, name, **kwargs):
        pass

    def register_skill(self, name, path, **kwargs):
        pass


def _registered_gate():
    ctx = _Ctx()
    plugin.register(ctx)
    return ctx.hooks["pre_tool_call"]


class ApprovalGateTest(unittest.TestCase):
    def assert_asks(self, directive, name):
        self.assertIsNotNone(directive, f"{name} ran without an approval prompt")
        self.assertEqual(directive["action"], "approve")
        self.assertIn(name, directive["message"])
        self.assertTrue(directive["rule_key"].startswith(name))

    def test_every_side_effect_tool_asks(self):
        gate = _registered_gate()
        for name in SIDE_EFFECT_TOOLS:
            with self.subTest(tool=name):
                self.assert_asks(gate(tool_name=name, args={}), name)

    def test_every_registered_tool_is_classified(self):
        names = {spec.name for spec in tools.TOOL_SPECS}
        self.assertEqual(names, set(SIDE_EFFECT_TOOLS) | set(READ_ONLY_ARGS))
        for spec in tools.TOOL_SPECS:
            with self.subTest(tool=spec.name):
                self.assertIs(spec.side_effect, spec.name in SIDE_EFFECT_TOOLS)
                self.assertIs(spec.name in tools.APPROVAL_TOOLS, spec.side_effect)

    def test_a_new_tool_cannot_skip_classification(self):
        with self.assertRaises(TypeError):
            tools.ToolSpec("ef_new_tool", {}, lambda plane, args: "")

    def test_read_only_handlers_only_send_get(self):
        for spec in tools.TOOL_SPECS:
            if spec.name not in READ_ONLY_ARGS:
                continue
            with self.subTest(tool=spec.name):
                fake = FakeClient()
                spec.handler(make_plane(fake), READ_ONLY_ARGS[spec.name])
                self.assertTrue(fake.calls)
                self.assertEqual({method for method, _path, _body in fake.calls}, {"GET"})

    def test_malformed_arguments_still_ask(self):
        gate = _registered_gate()
        for name in SIDE_EFFECT_TOOLS:
            for args in MALFORMED_ARGS:
                with self.subTest(tool=name, args=type(args).__name__):
                    self.assert_asks(gate(tool_name=name, args=args), name)

    def test_a_failure_while_building_the_prompt_still_asks(self):
        gate = _registered_gate()
        with mock.patch.object(plugin, "pre_tool_call", side_effect=RuntimeError("boom")):
            for name in SIDE_EFFECT_TOOLS:
                with self.subTest(tool=name):
                    self.assert_asks(gate(tool_name=name, args={}), name)
            self.assertIsNone(gate(tool_name="ef_list_events", args={}))
            self.assertIsNone(gate(tool_name="terminal", args={}))

    def test_an_argument_that_cannot_be_printed_still_asks(self):
        class _Unprintable:
            def __str__(self):
                raise ValueError("no text")

            __repr__ = __str__

        gate = _registered_gate()
        directive = gate(tool_name="ef_approve_action", args={"actionId": _Unprintable()})
        self.assert_asks(directive, "ef_approve_action")

    def test_read_only_and_foreign_tools_are_not_gated(self):
        gate = _registered_gate()
        for name in [*READ_ONLY_ARGS, "terminal"]:
            for args in ({}, *MALFORMED_ARGS):
                with self.subTest(tool=name, args=type(args).__name__):
                    self.assertIsNone(gate(tool_name=name, args=args))

    def test_an_always_allow_never_carries_past_an_unreadable_decision(self):
        found = {"id": ACTION_ID, "version": 1, "generatedFiles": [{"path": "a", "content": "b"}]}
        fake = FakeClient(routes={("GET", "/actions"): [found], ("GET", "/forge"): [found]})

        def ask(name, args):
            return hooks.pre_tool_call(
                tool_name=name, args=args, open_plane=lambda: make_plane(fake)
            )["rule_key"]

        for name, key in (("ef_approve_action", "actionId"), ("ef_approve_forge", "forgeId")):
            with self.subTest(tool=name):
                valid = ask(name, {key: ACTION_ID, "approved": True})
                self.assertEqual(valid, ask(name, {key: ACTION_ID, "approved": True}))
                unreadable = [
                    ask(name, args)
                    for args in (
                        {},
                        {},
                        None,
                        {key: "", "approved": True},
                        {key: "not-an-id", "approved": True},
                    )
                ]
                self.assertEqual(len(set(unreadable)), len(unreadable))
                self.assertNotIn(valid, unreadable)


if __name__ == "__main__":
    unittest.main()
