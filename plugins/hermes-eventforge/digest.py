"""Bounded views of provider payloads. All of it is untrusted text."""

from __future__ import annotations

import json
from typing import Any

from .prompt import quoted

# Fields worth showing the model first. Paths are dotted keys into the provider payload.
_DIGEST_PATHS = (
    "action",
    "repository.full_name",
    "check_run.name",
    "check_run.status",
    "check_run.conclusion",
    "check_run.head_sha",
    "check_run.details_url",
    "check_run.output.title",
    "check_run.output.summary",
    "workflow_run.name",
    "workflow_run.conclusion",
    "workflow_run.head_branch",
    "workflow_run.head_sha",
    "workflow_run.html_url",
    "pull_request.number",
    "pull_request.title",
    "pull_request.html_url",
    "issue.number",
    "issue.title",
    "issue.html_url",
    "comment.body",
    "data.id",
    "data.title",
    "data.issue.id",
    "data.issue.title",
    "data.issue.level",
)


def _pluck(payload: dict[str, Any], path: str) -> Any:
    value: Any = payload
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return value


def _known_fields(payload: dict[str, Any]) -> dict[str, Any]:
    found = {}
    for path in _DIGEST_PATHS:
        value = _pluck(payload, path)
        if value is not None and not isinstance(value, (dict, list)):
            found[path] = value
    return found


def event_digest(payload: Any, limit: int) -> str:
    """A bounded JSON digest of a verified payload.

    Known provider fields (CI title and summary, PR or issue title, and so on)
    come first so the context still carries them when the full payload would
    not fit. The result is at most ``limit`` characters plus an ellipsis.
    """

    if not isinstance(payload, dict):
        return ""
    digest = {
        path: value[:limit] if isinstance(value, str) else value
        for path, value in _known_fields(payload).items()
    }
    text = json.dumps(digest if digest else payload, default=str, ensure_ascii=False)
    if len(text) > limit:
        text = text[:limit] + "..."
    # Escape angle brackets (still valid JSON) so provider text cannot close the
    # <untrusted-event-data> wrapper and pose as trusted instructions.
    return text.replace("<", "\\u003c").replace(">", "\\u003e")


def quoted_digest(payload: Any, limit: int) -> dict[str, Any]:
    """The same fields for a tool result, each one cleaned and quoted.

    ``limit`` is shared by all of them. A payload with none of the known fields
    comes back as one quoted, cut string.
    """

    if not isinstance(payload, dict):
        return {}
    known = _known_fields(payload)
    if not known:
        return {"text": quoted(json.dumps(payload, default=str, ensure_ascii=False), limit)}
    fields: dict[str, Any] = {}
    left = limit
    for path, value in known.items():
        if left <= 0:
            return {"fields": fields, "truncated": True}
        if isinstance(value, str):
            value = quoted(value, min(left, 300))
        fields[path] = value
        left -= len(str(value))
    return {"fields": fields}
