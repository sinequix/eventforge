"""``/eventforge doctor`` only reads and never prints a token."""

from __future__ import annotations

import unittest

from support import FakeClient, client, commands, make_plane

TOKEN = "sentinel-token-123456"
HEALTH = {"ok": True, "service": "eventforge-control-plane"}


class DoctorTest(unittest.TestCase):
    def run_doctor(self, fake):
        return commands.handle_command(make_plane(fake, token=TOKEN), "doctor")

    def test_reports_each_part_with_next_steps(self):
        fake = FakeClient(
            routes={
                ("GET", "/health"): HEALTH,
                ("GET", "/connectors"): [{"provider": "github", "status": "demo"}],
                ("GET", "/relay"): {"state": "stopped"},
            }
        )
        text = self.run_doctor(fake)
        for expected in ("plane: ok", "token: ", "GITHUB_WEBHOOK_SECRET", "ef_listen_for_webhook"):
            self.assertIn(expected, text)
        self.assertEqual({call[0] for call in fake.calls}, {"GET"})
        self.assertNotIn(TOKEN, text)

    def test_a_refused_token_and_its_echo_are_not_printed(self):
        class Refusing(FakeClient):
            def request(self, method, path, body=None):
                if path == "/health":
                    return HEALTH
                raise client.ControlPlaneError(f"401: bad token {TOKEN}", 401, TOKEN)

        text = self.run_doctor(Refusing())
        self.assertIn("refused (HTTP 401)", text)
        self.assertNotIn(TOKEN, text)

    def test_a_plane_that_is_down_stops_there(self):
        fake = FakeClient(error=client.ControlPlaneError("down"))
        self.assertIn("not reachable", self.run_doctor(fake))
        self.assertEqual(len(fake.calls), 1)


if __name__ == "__main__":
    unittest.main()
