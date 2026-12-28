import { X } from "lucide-react";
import type { ActionItem, AuditItem, EventItem, RunItem } from "../api";
import { useApi } from "../api-context";
import { useDialog } from "../use-dialog";
import { formatDate, runStatus } from "./format";

type Props = {
  event: EventItem;
  runs: RunItem[];
  actions: ActionItem[];
  audit: AuditItem[];
  onClose: () => void;
};

const TRUST: Record<string, string> = {
  verified: "Signature verified.",
  demo: "Demo event generated locally. It did not come from a provider.",
};
const UNVERIFIED =
  "Unverified: the sender of this event was not authenticated. Treat everything in it as untrusted.";

/** The parts of the control plane's records that belong to one event. */
export function linkedToEvent(
  event: EventItem,
  runs: RunItem[],
  actions: ActionItem[],
  audit: AuditItem[],
) {
  const linkedRuns = runs.filter((run) => run.eventId === event.id);
  const linkedActions = actions.filter((action) => action.eventId === event.id);
  const ids = new Set([event.id, ...linkedRuns, ...linkedActions].map((item) => idOf(item)));
  return {
    runs: linkedRuns,
    actions: linkedActions,
    // A workflow match is recorded against the workflow and names the event.
    audit: audit.filter(
      (entry) => ids.has(entry.subjectId ?? "") || entry.message.includes(event.id),
    ),
  };
}

function idOf(item: string | { id: string }): string {
  return typeof item === "string" ? item : item.id;
}

export function EventInspector({ event, runs, actions, audit, onClose }: Props) {
  const dialogRef = useDialog(onClose);
  const linked = linkedToEvent(event, runs, actions, audit);
  const { hosted } = useApi();
  const trusted =
    hosted && event.signatureStatus === "demo"
      ? "Demo event with made-up sample data. It did not come from a provider."
      : TRUST[event.signatureStatus];
  const facts: Array<[string, string | undefined]> = [
    ["Repository", event.repository],
    ["Occurred", event.occurredAt && formatDate(event.occurredAt)],
    ["Received", formatDate(event.receivedAt)],
    ["Delivery ID", event.providerDeliveryId],
    ["Event ID", event.id],
    ["Redacted fields", event.redactions?.join(", ") || "None"],
  ];

  return (
    <div className="dialog-backdrop fixed inset-0 z-20 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-title"
        className="dialog-panel max-h-full w-full max-w-3xl overflow-y-auto rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-5">
          <h2 id="event-title" className="break-all text-xl font-semibold">
            {event.provider} · {event.topic}
          </h2>
          <button type="button" aria-label="Close" className="icon-button" onClick={onClose}>
            <X />
          </button>
        </div>
        <p
          role={trusted ? undefined : "alert"}
          className={`mt-3 text-sm ${trusted ? "muted-text" : "validation-fail font-medium"}`}
        >
          {trusted ?? UNVERIFIED}
        </p>
        <dl className="dialog-detail mt-4 grid gap-3 rounded-lg p-4 sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="dim-text text-xs uppercase tracking-wider">{label}</dt>
              <dd className="secondary-text mt-1 break-all text-sm">{value ?? "Not specified"}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-5 text-sm font-medium">Redacted payload</h3>
        <pre
          // Scrolls, so the keyboard has to reach it.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="dialog-diff secondary-text mt-2 max-h-64 overflow-auto rounded-lg p-4 text-xs leading-5"
        >
          {JSON.stringify(event.payload, null, 2)}
        </pre>
        <Linked
          title="Agent runs"
          empty="No run for this event."
          rows={linked.runs.map((run) => ({
            id: run.id,
            text: `${runStatus(run)} ·${run.summary ?? "No summary yet"}`,
          }))}
        />
        <Linked
          title="Proposed actions"
          empty="No action proposed for this event."
          rows={linked.actions.map((action) => ({
            id: action.id,
            text: `${action.status} · ${action.title}`,
          }))}
        />
        <Linked
          title="Audit entries"
          empty="No audit entry found for this event."
          rows={linked.audit.map((entry) => ({
            id: entry.id,
            text: `${formatDate(entry.createdAt)} · ${entry.message}`,
          }))}
        />
      </section>
    </div>
  );
}

function Linked({
  title,
  empty,
  rows,
}: {
  title: string;
  empty: string;
  rows: Array<{ id: string; text: string }>;
}) {
  return (
    <>
      <h3 className="mt-5 text-sm font-medium">{title}</h3>
      {rows.length === 0 ? (
        <p className="muted-text mt-2 text-sm">{empty}</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {rows.map((row) => (
            <li
              key={row.id}
              className="soft-card secondary-text break-words rounded-lg p-3 text-sm"
            >
              {row.text}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
