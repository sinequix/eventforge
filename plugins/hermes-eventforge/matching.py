"""Which workflows fit an event, for display only.

This mirrors ``matchesWorkflow`` in ``packages/core/src/workflows.ts``; the
control plane has no route that answers it. It never starts anything: the
control plane still decides what runs.
"""

from __future__ import annotations

from typing import Any

_MISSING = object()


def fits(workflow: dict[str, Any], event: dict[str, Any]) -> bool:
    if workflow.get("enabled", True) is not True:
        return False
    if workflow.get("workspaceId") != event.get("workspaceId"):
        return False
    if workflow.get("projectId") != event.get("projectId"):
        return False
    trigger = workflow.get("trigger")
    if not isinstance(trigger, dict):
        return False
    if trigger.get("provider") != event.get("provider"):
        return False
    if trigger.get("topic") != event.get("topic"):
        return False
    filters = workflow.get("filters") or {}
    if not isinstance(filters, dict):
        return False
    for path, expected in filters.items():
        actual = _value_at(event.get("payload"), str(path))
        choices = expected if isinstance(expected, list) else [expected]
        if not any(_same(actual, choice) for choice in choices):
            return False
    return True


def _value_at(payload: Any, path: str) -> Any:
    value = payload
    for key in path.split("."):
        if isinstance(value, dict):
            value = value.get(key, _MISSING)
        elif isinstance(value, list) and key == "length":
            value = len(value)
        elif isinstance(value, list) and key.isdecimal() and int(key) < len(value):
            value = value[int(key)]
        else:
            return _MISSING
    return value


def _same(actual: Any, expected: Any) -> bool:
    """JavaScript ``===`` for JSON values: no type coercion, objects never equal."""

    if actual is _MISSING or isinstance(actual, (dict, list)):
        return False
    if isinstance(actual, bool) or isinstance(expected, bool):
        return actual is expected
    if isinstance(actual, (int, float)):
        return isinstance(expected, (int, float)) and actual == expected
    return type(actual) is type(expected) and actual == expected
