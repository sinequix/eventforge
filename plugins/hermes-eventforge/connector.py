"""The source of a connector draft, so it can be read before it is decided.

The files come from a model or a user request. They are untrusted: line breaks
and punctuation are kept so the code stays readable, hidden characters are made
visible, and every line is prefixed so none can pass for the plugin's own words.
"""

from __future__ import annotations

import hashlib
import json
import unicodedata
from typing import Any

from .prompt import clean_name, quoted

# One page fits a chat message. Every page can be asked for, so nothing is unreadable.
PAGE_CHARS = 3000
_LINE_CHARS = 400
_NAMES_SHOWN = 6
# How much of the digest people compare. The always-allow key uses all of it.
DIGEST_SHOWN = 16


def files_of(job: dict[str, Any]) -> list[tuple[str, str]] | None:
    """``(path, content)`` pairs, or ``None`` when the draft's files cannot all be read."""

    files = job.get("generatedFiles")
    if not isinstance(files, list) or not files:
        return None
    pairs = []
    for item in files:
        if not isinstance(item, dict):
            return None
        path, content = item.get("path"), item.get("content")
        if not isinstance(path, str) or not isinstance(content, str):
            return None
        pairs.append((path, content))
    return pairs


def source_digest(files: list[tuple[str, str]]) -> str:
    """SHA-256 over every path and content. The prompt, command and tool share it."""

    canonical = json.dumps(sorted(files), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("ascii")).hexdigest()


def server_digest(job: dict[str, Any]) -> str | None:
    """The control plane's ``filesDigest``, or ``None`` when it sent none.

    It is the value a decision sends back. An older control plane has none.
    """

    value = job.get("filesDigest")
    return value if isinstance(value, str) and 0 < len(value) <= 200 else None


def shown_digest(job: dict[str, Any], files: list[tuple[str, str]] | None) -> str | None:
    """The one digest people see: the server's, or the local one on an older plane."""

    value = server_digest(job)
    if value is None and files is not None:
        value = source_digest(files)
    return clean_name(value, DIGEST_SHOWN * 4)[:DIGEST_SHOWN] if value else None


def file_names(files: list[tuple[str, str]]) -> str:
    shown = ", ".join(quoted(path, 60) for path, _content in files[:_NAMES_SHOWN])
    hidden = len(files) - _NAMES_SHOWN
    return f"{shown} and {hidden} more not shown" if hidden > 0 else shown


def _visible(line: str) -> str:
    """Control, format and odd space characters written out, fences broken."""

    text = "".join(
        char
        if char in " \t" or unicodedata.category(char)[0] not in "CZ"
        else f"\\u{ord(char):04x}"
        for char in line
    )
    # A run of backticks would close the chat code block around the source.
    while "```" in text:
        text = text.replace("```", "`` `")
    return text.replace("<!", "< !").replace("<@", "< @")


def _lines(files: list[tuple[str, str]]) -> list[str]:
    lines = []
    for path, content in files:
        lines.append(f"== file {quoted(path, 120)} ({len(content)} characters)")
        for line in content.split("\n"):
            text = _visible(line)
            lines.append(f"| {text[:_LINE_CHARS]}")
            # A long line carries on; nothing in it is dropped.
            for start in range(_LINE_CHARS, len(text), _LINE_CHARS):
                lines.append(f"+ {text[start : start + _LINE_CHARS]}")
    return lines


def pages(files: list[tuple[str, str]]) -> list[str]:
    """The whole source cut into pages at line boundaries."""

    result: list[str] = []
    current: list[str] = []
    size = 0
    for line in _lines(files):
        if current and size + len(line) + 1 > PAGE_CHARS:
            result.append("\n".join(current))
            current, size = [], 0
        current.append(line)
        size += len(line) + 1
    if current:
        result.append("\n".join(current))
    return result


def findings_of(job: dict[str, Any]) -> tuple[bool, list[str]]:
    """Whether validation passed, and its first findings, cleaned."""

    validation = job.get("validation")
    if not isinstance(validation, dict):
        return False, []
    findings = validation.get("findings")
    shown = [clean_name(item, 200) for item in findings[:8]] if isinstance(findings, list) else []
    return validation.get("passed") is True, shown
