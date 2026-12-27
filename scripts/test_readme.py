import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class Readme(unittest.TestCase):
    def test_lists_every_subscribed_webhook_event(self):
        source = (ROOT / "apps/control-plane/src/local-github.ts").read_text(encoding="utf-8")
        block = re.search(r"GITHUB_WEBHOOK_EVENTS = \[(.*?)\]", source, re.S)
        events = re.findall(r'"([a-z_]+)"', block.group(1))
        self.assertTrue(events)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        sentence = next(line for line in readme.splitlines() if "webhook subscribed to" in line)
        for event in events:
            self.assertIn(f"`{event}`", sentence)

    def test_does_not_promise_a_codex_thread_for_issues(self):
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        section = readme.split("## Review a new GitHub issue", 1)[1].split("\n## ", 1)[0]
        self.assertIn("no Codex thread", section.replace("*", ""))


if __name__ == "__main__":
    unittest.main()
