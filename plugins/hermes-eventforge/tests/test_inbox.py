"""The triage inbox: ``/eventforge pending|runs|show`` and the run and audit tools."""

from __future__ import annotations

import json
import unittest

from support import FakeClient, client, commands, make_plane, tools

WORKFLOW = "33333333-3333-3333-3333-333333333333"
OTHER_WORKFLOW = "44444444-4444-4444-4444-444444444444"
RUN = "11111111-1111-1111-1111-111111111111"
ACTION = "22222222-2222-2222-2222-222222222222"
HOSTILE = 'x\n\u202e"[link](https://evil.test) @everyone'


def _run(run_id=RUN, **extra):
    return {
        "id": run_id,
        "workflowId": WORKFLOW,
        "eventId": "55555555-5555-5555-5555-555555555555",
        "status": "queued",
        "startedAt": "2026-12-01T00:00:00Z",
        **extra,
    }


def _plane(**routes):
    table = {
        ("GET", "/workflows"): [{"id": WORKFLOW, "workspaceId": "demo-workspace"}],
        ("GET", "/runs"): [_run()],
    }
    table.update({("GET", f"/{name}"): value for name, value in routes.items()})
    return make_plane(FakeClient(routes=table))


class RunsTest(unittest.TestCase):
    def test_runs_of_another_workspace_are_left_out(self):
        foreign = _run("66666666-6666-6666-6666-666666666666", workflowId=OTHER_WORKFLOW)
        out = json.loads(tools.list_runs(_plane(runs=[_run(), foreign]), {}))
        self.assertEqual([item["id"] for item in out["runs"]], [RUN])

    def test_a_run_that_never_started_says_so(self):
        refused = _run(status="failed", summary="Not started: the agent-run queue is full.")
        plane = _plane(runs=[refused])
        self.assertTrue(json.loads(tools.list_runs(plane, {}))["runs"][0]["notStarted"])
        self.assertIn("failed (not started)", commands.handle_command(plane, "runs"))

    def test_queued_runs_are_shown_and_output_is_bounded(self):
        runs = [_run(f"{number:08d}-1111-1111-1111-111111111111") for number in range(80)]
        plane = _plane(runs=runs)
        out = json.loads(tools.list_runs(plane, {"limit": 500}))
        self.assertEqual((len(out["runs"]), out["total"], out["omitted"]), (50, 80, 30))
        text = commands.handle_command(plane, "runs")
        self.assertIn("queued", text)
        self.assertIn("... 70 more.", text)

    def test_nothing_is_listed_when_the_workflows_cannot_be_read(self):
        class Refused(FakeClient):
            def request(self, method, path, body=None):
                if path.startswith("/workflows"):
                    raise client.ControlPlaneError("403")
                return [_run()]

        out = json.loads(tools.list_runs(make_plane(Refused()), {}))
        self.assertFalse(out["ok"])


class InboxTest(unittest.TestCase):
    def test_pending_quotes_provider_text_and_only_reads(self):
        action = {
            "id": ACTION,
            "status": "pending",
            "risk": "high",
            "version": 2,
            "title": HOSTILE,
            "resources": {"repository": HOSTILE},
        }
        plane = _plane(actions=[action], forge=[])
        text = commands.handle_command(plane, "pending")
        self.assertIn(ACTION, text)
        for bad in ("\u202e", "[link]", "@everyone"):
            self.assertNotIn(bad, text)
        self.assertEqual({call[0] for call in plane.client.calls}, {"GET"})

    def test_empty_inbox(self):
        text = commands.handle_command(_plane(actions=[], forge=[]), "pending")
        self.assertIn("nothing is waiting", text)

    def test_show_finds_an_action_or_a_run_and_says_when_it_finds_neither(self):
        action = {"id": ACTION, "status": "pending", "diff": "d" * 9000}
        plane = _plane(actions=[action])
        shown = commands.handle_command(plane, f"show {ACTION}")
        self.assertIn("proposal", shown)
        self.assertLess(len(shown), 2500)
        self.assertIn("status=queued", commands.handle_command(plane, f"show {RUN}"))
        self.assertIn("nothing with id", commands.handle_command(plane, "show nope"))


class AuditTest(unittest.TestCase):
    def test_entries_are_newest_first_filtered_and_quoted(self):
        entries = [
            {"subjectId": RUN, "message": "old", "createdAt": "2026-12-01T00:00:00Z"},
            {"subjectId": RUN, "message": HOSTILE, "createdAt": "2026-12-02T00:00:00Z"},
            {"subjectId": ACTION, "message": "other", "createdAt": "2026-12-03T00:00:00Z"},
        ]
        out = json.loads(tools.list_audit(_plane(audit=entries), {"subjectId": RUN}))
        self.assertEqual(out["total"], 2)
        self.assertEqual(out["entries"][1]["message"], '"old"')
        self.assertNotIn("@everyone", out["entries"][0]["message"])


if __name__ == "__main__":
    unittest.main()
