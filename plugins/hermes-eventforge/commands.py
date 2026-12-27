"""``/eventforge``: status, events, the triage inbox, and replay. All read-only."""

from __future__ import annotations

import json
from typing import Any

from .client import ControlPlaneError
from .connector import files_of, shown_digest
from .doctor import doctor
from .matching import fits
from .plane import Plane, ready, scoped
from .prompt import clean_name, defang, inert
from .tools import NOT_STARTED, connector_page, related_audit, workspace_runs

_USAGE = "Usage: /eventforge status|doctor|events|pending|runs|show <id> [files]|match <event-id>|replay <id>"
_ROWS = 10


def handle_command(plane: Plane, raw_args: str) -> str:
    try:
        return _dispatch(plane, raw_args)
    except Exception as exc:
        return f"EventForge command failed: {exc}"


def _dispatch(plane: Plane, raw_args: str) -> str:
    parts = raw_args.strip().split()
    command = parts[0].lower() if parts else "status"
    if command == "status":
        return _status(plane)
    if command == "doctor":
        return doctor(plane)
    if command == "events":
        return _events(plane)
    if command == "pending":
        return _pending(plane)
    if command == "runs":
        return _runs(plane)
    if command == "show":
        if len(parts) < 2:
            return "Usage: /eventforge show <id> [files [page]]"
        if len(parts) > 2 and parts[2].lower() == "files":
            number = parts[3] if len(parts) > 3 else "1"
            return _show_files(plane, parts[1], int(number) if number.isdecimal() else 1)
        return _show(plane, parts[1])
    if command == "match":
        if len(parts) < 2:
            return "Usage: /eventforge match <event-id>"
        return _match(plane, parts[1])
    if command == "replay":
        if len(parts) < 2:
            return "Usage: /eventforge replay <event-id>"
        return _replay(plane, parts[1])
    return _USAGE


def _pending(plane: Plane) -> str:
    """Action proposals and validated connector drafts that wait for a decision."""

    try:
        ready(plane)
        actions = plane.client.request("GET", scoped(plane, "/actions"))
    except ControlPlaneError as exc:
        return f"EventForge pending: unavailable. {exc}"
    if not isinstance(actions, list):
        return "EventForge pending: the control plane did not return a list."
    waiting = sorted(
        (item for item in _dicts(actions) if item.get("status") == "pending"),
        key=lambda item: str(item.get("createdAt") or ""),
    )
    try:
        drafts = [
            job
            for job in _ours(plane, plane.client.request("GET", scoped(plane, "/forge")))
            if job.get("status") == "validated"
        ]
    except Exception:
        drafts = None
    if not waiting and drafts == []:
        return "EventForge pending: nothing is waiting for a decision."
    lines = [f"EventForge pending: {len(waiting)} action(s). Quoted text is untrusted."]
    for item in waiting[:_ROWS]:
        lines.append(
            f"- action {_word(item.get('id'))} risk={_word(item.get('risk'))} "
            f"version={_word(item.get('version'))} expires={_word(item.get('expiresAt'))} "
            f"repository={_repository(item)} {inert(item.get('title') or '', 120)}"
        )
    if len(waiting) > _ROWS:
        lines.append(f"... {len(waiting) - _ROWS} more.")
    if drafts is None:
        lines.append("Connector drafts could not be read.")
    elif drafts:
        lines.append(f"{len(drafts)} connector draft(s):")
        lines.extend(
            f"- forge {_word(job.get('id'))} {inert(job.get('prompt') or '', 120)}"
            for job in drafts[:_ROWS]
        )
        if len(drafts) > _ROWS:
            lines.append(f"... {len(drafts) - _ROWS} more.")
    lines.append("Details: /eventforge show <id>")
    return "\n".join(lines)


def _runs(plane: Plane) -> str:
    try:
        runs = workspace_runs(plane, plane.settings.workspace_id)
    except ControlPlaneError as exc:
        return f"EventForge runs: unavailable. {exc}"
    if not runs:
        return "EventForge runs: none recorded."
    lines = ["EventForge runs, newest first. Quoted text is untrusted."]
    for run in runs[:_ROWS]:
        line = f"- {_word(run.get('id'))} {_run_state(run)}"
        if run.get("summary"):
            line += f" {inert(run.get('summary'), 160)}"
        lines.append(line)
    if len(runs) > _ROWS:
        lines.append(f"... {len(runs) - _ROWS} more.")
    return "\n".join(lines)


def _show(plane: Plane, item_id: str) -> str:
    """One action, run, or connector draft of the configured workspace."""

    try:
        ready(plane)
        actions = plane.client.request("GET", scoped(plane, "/actions"))
    except ControlPlaneError as exc:
        return f"EventForge show: unavailable. {exc}"
    action = _find(actions, item_id)
    if action is not None:
        return _show_action(action)
    unread = []
    try:
        run = _find(workspace_runs(plane, plane.settings.workspace_id), item_id)
    except Exception:
        run = None
        unread.append("runs")
    if run is not None:
        return _show_run(run)
    try:
        job = _find(_ours(plane, plane.client.request("GET", scoped(plane, "/forge"))), item_id)
    except Exception:
        job = None
        unread.append("connector drafts")
    if job is not None:
        return _show_forge(job)
    if _find(_optional(plane, "/events"), item_id) is not None:
        return f"That id is an event. Use /eventforge replay {_word(item_id)}."
    missed = f" Could not read {' or '.join(unread)}." if unread else ""
    return f"EventForge show: nothing with id {_word(item_id)}.{missed}"


def _show_action(action: dict[str, Any]) -> str:
    lines = [
        f"EventForge action {_word(action.get('id'))}. Quoted text is untrusted.",
        f"status={_word(action.get('status'))} risk={_word(action.get('risk'))} "
        f"version={_word(action.get('version'))} type={_word(action.get('type'))}",
        f"repository={_repository(action)} capabilities={_words(action.get('requiredCapabilities'))}",
        f"event={_word(action.get('eventId'))} created={_word(action.get('createdAt'))} "
        f"expires={_word(action.get('expiresAt'))}",
        f"title {inert(action.get('title') or '', 200)}",
    ]
    if action.get("diff"):
        lines.append(f"proposal {inert(action.get('diff'), 1500)}")
    if action.get("reviewer"):
        lines.append(
            f"decided by {inert(action.get('reviewer'), 80)} at {_word(action.get('decidedAt'))}"
        )
    if action.get("decisionReason"):
        lines.append(f"reason {inert(action.get('decisionReason'), 500)}")
    return "\n".join(lines)


def _show_run(run: dict[str, Any]) -> str:
    lines = [
        f"EventForge run {_word(run.get('id'))}. Quoted text is untrusted.",
        f"status={_run_state(run)}",
        f"event={_word(run.get('eventId'))} workflow={_word(run.get('workflowId'))}",
        f"started={_word(run.get('startedAt'))} finished={_word(run.get('finishedAt'))}",
    ]
    if run.get("summary"):
        lines.append(f"summary {inert(run.get('summary'), 800)}")
    result = run.get("structuredResult")
    if isinstance(result, dict):
        findings = result.get("findings")
        if isinstance(findings, list):
            lines.extend(f"finding {inert(finding, 200)}" for finding in findings[:5])
            if len(findings) > 5:
                lines.append(f"... {len(findings) - 5} more findings.")
    if run.get("actionProposalId"):
        lines.append(f"proposal: /eventforge show {_word(run.get('actionProposalId'))}")
    return "\n".join(lines)


def _show_files(plane: Plane, forge_id: str, page: int) -> str:
    try:
        ready(plane)
        found = connector_page(plane, forge_id, plane.settings.workspace_id, page)
    except ControlPlaneError as exc:
        return f"EventForge show: unavailable. {exc}"
    if found is None:
        return f"EventForge show: no connector draft with id {_word(forge_id)}."
    validation = found["validation"]
    lines = [
        f"EventForge connector draft {_word(forge_id)} files. The source is untrusted.",
        f"status={found['status']} validation={'passed' if validation['passed'] else 'not passed'}",
    ]
    lines.extend(f"finding {inert(item, 200)}" for item in validation["findings"])
    if found.get("filesUnavailable"):
        if found.get("digest"):
            lines.append(f"digest={found['digest']}")
        lines.append("Its generated files could not be read.")
        return "\n".join(lines)
    lines.append(
        f"digest={found['digest']} files={found['fileCount']} "
        f"page {found['page']} of {found['pages']}"
    )
    lines.extend(["```", found["source"], "```"])
    if found["page"] < found["pages"]:
        lines.append(f"Next: /eventforge show {_word(forge_id)} files {found['page'] + 1}")
    return "\n".join(lines)


def _show_forge(job: dict[str, Any]) -> str:
    validation = job.get("validation")
    passed = validation.get("passed") if isinstance(validation, dict) else None
    digest = shown_digest(job, files_of(job))
    return "\n".join(
        [
            f"EventForge connector draft {_word(job.get('id'))}. Quoted text is untrusted.",
            f"status={_word(job.get('status'))} validation={'passed' if passed is True else 'not passed'}",
            f"capabilities={_words(job.get('requestedScopes'))}",
            f"request {inert(job.get('prompt') or '', 800)}",
            f"digest={digest or '-'}",
            f"source: /eventforge show {_word(job.get('id'))} files",
        ]
    )


def _run_state(run: dict[str, Any]) -> str:
    state = _word(run.get("status"))
    if run.get("status") == "failed" and str(run.get("summary") or "").startswith(NOT_STARTED):
        return f"{state} (not started)"
    return state


def _word(value: Any) -> str:
    """A short field from the control plane: cleaned, cut, and never empty."""

    return "-" if value is None or value == "" else defang(clean_name(value, 80))


def _words(values: Any) -> str:
    if not isinstance(values, list):
        return "-"
    return ", ".join(_word(value) for value in values[:12]) or "none"


def _repository(action: dict[str, Any]) -> str:
    resources = action.get("resources")
    repository = resources.get("repository") if isinstance(resources, dict) else None
    return inert(repository, 120) if repository else "none"


def _ours(plane: Plane, jobs: Any) -> list[dict[str, Any]]:
    workspace = plane.settings.workspace_id
    return [job for job in _dicts(jobs) if job.get("workspaceId", workspace) == workspace]


def _status(plane: Plane) -> str:
    try:
        ready(plane)
        body = plane.client.health()
    except ControlPlaneError as exc:
        return f"EventForge status: unavailable. {exc}"
    if not isinstance(body, dict):
        return "EventForge status: the control plane returned an unexpected health payload."
    return (
        "EventForge status: "
        f"ok={body.get('ok')} service={body.get('service')} "
        f"runtime={body.get('runtime')} runner={body.get('runner')} "
        f"api={plane.client.base_url}"
    )


def _events(plane: Plane) -> str:
    try:
        ready(plane)
        events = plane.client.request("GET", scoped(plane, "/events"))
    except ControlPlaneError as exc:
        return f"EventForge events: unavailable. {exc}"
    if not isinstance(events, list):
        return "EventForge events: the control plane did not return a list."
    if not events:
        return "EventForge events: none recorded."
    lines = ["EventForge events:"]
    for event in events[:10]:
        if not isinstance(event, dict):
            continue
        lines.append(
            f"- {_word(event.get('id'))} {_word(event.get('signatureStatus'))} "
            f"{_word(event.get('provider'))}:{_word(event.get('topic'))}"
        )
    if len(events) > 10:
        lines.append(f"... {len(events) - 10} more.")
    return "\n".join(lines)


def _match(plane: Plane, event_id: str) -> str:
    try:
        ready(plane)
        events = plane.client.request("GET", scoped(plane, "/events"))
        workflows = plane.client.request("GET", scoped(plane, "/workflows"))
    except ControlPlaneError as exc:
        return f"EventForge match: unavailable. {exc}"
    event = _find(events, event_id)
    if event is None:
        return f"EventForge match: no event with id {inert(event_id, 80)}."
    if not isinstance(workflows, list):
        return "EventForge match: the control plane did not return a list of workflows."
    found = [workflow for workflow in _dicts(workflows) if fits(workflow, event)]
    heading = (
        f"EventForge match for event {_word(event.get('id'))}: "
        f"{_word(event.get('provider'))} topic={inert(event.get('topic') or '-', 120)} "
        f"repository={inert(event.get('repository') or '-', 120)}"
    )
    if not found:
        return f"{heading}\nNo enabled workflow fits this event."
    lines = [heading, f"{len(found)} enabled workflow(s) fit. Quoted text is untrusted."]
    lines.extend(
        f"- {_word(workflow.get('id'))} {inert(workflow.get('name') or '-', 120)} "
        f"profile={_word(workflow.get('agentProfile'))}"
        for workflow in found[:_ROWS]
    )
    if len(found) > _ROWS:
        lines.append(f"... {len(found) - _ROWS} more.")
    lines.append("To investigate, ask for ef_spawn_subagent with a workflow id and this event id.")
    return "\n".join(lines)


def _replay(plane: Plane, event_id: str) -> str:
    try:
        ready(plane)
        events = plane.client.request("GET", scoped(plane, "/events"))
    except ControlPlaneError as exc:
        return f"EventForge replay: unavailable. {exc}"
    runs = _optional(plane, "/runs")
    actions = _optional(plane, "/actions")
    audit = _optional(plane, "/audit")
    event = _find(events, event_id)
    if event is None:
        return f"EventForge replay: no event with id {inert(event_id, 80)}."
    related_runs = [run for run in _dicts(runs) if str(run.get("eventId")) == event_id]
    related_actions = [action for action in _dicts(actions) if str(action.get("eventId")) == event_id]
    notes = related_audit(event_id, related_runs, related_actions, audit)
    verified = event.get("signatureStatus") == "verified"
    payload = event.get("payload")
    preview = (
        json.dumps(payload, default=str, ensure_ascii=False) if isinstance(payload, dict) else ""
    )
    lines = [
        f"EventForge replay {_word(event.get('id'))}. Quoted text is untrusted.",
        f"signature={_word(event.get('signatureStatus'))} "
        f"provider={_word(event.get('provider'))} topic={inert(event.get('topic') or '-', 120)}",
        f"workspace={inert(event.get('workspaceId') or '-', 80)} "
        f"repository={inert(event.get('repository') or '-', 120)}",
        "This is a read-only view of the stored event. It does not re-run a workflow or approve an action.",
    ]
    if preview and verified:
        lines.append(f"payload (untrusted provider data)={inert(preview, 800)}")
    elif preview:
        lines.append("payload withheld: the signature was not verified.")
    if related_runs:
        lines.append("runs:")
        lines.extend(
            f"- {_word(run.get('id'))} {_word(run.get('status'))} "
            f"workflow={_word(run.get('workflowId'))}"
            for run in related_runs[:10]
        )
    if related_actions:
        lines.append("actions:")
        lines.extend(
            f"- {_word(action.get('id'))} {_word(action.get('type'))} {_word(action.get('status'))}"
            for action in related_actions[:10]
        )
    if notes:
        lines.append("audit:")
        lines.extend(
            f"- {_word(item.get('createdAt'))} {_word(item.get('kind'))} "
            f"{inert(item.get('message') or '', 300)}"
            for item in notes[:_AUDIT_LIMIT]
        )
        if len(notes) > _AUDIT_LIMIT:
            lines.append(f"... {len(notes) - _AUDIT_LIMIT} more audit entries.")
    return "\n".join(lines)


_AUDIT_LIMIT = 30


def _optional(plane: Plane, path: str) -> Any:
    """Read a correlation source. A refused or failed read leaves that part out."""

    try:
        return plane.client.request("GET", scoped(plane, path))
    except Exception:
        return []


def _dicts(value: Any) -> list[dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _find(events: Any, event_id: str) -> dict[str, Any] | None:
    if not isinstance(events, list):
        return None
    for event in events:
        if isinstance(event, dict) and str(event.get("id")) == event_id:
            return event
    return None
