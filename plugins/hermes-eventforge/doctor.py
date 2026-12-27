"""``/eventforge doctor``: what works, and what to do about the rest.

Read-only: only GET requests, and it never starts a control plane. It prints no
token and no error body from the server, which could echo one.
"""

from __future__ import annotations

from typing import Any

from .client import ControlPlaneError
from .plane import Plane, scoped
from .prompt import clean_name

_PROVIDER_SETTING = {
    "github": "GITHUB_WEBHOOK_SECRET",
    "linear": "LINEAR_CLIENT_ID",
    "sentry": "SENTRY_AUTH_TOKEN",
}


def doctor(plane: Plane) -> str:
    lines = [f"EventForge doctor: {plane.client.base_url}"]
    if not _health(plane, lines):
        return "\n".join(lines)
    if _token(plane, lines):
        _connectors(plane, lines)
        _relay(plane, lines)
    return "\n".join(lines)


def _get(plane: Plane, path: str) -> tuple[Any, int | None, bool]:
    """``(body, status, failed)`` without the server's error text."""

    try:
        return plane.client.request("GET", path), None, False
    except ControlPlaneError as exc:
        return None, exc.status, True


def _health(plane: Plane, lines: list[str]) -> bool:
    body, status, failed = _get(plane, "/health")
    if failed and status is None:
        lines.append(
            "- plane: not reachable. Start it (see the plugin README, Control plane) or fix api_url."
        )
        return False
    ok = (
        isinstance(body, dict)
        and body.get("ok") is True
        and body.get("service") == "eventforge-control-plane"
    )
    if not ok:
        said = f" (HTTP {status})" if status else ""
        lines.append(
            f"- plane: something answers but it is not a healthy EventForge plane{said}. "
            "Check api_url and the control plane log."
        )
        return False
    lines.append("- plane: ok")
    return True


def _token(plane: Plane, lines: list[str]) -> bool:
    configured = bool(plane.settings.token)
    _body, status, failed = _get(plane, scoped(plane, "/workflows"))
    if not failed:
        lines.append(
            "- token: the request with your token was accepted."
            if configured
            else "- token: none configured, and this plane did not ask for one."
        )
        return True
    if status in (401, 403):
        advice = (
            "Check that EVENTFORGE_API_TOKEN matches the plane, and that workspace_id is yours."
            if configured
            else "This plane needs one: set the Hermes secret EVENTFORGE_API_TOKEN."
        )
        lines.append(f"- token: refused (HTTP {status}). {advice}")
    else:
        said = f"HTTP {status}" if status else "no answer"
        lines.append(f"- token: could not be checked ({said}). Check the control plane log.")
    return False


def _connectors(plane: Plane, lines: list[str]) -> None:
    body, status, failed = _get(plane, scoped(plane, "/connectors"))
    if failed or not isinstance(body, list):
        said = f" (HTTP {status})" if status else ""
        lines.append(f"- connectors: could not be read{said}.")
        return
    for item in body[:8]:
        if not isinstance(item, dict):
            continue
        provider = clean_name(item.get("provider") or "-", 20)
        state = clean_name(item.get("status") or "-", 20)
        advice = ""
        if state == "demo" and provider in _PROVIDER_SETTING:
            advice = f". Set {_PROVIDER_SETTING[provider]} on the control plane to use real events"
        elif state == "unconfigured":
            advice = ". Connect it for this workspace in the hosted account"
        lines.append(f"- connector {provider}: {state}{advice}")


def _relay(plane: Plane, lines: list[str]) -> None:
    body, status, failed = _get(plane, "/relay")
    if status == 409:
        lines.append("- relay: not used with a hosted plane.")
        return
    if status == 503:
        lines.append("- relay: this plane has no relay. Use the bundled plane or the desktop app.")
        return
    if failed or not isinstance(body, dict):
        said = f" (HTTP {status})" if status else ""
        lines.append(f"- relay: could not be read{said}.")
        return
    state = clean_name(body.get("state") or "-", 20)
    provider = body.get("provider")
    which = f" for {clean_name(provider, 20)}" if provider else ""
    advice = {
        "stopped": " To receive webhooks, ask for ef_listen_for_webhook.",
        "starting": " Run doctor again in a moment.",
        "failed": " Check the control plane log, then ask for ef_listen_for_webhook again.",
    }.get(state, "")
    lines.append(f"- relay: {state}{which}.{advice}")
