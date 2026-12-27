"""Workflow, spawn and decision results are bounded; command rows have no live links."""

from __future__ import annotations

import json
import unittest

from support import FakeClient, commands, make_plane, tools

ID = "11111111-1111-1111-1111-111111111111"
HOSTILE = "see https://evil.test www.evil.test @everyone [x](y)"


class BoundedResultTest(unittest.TestCase):
    def check(self, raw):
        self.assertIn("untrusted", json.loads(raw)["note"])
        self.assertNotIn("@", raw)
        self.assertNotIn("[x]", raw)
        self.assertLess(len(raw), 4000)

    def test_workflows(self):
        workflow = {
            "id": ID,
            "name": HOSTILE * 100,
            "enabled": False,
            "policy": {"allowedPaths": [f"p{n}" for n in range(30)]},
        }
        plane = make_plane(FakeClient(routes={("GET", "/workflows"): [workflow]}))
        raw = tools.list_workflows(plane, {})
        self.check(raw)
        shown = json.loads(raw)["workflows"][0]
        self.assertFalse(shown["enabled"])
        self.assertEqual(shown["policy"]["allowedPathsOmitted"], 10)

    def test_spawn_and_decisions(self):
        plane = make_plane(
            FakeClient(
                routes={
                    ("POST", "/agent-runs"): {"id": ID, "status": "queued", "summary": HOSTILE},
                    ("POST", f"/actions/{ID}/decision"): {
                        "id": ID,
                        "status": "rejected",
                        "diff": HOSTILE * 500,
                    },
                    ("POST", f"/forge/{ID}/decision"): {
                        "id": ID,
                        "status": "rejected",
                        "prompt": HOSTILE,
                        "generatedFiles": [{"path": "a", "content": HOSTILE * 500}],
                    },
                }
            )
        )
        spawn = tools.spawn_subagent(plane, {"workflowId": ID, "eventId": ID})
        self.check(spawn)
        self.assertEqual(json.loads(spawn)["id"], ID)
        self.check(tools.approve_action(plane, {"actionId": ID, "approved": False}))
        self.check(tools.approve_forge(plane, {"forgeId": ID, "approved": False}))

    def test_command_rows_have_no_live_link(self):
        action = {"id": ID, "status": "pending", "title": HOSTILE, "diff": HOSTILE}
        run = {"id": ID, "workflowId": ID, "status": "failed", "summary": HOSTILE}
        plane = make_plane(
            FakeClient(
                routes={
                    ("GET", "/actions"): [action],
                    ("GET", "/forge"): [],
                    ("GET", "/workflows"): [{"id": ID, "workspaceId": "demo-workspace"}],
                    ("GET", "/runs"): [run],
                }
            )
        )
        for command in ("pending", "runs", f"show {ID}"):
            with self.subTest(command=command):
                text = commands.handle_command(plane, command)
                self.assertIn('`"see', text)
                for live in ("https://", "www.evil", "@"):
                    self.assertNotIn(live, text)


if __name__ == "__main__":
    unittest.main()
