"""``ef_get_event`` traces one event and stays bounded."""

from __future__ import annotations

import json
import unittest

from support import FakeClient, client, make_plane, tools

EVENT = "55555555-5555-5555-5555-555555555555"
RUN = "11111111-1111-1111-1111-111111111111"


def _routes():
    return {
        ("GET", "/events"): [{"id": EVENT, "signatureStatus": "verified", "payload": {}}],
        ("GET", "/workflows"): [{"id": "w1", "workspaceId": "demo-workspace"}],
        ("GET", "/runs"): [
            {"id": RUN, "eventId": EVENT, "workflowId": "w1", "status": "completed"},
            {"id": "other", "eventId": "x", "workflowId": "w1"},
        ],
        ("GET", "/actions"): [{"id": "a1", "eventId": EVENT, "title": "@all", "diff": "d" * 5000}],
        ("GET", "/audit"): [{"subjectId": RUN, "message": "n" * 1000}] * 100,
    }


class GetEventTest(unittest.TestCase):
    def test_traces_runs_proposals_and_audit_within_bounds(self):
        raw = tools.get_event(make_plane(FakeClient(routes=_routes())), {"eventId": EVENT})
        out = json.loads(raw)
        self.assertEqual([run["id"] for run in out["runs"]], [RUN])
        self.assertNotIn("@", out["proposals"][0]["title"])
        self.assertEqual((len(out["audit"]), out["omitted"]["audit"]), (30, 70))
        self.assertEqual(out["unavailable"], [])
        self.assertLess(len(raw), 20000)

    def test_a_part_that_cannot_be_read_is_named(self):
        class Partial(FakeClient):
            def request(self, method, path, body=None):
                if path.startswith("/actions"):
                    raise client.ControlPlaneError("403")
                return super().request(method, path, body)

        out = json.loads(
            tools.get_event(make_plane(Partial(routes=_routes())), {"eventId": EVENT})
        )
        self.assertEqual(out["unavailable"], ["proposals"])

    def test_an_unknown_event_is_an_error(self):
        out = json.loads(tools.get_event(make_plane(FakeClient()), {"eventId": EVENT}))
        self.assertFalse(out["ok"])


if __name__ == "__main__":
    unittest.main()
