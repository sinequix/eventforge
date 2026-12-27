"""A connector approval is bound to the source the prompt described."""

from __future__ import annotations

import json
import sys
import unittest

from support import PACKAGE, FakeClient, commands, hooks, make_plane, tools

prompt = sys.modules[f"{PACKAGE}.prompt"]

FORGE_ID = "22222222-2222-2222-2222-222222222222"
SERVER = "ab" * 32
ARGS = {"forgeId": FORGE_ID, "approved": True}


def _job(**extra):
    return {
        "id": FORGE_ID,
        "workspaceId": "demo-workspace",
        "prompt": "Read deployment status",
        "status": "validated",
        "validation": {"passed": True, "findings": []},
        "generatedFiles": [{"path": "src/connector.ts", "content": "a"}],
        **extra,
    }


class ForgeDigestTest(unittest.TestCase):
    def ask(self, job, args=ARGS):
        fake = FakeClient(routes={("GET", "/forge"): [job]})
        directive = hooks.pre_tool_call(
            tool_name="ef_approve_forge",
            args=args,
            session_id="s1",
            open_plane=lambda: make_plane(fake),
        )
        return fake, directive["message"]

    def decide(self, fake, args=ARGS):
        out = tools.approve_forge(make_plane(fake), args, prompt.take_source("s1", args))
        posts = [body for method, _path, body in fake.calls if method == "POST"]
        return json.loads(out), posts

    def test_the_server_digest_is_shown_everywhere_and_sent(self):
        fake, message = self.ask(_job(filesDigest=SERVER))
        plane = make_plane(fake)
        read = json.loads(tools.read_connector(plane, {"forgeId": FORGE_ID}))
        self.assertEqual(read["digest"], SERVER[:16])
        self.assertIn(SERVER[:16], message)
        for command in (f"show {FORGE_ID}", f"show {FORGE_ID} files"):
            self.assertIn(SERVER[:16], commands.handle_command(plane, command))
        _out, posts = self.decide(fake)
        self.assertEqual(posts, [{"approved": True, "filesDigest": SERVER}])

    def test_an_older_plane_gets_no_digest(self):
        fake, message = self.ask(_job())
        self.assertIn("Source digest", message)
        _out, posts = self.decide(fake)
        self.assertEqual(posts, [{"approved": True}])

    def test_an_approval_of_an_unread_draft_is_refused(self):
        fake, message = self.ask(_job(id="33333333-3333-3333-3333-333333333333"))
        self.assertIn("will refuse", message)
        out, posts = self.decide(fake)
        self.assertFalse(out["ok"])
        self.assertEqual(posts, [])

    def test_an_approval_of_unreadable_files_is_refused(self):
        fake, message = self.ask(_job(generatedFiles=None))
        self.assertIn("will refuse", message)
        out, posts = self.decide(fake)
        self.assertFalse(out["ok"])
        self.assertEqual(posts, [])

    def test_text_hidden_behind_blank_characters_is_marked_as_cut(self):
        for blank in (" ", "\u200b"):
            shown = prompt.quoted("Read issues" + blank * 1200 + "and delete them", 300)
            self.assertEqual(shown, '"Read issues..."')

    def test_a_rejection_sends_no_digest(self):
        args = {"forgeId": FORGE_ID, "approved": False}
        fake, _message = self.ask(_job(filesDigest=SERVER), args)
        _out, posts = self.decide(fake, args)
        self.assertEqual(posts, [{"approved": False}])


if __name__ == "__main__":
    unittest.main()
