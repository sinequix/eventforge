import shutil
import subprocess
import unittest
from pathlib import Path

import yaml

CHART = Path(__file__).resolve().parent.parent / "deploy" / "helm" / "eventforge"


def policies(*settings):
    command = ["helm", "template", "eventforge", str(CHART)]
    for setting in ("networkPolicy.enabled=true", *settings):
        command += ["--set", setting]
    rendered = subprocess.run(command, capture_output=True, text=True, check=True).stdout
    return {
        document["metadata"]["name"].removeprefix("eventforge-eventforge-"): document["spec"]
        for document in yaml.safe_load_all(rendered)
        if document and document["kind"] == "NetworkPolicy"
    }


@unittest.skipUnless(shutil.which("helm"), "helm is not installed")
class NetworkPolicy(unittest.TestCase):
    def test_default_selects_release_pods_and_allows_only_dns_out(self):
        rendered = policies()
        self.assertEqual(sorted(rendered), ["default-deny", "dns", "ingress"])
        for spec in rendered.values():
            self.assertEqual(
                spec["podSelector"]["matchLabels"]["app.kubernetes.io/instance"], "eventforge"
            )
        self.assertNotIn("egress", rendered["default-deny"])
        [rule] = rendered["dns"]["egress"]
        [peer] = rule["to"]
        self.assertEqual(sorted(peer), ["namespaceSelector", "podSelector"])
        self.assertEqual(sorted(port["protocol"] for port in rule["ports"]), ["TCP", "UDP"])
        self.assertEqual({port["port"] for port in rule["ports"]}, {53})

    def test_configured_egress_and_the_tunnel_route_are_rendered(self):
        rendered = policies(
            "networkPolicy.egress[0].to[0].ipBlock.cidr=10.0.0.0/24",
            "cloudflareTunnel.enabled=true",
            "networkPolicy.cloudflareTunnelEgress[0].to[0].ipBlock.cidr=198.51.100.0/24",
        )
        self.assertEqual(
            rendered["egress"]["egress"], [{"to": [{"ipBlock": {"cidr": "10.0.0.0/24"}}]}]
        )
        to_plane, configured = rendered["cloudflared"]["egress"]
        self.assertEqual(to_plane["ports"], [{"protocol": "TCP", "port": 4310}])
        self.assertEqual(configured, {"to": [{"ipBlock": {"cidr": "198.51.100.0/24"}}]})


if __name__ == "__main__":
    unittest.main()
