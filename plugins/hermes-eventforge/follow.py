"""Tell a session, once, how a run it started turned out.

Only ids and statuses are kept and said: nothing a provider or a model wrote.
"""

from __future__ import annotations

import contextvars
import json
import threading
from typing import Any

from .plane import Plane, scoped
from .prompt import LOOKUP_SECONDS, clean_name

_KEY = "watched_runs"
_KEPT = 50
_STARTERS = frozenset({"ef_spawn_subagent", "ef_emit_event"})
_UNDER_WAY = frozenset({"queued", "running"})
_lock = threading.Lock()


def _watched(state: Any) -> list[dict[str, str]]:
    stored = state.get(_KEY, []) or []
    return [item for item in stored if isinstance(item, dict)]


def remember(state: Any, tool_name: str, result: str, session_id: Any) -> None:
    """Watch the runs a tool result shows as still under way.

    A run that already finished or waits is in the result the model just read.
    """

    if tool_name not in _STARTERS or not session_id:
        return
    try:
        parsed = json.loads(result)
    except (TypeError, ValueError):
        return
    if not isinstance(parsed, dict):
        return
    # /agent-runs answers with the run; /events answers with every run it started.
    runs = parsed.get("runs") if tool_name == "ef_emit_event" else [parsed]
    if not isinstance(runs, list) or parsed.get("duplicate") is True:
        return
    new = [
        {"session": str(session_id), "run": str(run["id"])}
        for run in runs
        if isinstance(run, dict) and run.get("id") and run.get("status") in _UNDER_WAY
    ]
    if not new:
        return
    with _lock:
        kept = [item for item in _watched(state) if item not in new]
        state.set(_KEY, [*kept, *new][-_KEPT:])


def _read_runs(plane: Plane) -> list[Any]:
    """``GET /runs`` with one short budget, so the turn is never held up."""

    client = plane.client
    client.timeout = min(client.timeout, LOOKUP_SECONDS)
    path = scoped(plane, "/runs")
    found: list[Any] = []

    def _read() -> None:
        try:
            found.append(client.request("GET", path))
        except Exception:
            return

    worker = threading.Thread(target=contextvars.copy_context().run, args=(_read,), daemon=True)
    worker.start()
    worker.join(LOOKUP_SECONDS)
    return found[0] if found and isinstance(found[0], list) else []


def _line(run: dict[str, Any]) -> str | None:
    name = clean_name(run.get("id"), 64)
    status = run.get("status")
    if status == "waiting_for_approval":
        proposal = run.get("actionProposalId")
        which = f" on proposal {clean_name(proposal, 64)}" if proposal else ""
        return f"- run {name} waits for a decision{which}. See ef_list_pending_actions."
    if status in ("completed", "failed"):
        return f"- run {name} {status}. See ef_list_runs."
    return None


def notices(plane: Plane, state: Any, session_id: Any) -> str | None:
    """What changed for this session's runs. Each run is reported once."""

    if not session_id:
        return None
    session = str(session_id)
    mine = {item.get("run") for item in _watched(state) if item.get("session") == session}
    if not mine:
        return None
    lines = []
    told = []
    for run in _read_runs(plane):
        if not isinstance(run, dict) or str(run.get("id")) not in mine:
            continue
        line = _line(run)
        if line:
            lines.append(line)
            told.append({"session": session, "run": str(run.get("id"))})
    if not lines:
        return None
    with _lock:
        state.set(_KEY, [item for item in _watched(state) if item not in told])
    return "\n".join(["EventForge runs started from this session (tell the user once):", *lines])
