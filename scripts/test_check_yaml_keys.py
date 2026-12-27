import subprocess
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("check-yaml-keys.py")


def run(text):
    return subprocess.run(
        [sys.executable, str(SCRIPT)], input=text, capture_output=True, text=True
    )


class CheckYamlKeys(unittest.TestCase):
    def test_accepts_the_same_key_in_different_mappings(self):
        result = run("a: {x: 1}\nb:\n  - x: 1\n  - x: 2\n---\na: 1\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("2 YAML document(s)", result.stdout)

    def test_rejects_a_repeated_key_at_any_depth(self):
        result = run("ok: 1\n---\nspec:\n  containers:\n    - securityContext: {}\n      securityContext: {}\n")
        self.assertEqual(result.returncode, 1)
        self.assertIn("duplicate key 'securityContext'", result.stderr)

    def test_rejects_invalid_and_empty_input(self):
        for text in ("a: [", "", "---\n"):
            with self.subTest(text=text):
                self.assertEqual(run(text).returncode, 1)


if __name__ == "__main__":
    unittest.main()
