import { ChevronRight, CircleAlert, ShieldCheck } from "lucide-react";
import type { ActionItem } from "../api";
import type { Resource } from "../use-dashboard";
import { relativeTime } from "./format";
import { findHidden, Revealed } from "./hidden-text";
import { Panel, ResourceBoundary } from "./ui";

const RISK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** Soonest expiry first, then higher risk. A proposal that never expires comes last. */
export function byUrgency(a: ActionItem, b: ActionItem): number {
  const expiry = (action: ActionItem) =>
    Date.parse(action.expiresAt ?? "") || Number.MAX_SAFE_INTEGER;
  return expiry(a) - expiry(b) || (RISK[a.risk] ?? 0) - (RISK[b.risk] ?? 0);
}

export function ApprovalQueue({
  resource,
  onOpen,
}: {
  resource: Resource<ActionItem[]>;
  onOpen: (action: ActionItem) => void;
}) {
  const pending = resource.data.filter((action) => action.status === "pending").sort(byUrgency);
  return (
    <Panel
      title="Approval queue"
      icon={<ShieldCheck size={17} />}
      action={<span className="warning-label text-xs">Default: approval required</span>}
    >
      <ResourceBoundary
        resource={{ ...resource, data: pending }}
        empty="No pending writes. EventForge will never auto-approve a new workflow."
      >
        <div className="space-y-3">
          {pending.map((action) => (
            <button
              type="button"
              key={action.id}
              className="approval-row group flex w-full items-center gap-3 rounded-xl p-4 text-left"
              aria-haspopup="dialog"
              onClick={() => onOpen(action)}
            >
              <CircleAlert size={19} className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium">
                  <Revealed text={action.title} />
                </span>
                {findHidden(`${action.title}\n${action.diff ?? ""}`).length > 0 && (
                  <span className="validation-fail mt-1 block text-xs font-semibold">
                    Contains hidden characters
                  </span>
                )}
                <span className="muted-text mt-1 block text-xs">
                  {action.type.replaceAll("_", " ")} · {action.requiredCapabilities.join(", ")}
                </span>
                <span className="muted-text mt-1 block break-words text-xs">
                  <span className={action.risk === "high" ? "validation-fail font-semibold" : ""}>
                    {action.risk} risk
                  </span>{" "}
                  · {action.resources?.repository ?? "no repository"} ·{" "}
                  {action.expiresAt ? `expires ${relativeTime(action.expiresAt)}` : "no expiry"}
                </span>
              </span>
              <ChevronRight size={18} className="approval-chevron shrink-0" />
            </button>
          ))}
        </div>
      </ResourceBoundary>
    </Panel>
  );
}
