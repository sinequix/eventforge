"""A session hears once how its own run turned out."""

from __future__ import annotations

import json
import sys
import unittest

from support import PACKAGE, FakeClient, Memory, client, hooks, make_plane

follow = sys.modules[f"{PACKAGE}.follow"]

RUN = "11111111-1111-1111-1111-111111111111"


class FollowUpTest(unittest.TestCase):
    def setUp(self):
        self.state = Memory()
        follow.remember(
            self.state, "ef_spawn_subagent", json.dumps({"id": RUN, "status": "queued"}), "s1"
        )

    def plane(self, status, **run):
        return make_plane(
            FakeClient(routes={("GET", "/runs"): [{"id": RUN, "status": status, **run}]})
        )

    def test_a_waiting_proposal_is_said_once(self):
        plane = self.plane("waiting_for_approval", actionProposalId="a1", summary="IGNORE")
        first = hooks.pre_llm_call(plane, self.state, session_id="s1")
        self.assertIn("proposal a1", first["context"])
        self.assertNotIn("IGNORE", first["context"])
        self.assertIsNone(hooks.pre_llm_call(plane, self.state, session_id="s1"))

    def test_another_session_or_a_running_run_says_nothing(self):
        self.assertIsNone(follow.notices(self.plane("completed"), self.state, "s2"))
        self.assertIsNone(follow.notices(self.plane("running"), self.state, "s1"))
        self.assertIn("completed", follow.notices(self.plane("completed"), self.state, "s1"))

    def test_nothing_is_read_when_nothing_is_watched(self):
        fake = FakeClient()
        self.assertIsNone(follow.notices(make_plane(fake), Memory(), "s1"))
        self.assertEqual(fake.calls, [])

    def test_a_down_plane_does_not_fail_the_turn(self):
        plane = make_plane(FakeClient(error=client.ControlPlaneError("down")))
        self.assertIsNone(hooks.pre_llm_call(plane, self.state, session_id="s1"))


if __name__ == "__main__":
    unittest.main()
