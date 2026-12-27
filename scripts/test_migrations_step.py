import shutil
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
CHART = ROOT / "deploy" / "helm" / "eventforge"
COMMAND = ["node", "dist/migrate-cli.js"]


def jobs(*settings):
    command = ["helm", "template", "eventforge", str(CHART)]
    for setting in settings:
        command += ["--set", setting]
    rendered = subprocess.run(command, capture_output=True, text=True, check=True).stdout
    return [
        document
        for document in yaml.safe_load_all(rendered)
        if document and document["kind"] == "Job"
    ]


class ComposeMigrations(unittest.TestCase):
    def test_the_control_plane_waits_for_a_successful_migration(self):
        services = yaml.safe_load((ROOT / "docker-compose.yml").read_text())["services"]
        self.assertEqual(services["migrate"]["command"], COMMAND)
        # A .env must not be able to point the migration at another database.
        self.assertNotIn("env_file", services["migrate"])
        self.assertEqual(
            services["control-plane"]["depends_on"]["migrate"]["condition"],
            "service_completed_successfully",
        )


@unittest.skipUnless(shutil.which("helm"), "helm is not installed")
class HelmMigrations(unittest.TestCase):
    def test_the_job_is_opt_in(self):
        self.assertEqual(jobs(), [])

    def test_one_hook_job_runs_before_the_upgrade(self):
        [job] = jobs("migrations.enabled=true")
        self.assertEqual(job["metadata"]["annotations"]["helm.sh/hook"], "pre-install,pre-upgrade")
        self.assertEqual(job["spec"]["parallelism"], 1)
        self.assertEqual(job["spec"]["backoffLimit"], 0)
        pod = job["spec"]["template"]
        self.assertEqual(pod["metadata"]["labels"]["app.kubernetes.io/name"], "eventforge-migrate")
        self.assertNotIn("serviceAccountName", pod["spec"])
        [container] = pod["spec"]["containers"]
        self.assertEqual(container["command"], COMMAND)


if __name__ == "__main__":
    unittest.main()
