"""A connector draft can be read before it is decided, and the allow follows its content."""

from __future__ import annotations

import json
import unittest

from support import FakeClient, commands, hooks, make_plane, tools

FORGE_ID = "22222222-2222-2222-2222-222222222222"


def _job(content, **extra):
    return {
        "id": FORGE_ID,
        "workspaceId": "demo-workspace",
        "prompt": "Read deployment status",
        "status": "validated",
        "validation": {"passed": True, "findings": []},
        "generatedFiles": [{"path": "src/connector.ts", "content": content}],
        **extra,
    }


class ConnectorSourceTest(unittest.TestCase):
    def plane(self, job):
        return make_plane(FakeClient(routes={("GET", "/forge"): [job]}))

    def ask(self, content):
        return hooks.pre_tool_call(
            tool_name="ef_approve_forge",
            args={"forgeId": FORGE_ID, "approved": True},
            open_plane=lambda: self.plane(_job(content)),
        )

    def test_the_prompt_and_the_allow_follow_the_content(self):
        first, second = self.ask("a"), self.ask("b")
        self.assertIn('"src/connector.ts"', first["message"])
        self.assertEqual(first["rule_key"], self.ask("a")["rule_key"])
        self.assertNotEqual(first["rule_key"], second["rule_key"])

    def test_the_tool_and_command_show_the_same_digest_as_the_prompt(self):
        plane = self.plane(_job("const x = [1];\u202e\n```\n@everyone"))
        out = json.loads(tools.read_connector(plane, {"forgeId": FORGE_ID}))
        text = commands.handle_command(plane, f"show {FORGE_ID} files")
        message = self.ask("const x = [1];\u202e\n```\n@everyone")["message"]
        self.assertIn(out["digest"], text)
        self.assertIn(out["digest"], message)
        self.assertIn("| const x = [1];\\u202e", out["source"])
        self.assertNotIn("\u202e", text)
        self.assertEqual(text.count("```"), 2)

    def test_every_page_is_reachable_and_bounded(self):
        content = "\n".join(f"line {n}" for n in range(2000)) + "\nEND" + "x" * 1000
        plane = self.plane(_job(content))
        first = json.loads(tools.read_connector(plane, {"forgeId": FORGE_ID}))
        seen = ""
        for page in range(1, first["pages"] + 1):
            out = json.loads(tools.read_connector(plane, {"forgeId": FORGE_ID, "page": page}))
            self.assertLessEqual(len(out["source"]), 3500)
            seen += out["source"]
        self.assertIn("line 1999", seen)
        self.assertEqual(seen.count("x"), 1000)

    def test_another_workspace_is_not_shown(self):
        plane = self.plane(_job("a", workspaceId="other"))
        self.assertFalse(json.loads(tools.read_connector(plane, {"forgeId": FORGE_ID}))["ok"])


if __name__ == "__main__":
    unittest.main()
