import { useState } from "react";
import { Clock3 } from "lucide-react";
import type { AuditItem } from "../api";
import type { Resource } from "../use-dashboard";
import { relativeTime } from "./format";
import { Empty, Panel, ResourceBoundary } from "./ui";

const PREVIEW = 5;

/** Filters what `GET /audit` returned; the control plane has no audit search. */
export function filterAudit(entries: AuditItem[], query: string, kind: string): AuditItem[] {
  const needle = query.trim().toLowerCase();
  return entries.filter(
    (entry) =>
      (!kind || entry.kind === kind) &&
      (!needle ||
        `${entry.message} ${entry.kind} ${entry.subjectId ?? ""}`.toLowerCase().includes(needle)),
  );
}

function download(entries: AuditItem[]): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(entries, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `eventforge-audit-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  // Revoking at once can cancel the download before it has started.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function AuditPanel({ resource }: { resource: Resource<AuditItem[]> }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [all, setAll] = useState(false);
  const kinds = [...new Set(resource.data.map((entry) => entry.kind))].sort();
  const matches = filterAudit(resource.data, query, kind);
  const shown = all ? matches : matches.slice(0, PREVIEW);

  return (
    <Panel
      title="Audit trail"
      icon={<Clock3 size={17} />}
      action={
        <button
          type="button"
          className="quiet-button text-xs"
          disabled={matches.length === 0}
          onClick={() => download(matches)}
        >
          Export JSON
        </button>
      }
    >
      <ResourceBoundary
        resource={resource}
        empty="Audit entries appear for every event, run, forge, and approval."
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <input
            type="search"
            aria-label="Search the audit trail"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="forge-input min-w-0 flex-1 rounded-lg px-3 py-2 text-sm"
          />
          <select
            aria-label="Filter by kind"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
            className="forge-input rounded-lg px-2 py-2 text-sm"
          >
            <option value="">All kinds</option>
            {kinds.map((item) => (
              <option key={item} value={item}>
                {item.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </div>
        {shown.length === 0 ? (
          <Empty text="No audit entry matches." />
        ) : (
          <div className={`space-y-3 ${all ? "max-h-96 overflow-y-auto" : ""}`}>
            {shown.map((entry) => (
              <div key={entry.id} className="audit-row flex gap-3">
                <div className="audit-dot mt-1.5 h-2 w-2 shrink-0 rounded-full" />
                <div className="min-w-0">
                  <p className="secondary-text break-words text-sm leading-5">{entry.message}</p>
                  <p className="dim-text mt-1 text-xs">
                    {entry.kind.replaceAll("_", " ")} · {relativeTime(entry.createdAt)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
        {matches.length > PREVIEW && (
          <button type="button" className="quiet-button mt-3 text-xs" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `View all ${matches.length}`}
          </button>
        )}
      </ResourceBoundary>
    </Panel>
  );
}
