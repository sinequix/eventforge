"""What a decision prompt says, and what it remembers about what it said.

Everything read from the control plane or from the model is untrusted. It is
cleaned, bounded, and quoted so it cannot pass for the prompt's own words.
"""

from __future__ import annotations

import contextvars
import re
import threading
import unicodedata
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from .plane import Plane, scoped

# The whole lookup, not one socket read. A person is waiting for the prompt, and
# Hermes blocks the tool if the hook outlives its own timeout.
LOOKUP_SECONDS = 3.0
_REASON_LIMIT = 500
_ITEMS_SHOWN = 12

_QUOTE_CATEGORIES = frozenset({"Pi", "Pf"})
_QUOTE_CHARS = frozenset('"\u201a\u201e\u301d\u301e\u301f')
# Messaging platforms render the prompt as Markdown: no links, mentions, or spoilers.
_MARKUP = str.maketrans(
    {"[": "(", "]": ")", "<": "(", ">": ")", "`": "'", "|": "/", "@": "(at)"}
)

_WWW = re.compile(r"\b(www)\.", re.IGNORECASE)

_versions: OrderedDict[tuple[str, str, bool], int] = OrderedDict()
_versions_lock = threading.Lock()
_VERSIONS_KEPT = 256


def clean(text: str) -> str:
    """One line of printable text: no control, format, or line-break characters."""

    kept = "".join(
        " " if char.isspace() or unicodedata.category(char)[0] in "CZ" else char for char in text
    )
    return " ".join(kept.split())


def quoted(value: Any, limit: int) -> str:
    """Untrusted text between double quotes that nothing inside it can close."""

    return f'"{clean_name(value, limit)}"'


def clean_name(value: Any, limit: int = 200) -> str:
    """Untrusted text made safe and cut, without quotes: ids, topics, repositories."""

    raw = str(value)
    text = unicodedata.normalize("NFKC", clean(raw[: limit * 4]))
    text = "".join(
        "'" if char in _QUOTE_CHARS or unicodedata.category(char) in _QUOTE_CATEGORIES else char
        for char in text
    ).translate(_MARKUP)
    # Spaces and invisible characters collapse, so a raw text that was cut can end up short.
    if len(text) > limit or len(raw) > limit * 4:
        text = text[:limit] + "..."
    return text


def inert(value: Any, limit: int) -> str:
    """Untrusted text for a chat reply: quoted, inside a code span, with no live link.

    ``clean_name`` replaces mentions, link syntax and backticks. The code span
    keeps platforms from linking a bare domain, and a scheme or ``www.`` is
    broken for surfaces that show the reply as plain text.
    """

    return f"`{defang(quoted(value, limit))}`"


def defang(text: str) -> str:
    """``text`` with no scheme or ``www.`` a platform would turn into a link."""

    return _WWW.sub(r"\1(.)", text.replace("://", "(:)//"))


def reason_text(value: Any) -> str | None:
    """The reason as it will be recorded, or ``None`` when it cannot be sent.

    An empty string means no reason. The limit is the control plane's, which
    counts UTF-16 units.
    """

    if value is None:
        return ""
    if not isinstance(value, str):
        return None
    text = clean(value)
    if len(text.encode("utf-16-le")) // 2 > _REASON_LIMIT:
        return None
    return text


def lookup(open_plane: Callable[[], Plane] | None, path: str, item_id: str) -> dict[str, Any] | None:
    """Read one action or forge job. Any failure or delay returns ``None``."""

    if open_plane is None:
        return None
    try:
        # Opened here, on the hook's thread, where Hermes scopes the secret.
        plane = open_plane()
        client = plane.client
        client.timeout = min(client.timeout, LOOKUP_SECONDS)
        path = scoped(plane, path)
        found: list[Any] = []

        def _read() -> None:
            try:
                found.append(client.request("GET", path))
            except Exception:
                return

        worker = threading.Thread(target=contextvars.copy_context().run, args=(_read,), daemon=True)
        worker.start()
        worker.join(LOOKUP_SECONDS)
        items = found[0] if found else None
        if not isinstance(items, list):
            return None
        return next(
            (item for item in items if isinstance(item, dict) and item.get("id") == item_id), None
        )
    except Exception:
        return None


def shown_version(item: dict[str, Any]) -> int | None:
    version = item.get("version")
    if isinstance(version, int) and not isinstance(version, bool) and version > 0:
        return version
    return None


def describe_action(action: dict[str, Any]) -> str:
    resources = action.get("resources")
    repository = resources.get("repository") if isinstance(resources, dict) else None
    # Hermes cuts long prompts from the end, so free text goes last.
    status = action.get("status")
    return (
        f"risk {_known(action.get('risk'), ('low', 'medium', 'high'))}; "
        f"version {shown_version(action) or 'unknown'}; "
        + ("" if status == "pending" else f"status {_known(status, _ACTION_STATES)}; ")
        + f"repository {quoted(repository, 120) if repository else 'none'}; "
        f"capabilities {_listed(action.get('requiredCapabilities'))}; "
        f"title {quoted(action.get('title') or '', 160)}"
    )


def describe_forge(job: dict[str, Any]) -> str:
    validation = job.get("validation")
    passed = validation.get("passed") if isinstance(validation, dict) else None
    return (
        f"validation {'passed' if passed is True else 'not passed'}; "
        f"status {_known(job.get('status'), _FORGE_STATES)}; "
        f"capabilities {_listed(job.get('requestedScopes'))}; "
        f"request {quoted(job.get('prompt') or '', 240)}"
    )


_ACTION_STATES = ("pending", "approved", "rejected", "expired", "executed", "failed")
_FORGE_STATES = ("draft", "validated", "rejected", "approved", "installed")


def _known(value: Any, allowed: tuple[str, ...]) -> str:
    if isinstance(value, str) and value in allowed:
        return value
    return quoted(value, 40)


def _listed(values: Any) -> str:
    if not isinstance(values, list):
        return "unknown"
    if not values:
        return "none"
    text = ", ".join(quoted(value, 60) for value in values[:_ITEMS_SHOWN])
    hidden = len(values) - _ITEMS_SHOWN
    return f"{text} and {hidden} more not shown" if hidden > 0 else text


def remember_version(session_id: Any, action_id: str, approved: bool, version: int | None) -> None:
    """Keep the version a prompt showed. ``None`` forgets an earlier prompt's."""

    key = (str(session_id or ""), action_id, approved)
    with _versions_lock:
        _versions.pop(key, None)
        if version is None:
            return
        _versions[key] = version
        while len(_versions) > _VERSIONS_KEPT:
            _versions.popitem(last=False)


_forge_shown: OrderedDict[tuple[str, str], str] = OrderedDict()


def remember_source(session_id: Any, forge_id: str, digest: str | None) -> None:
    """Keep the ``filesDigest`` of the draft an approval prompt described.

    ``""`` means the draft was described and the control plane sent no digest.
    ``None`` means it was not described, and forgets an earlier prompt's.
    """

    key = (str(session_id or ""), forge_id)
    with _versions_lock:
        _forge_shown.pop(key, None)
        if digest is None:
            return
        _forge_shown[key] = digest
        while len(_forge_shown) > _VERSIONS_KEPT:
            _forge_shown.popitem(last=False)


def take_source(session_id: Any, args: dict[str, Any]) -> str | None:
    """What an approval prompt kept for this draft in this session, used once."""

    if args.get("approved") is not True:
        return None
    key = (str(session_id or ""), str(args.get("forgeId") or "").strip())
    with _versions_lock:
        return _forge_shown.pop(key, None)


def take_version(session_id: Any, args: dict[str, Any]) -> int | None:
    """The version shown for this decision in this session, used once."""

    approved = args.get("approved")
    if not isinstance(approved, bool):
        return None
    key = (str(session_id or ""), str(args.get("actionId") or "").strip(), approved)
    with _versions_lock:
        return _versions.pop(key, None)
