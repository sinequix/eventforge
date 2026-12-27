import json
import shutil
import subprocess
import unittest
from pathlib import Path

import yaml

CHART = Path(__file__).resolve().parent.parent / "deploy" / "helm" / "eventforge"


def render(**values):
    command = ["helm", "template", "eventforge", str(CHART)]
    for key, value in values.items():
        command += ["--set-json", f"{key}={json.dumps(value)}"]
    return subprocess.run(command, capture_output=True, text=True)


def control_plane(**values):
    result = render(**values)
    result.check_returncode()
    for document in yaml.safe_load_all(result.stdout):
        if document and document["kind"] == "Deployment":
            return document["spec"]["template"]["spec"]["containers"][0]
    raise AssertionError("no Deployment rendered")


@unittest.skipUnless(shutil.which("helm"), "helm is not installed")
class ExtraEnv(unittest.TestCase):
    def test_extra_settings_reach_the_container(self):
        token = {"secretKeyRef": {"name": "state", "key": "token"}}
        container = control_plane(
            extraEnv=[
                {"name": "EVENTFORGE_AGENT_CONCURRENCY", "value": "4"},
                {"name": "EVENTFORGE_STATE_TOKEN", "valueFrom": token},
            ],
            extraEnvFrom=[{"configMapRef": {"name": "more"}}],
        )
        env = {entry["name"]: entry for entry in container["env"]}
        self.assertEqual(env["EVENTFORGE_AGENT_CONCURRENCY"]["value"], "4")
        self.assertEqual(env["EVENTFORGE_STATE_TOKEN"]["valueFrom"], token)
        self.assertEqual(container["envFrom"], [{"configMapRef": {"name": "more"}}])

    def test_refused_settings_fail_the_render(self):
        refused = [
            ({"extraEnv": [{"name": "PORT", "value": "1"}]}, "managed by the chart"),
            (
                {"extraEnv": [{"name": "GITHUB_WEBHOOK_SECRET", "value": "x"}]},
                "managed by the chart",
            ),
            ({"extraEnv": [{"name": "A", "value": "1"}] * 2}, "listed twice"),
            ({"extraEnv": [{"name": "EVENTFORGE_STATE_TOKEN", "value": "x"}]}, "secretKeyRef"),
            ({"extraEnvFrom": [{"prefix": "X_"}]}, "secretRef or a configMapRef"),
            ({"env.EVENTFORGE_STORE": "cloudflare"}, "move it to extraEnv"),
        ]
        for values, message in refused:
            with self.subTest(values=values):
                result = render(**values)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)


if __name__ == "__main__":
    unittest.main()
