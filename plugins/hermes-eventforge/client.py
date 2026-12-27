"""HTTP client for the local EventForge control plane.

The MCP tools in ``packages/mcp-server/src/server.ts`` are thin wrappers over
these routes. Call the same routes. Do not reimplement workflow, policy, or
forge behavior here.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from typing import Any

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
DEFAULT_API_URL = "http://127.0.0.1:4310"

Transport = Callable[["ControlPlaneClient", str, str, dict[str, Any] | None], Any]


class ControlPlaneError(Exception):
    """The control plane refused the call or could not be reached."""

    def __init__(self, message: str, status: int | None = None, detail: str = "") -> None:
        super().__init__(message)
        self.status = status
        # The control plane's own ``error`` text, when it sent one.
        self.detail = detail


def normalize_base_url(value: str | None) -> str:
    """Accept only an absolute http(s) URL, with plain HTTP limited to loopback."""

    raw = (value or "").strip() or DEFAULT_API_URL
    parsed = urllib.parse.urlparse(raw)
    host = parsed.hostname or ""
    if parsed.scheme not in {"http", "https"} or not host:
        raise ControlPlaneError("api_url must be an absolute http(s) URL.")
    if parsed.username or parsed.password:
        raise ControlPlaneError(
            "api_url must not embed credentials. Store the bearer token in the "
            "Hermes secret EVENTFORGE_API_TOKEN."
        )
    if parsed.scheme == "http" and host not in LOOPBACK_HOSTS:
        raise ControlPlaneError("Plain HTTP is only allowed for a loopback EventForge control plane.")
    return raw.rstrip("/")


def is_loopback(base_url: str) -> bool:
    host = urllib.parse.urlparse(base_url).hostname or ""
    return host in LOOPBACK_HOSTS


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    """Refuse redirects so a bearer token cannot be forwarded to another host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ControlPlaneError(
            f"EventForge API returned redirect {code}. Redirects are not followed, "
            "so Authorization is not sent to another host."
        )


def _opener(base_url: str) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [_RejectRedirects]
    if is_loopback(base_url):
        # An empty mapping replaces the default handler, so HTTP_PROXY and the
        # system proxy settings never see the request or its token.
        handlers.append(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)


class ControlPlaneClient:
    """Small JSON client. ``transport`` is a test seam; production uses urllib."""

    def __init__(
        self,
        base_url: str,
        token: str = "",
        timeout: float = 10.0,
        transport: Transport | None = None,
    ) -> None:
        self.base_url = normalize_base_url(base_url)
        self.token = token.strip()
        self.timeout = timeout
        self._transport = transport or _urllib_transport

    def request(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        if not path.startswith("/"):
            raise ControlPlaneError("Control-plane paths must start with '/'.")
        try:
            return self._transport(self, method, path, body)
        except ControlPlaneError:
            raise
        except Exception as exc:
            raise ControlPlaneError(
                f"EventForge control plane is not reachable at {self.base_url}: {exc}"
            ) from exc

    def health(self) -> Any:
        return self.request("GET", "/health")


def _error_field(body: str) -> str:
    try:
        parsed = json.loads(body)
    except ValueError:
        return ""
    error = parsed.get("error") if isinstance(parsed, dict) else None
    return error if isinstance(error, str) else ""


def _urllib_transport(
    client: ControlPlaneClient,
    method: str,
    path: str,
    body: dict[str, Any] | None,
) -> Any:
    headers = {"accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["content-type"] = "application/json"
    if client.token:
        headers["authorization"] = f"Bearer {client.token}"
    request = urllib.request.Request(client.base_url + path, data=data, headers=headers, method=method)
    try:
        with _opener(client.base_url).open(request, timeout=client.timeout) as response:
            raw = response.read()
            status = getattr(response, "status", 200)
    except urllib.error.HTTPError as exc:
        text = exc.read().decode("utf-8", "replace")
        detail = text[:300].strip()
        suffix = f": {detail}" if detail else "."
        raise ControlPlaneError(
            f"EventForge API returned {exc.code}{suffix}", exc.code, _error_field(text)
        ) from exc
    except urllib.error.URLError as exc:
        raise ControlPlaneError(
            f"EventForge control plane is not running at {client.base_url}. "
            "Start it from a checkout and keep that process alive."
        ) from exc
    if status == 204 or not raw:
        return None
    try:
        return json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise ControlPlaneError("EventForge API returned invalid JSON.", status) from exc
