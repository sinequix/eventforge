import { useState } from "react";
import { Bot } from "lucide-react";
import type { RunItem } from "../api";
import type { Resource } from "../use-dashboard";
import { relativeTime } from "./format";
import { Panel, ResourceBoundary, ViewAll } from "./ui";

const PREVIEW = 4;

export function RunLog({ resource }: { resource: Resource<RunItem[]> }) {
  const [all, setAll] = useState(false);
  const shown = all ? resource.data : resource.data.slice(0, PREVIEW);
  return (
    <Panel title="Agent run log" icon={<Bot size={17} />}>
      <ResourceBoundary
        resource={resource}
        empty="Investigations will appear here with resumable Codex thread IDs."
      >
        <div className={`space-y-3 ${all ? "max-h-[32rem] overflow-y-auto" : ""}`}>
          {shown.map((run) => (
            <div key={run.id} className="soft-card rounded-lg p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="status-pill status-demo">{run.status.replaceAll("_", " ")}</span>
                <span className="muted-text text-xs">{relativeTime(run.startedAt)}</span>
              </div>
              <p className="secondary-text line-clamp-2 text-sm leading-5">
                {run.summary ??
                  (run.status === "queued"
                    ? "Waiting for a free agent slot."
                    : "Starting investigation…")}
              </p>
              {run.threadId && (
                <p className="thread-id mt-2 truncate font-mono text-[11px]">
                  Codex thread · {run.threadId}
                </p>
              )}
            </div>
          ))}
        </div>
        <ViewAll
          total={resource.data.length}
          preview={PREVIEW}
          all={all}
          onToggle={() => setAll(!all)}
        />
      </ResourceBoundary>
    </Panel>
  );
}
