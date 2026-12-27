"""``/eventforge match`` and the spawn prompt."""

from __future__ import annotations

import sys
import unittest

from support import PACKAGE, FakeClient, commands, hooks, make_plane

matching = sys.modules[f"{PACKAGE}.matching"]

WORKFLOW = "11111111-1111-1111-1111-111111111111"
EVENT = "22222222-2222-2222-2222-222222222222"

event = {
    "id": EVENT,
    "workspaceId": "demo-workspace",
    "projectId": "p",
    "provider": "github",
    "topic": "check_run",
    "repository": "sinequix/eventforge",
    "payload": {"check_run": {"conclusion": "failure"}, "action": "completed", "n": 1},
}
workflow = {
    "id": WORKFLOW,
    "workspaceId": "demo-workspace",
    "projectId": "p",
    "name": "Investigate CI",
    "enabled": True,
    "trigger": {"provider": "github", "topic": "check_run"},
    "filters": {"check_run.conclusion": "failure"},
}


class MatchTest(unittest.TestCase):
    def test_follows_the_core_rules(self):
        self.assertTrue(matching.fits(workflow, event))
        self.assertTrue(matching.fits({**workflow, "filters": {"action": ["completed"]}}, event))
        for change in (
            {"enabled": False},
            {"projectId": "other"},
            {"filters": {"check_run.conclusion": "success"}},
            {"filters": {"missing": None}},
            {"filters": {"n": True}},
        ):
            with self.subTest(change=change):
                self.assertFalse(matching.fits({**workflow, **change}, event))

    def test_the_command_lists_only_fitting_workflows(self):
        other = {**workflow, "id": "other", "enabled": False}
        fake = FakeClient(
            routes={("GET", "/events"): [event], ("GET", "/workflows"): [workflow, other]}
        )
        text = commands.handle_command(make_plane(fake), f"match {EVENT}")
        self.assertIn(WORKFLOW, text)
        self.assertNotIn("- other", text)
        self.assertEqual({call[0] for call in fake.calls}, {"GET"})

    def test_the_spawn_prompt_names_the_workflow_and_repository(self):
        fake = FakeClient(
            routes={("GET", "/events"): [event], ("GET", "/workflows"): [workflow]}
        )
        directive = hooks.pre_tool_call(
            tool_name="ef_spawn_subagent",
            args={"workflowId": WORKFLOW, "eventId": EVENT},
            open_plane=lambda: make_plane(fake),
        )
        self.assertIn('"Investigate CI"', directive["message"])
        self.assertIn('"sinequix/eventforge"', directive["message"])


if __name__ == "__main__":
    unittest.main()
