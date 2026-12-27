import { useState } from "react";
import { History } from "lucide-react";
import type { ActionItem } from "../api";
import type { Resource } from "../use-dashboard";
import { formatDate } from "./format";
import { revealHidden } from "./hidden-text";
import { Panel, ResourceBoundary, ViewAll } from "./ui";

const PREVIEW = 5;

/** An expired proposal has no decision time, so its expiry stands in. */
export function decidedTime(action: ActionItem): string | undefined {
  return action.decidedAt ?? (action.status === "expired" ? action.expiresAt : undefined);
}

export function decisionSummary(action: ActionItem): string {
  const time = decidedTime(action);
  return [action.status, action.reviewer && `by ${action.reviewer}`, time && formatDate(time)]
    .filter(Boolean)
    .join(" · ");
}

/** Proposals that no longer wait for a decision, newest first. */
export function decided(actions: ActionItem[]): ActionItem[] {
  const time = (action: ActionItem) => Date.parse(decidedTime(action) ?? "") || 0;
  return actions.filter((action) => action.status !== "pending").sort((a, b) => time(b) - time(a));
}

export function DecisionHistory({
  resource,
  onOpen,
}: {
  resource: Resource<ActionItem[]>;
  onOpen: (action: ActionItem) => void;
}) {
  const [all, setAll] = useState(false);
  const history = decided(resource.data);
  const shown = all ? history : history.slice(0, PREVIEW);
  return (
    <Panel title="Decision history" icon={<History size={17} />}>
      <ResourceBoundary
        resource={{ ...resource, data: history }}
        empty="No proposal has been decided or has expired yet."
      >
        <div className={`space-y-3 ${all ? "max-h-96 overflow-y-auto" : ""}`}>
          {shown.map((action) => (
            <button
              type="button"
              key={action.id}
              className="soft-card block w-full rounded-lg p-3.5 text-left"
              aria-haspopup="dialog"
              onClick={() => onOpen(action)}
            >
              <span className="block break-words text-sm font-medium">
                {revealHidden(action.title)}
              </span>
              <span className="muted-text mt-1 block text-xs">{decisionSummary(action)}</span>
              {action.decisionReason && (
                <span className="secondary-text mt-1 block break-words text-xs">
                  Reason: {action.decisionReason}
                </span>
              )}
            </button>
          ))}
        </div>
        <ViewAll total={history.length} preview={PREVIEW} all={all} onToggle={() => setAll(!all)} />
      </ResourceBoundary>
    </Panel>
  );
}
