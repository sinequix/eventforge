import { useState } from "react";
import { Bot } from "lucide-react";
import type { RunItem } from "../api";
import { useApi } from "../api-context";
import type { Resource } from "../use-dashboard";
import { relativeTime, runStatus } from "./format";
import { Panel, ResourceBoundary, ViewAll } from "./ui";

const PREVIEW = 4;

export function RunLog({
  resource,
  onOpen,
}: {
  resource: Resource<RunItem[]>;
  onOpen: (run: RunItem) => void;
}) {
  const { hosted } = useApi();
  const [all, setAll] = useState(false);
  const shown = all ? resource.data : resource.data.slice(0, PREVIEW);
  return (
    <Panel title="Agent run log" icon={<Bot size={17} />}>
      <ResourceBoundary
        resource={resource}
        empty={
          hosted
            ? "Investigations will appear here."
            : "Investigations will appear here with resumable Codex thread IDs."
        }
      >
        <div className={`space-y-3 ${all ? "max-h-[32rem] overflow-y-auto" : ""}`}>
          {shown.map((run) => (
            <button
              type="button"
              key={run.id}
              className="soft-card block w-full rounded-lg p-3.5 text-left"
              aria-haspopup="dialog"
              onClick={() => onOpen(run)}
            >
              <span className="mb-2 flex items-center justify-between">
                <span className="status-pill status-demo">{runStatus(run)}</span>
                <span className="muted-text text-xs">{relativeTime(run.startedAt)}</span>
              </span>
              <span className="secondary-text line-clamp-2 text-sm leading-5">
                {run.summary ??
                  (run.status === "queued"
                    ? "Waiting for a free agent slot."
                    : "Starting investigation…")}
              </span>
              {run.threadId && (
                <span className="thread-id mt-2 block truncate font-mono text-[11px]">
                  {hosted ? "Thread" : "Codex thread"} · {run.threadId}
                </span>
              )}
            </button>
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
