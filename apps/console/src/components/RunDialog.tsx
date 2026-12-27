import { X } from "lucide-react";
import { useCallback } from "react";
import type { ActionItem, EventItem, RunItem } from "../api";
import { useDialog } from "../use-dialog";
import { formatDate } from "./format";

type Props = {
  run: RunItem;
  event?: EventItem;
  action?: ActionItem;
  onOpenEvent: (event: EventItem) => void;
  onOpenAction: (action: ActionItem) => void;
  onClose: () => void;
  /** Offered for a failed run whose workflow and event are known. */
  onRetry?: () => void;
  retrying?: boolean;
  /** Another run of this workflow for this event is queued or running. */
  underway?: boolean;
  retryFailure?: string;
  /** What became of the retry that opened this run. */
  note?: string;
};

export function RunDialog({
  run,
  event,
  action,
  onOpenEvent,
  onOpenAction,
  onClose,
  onRetry,
  retrying,
  underway,
  retryFailure,
  note,
}: Props) {
  const close = useCallback(() => {
    if (!retrying) onClose();
  }, [retrying, onClose]);
  const dialogRef = useDialog(close);
  // While retrying, the queued or running one is this retry.
  const blocked = underway && !retrying;
  const result = run.structuredResult;

  return (
    <div className="dialog-backdrop fixed inset-0 z-20 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="run-title"
        className="dialog-panel max-h-full w-full max-w-3xl overflow-y-auto rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-5">
          <div>
            <h2 id="run-title" className="text-xl font-semibold">
              Agent run · {run.status.replaceAll("_", " ")}
            </h2>
            <p className="muted-text mt-2 text-sm">
              Started {formatDate(run.startedAt)}
              {run.finishedAt && ` · finished ${formatDate(run.finishedAt)}`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            className="icon-button"
            disabled={retrying}
            onClick={close}
          >
            <X />
          </button>
        </div>
        {note && (
          <p role="status" className="notice mt-4 rounded-lg px-4 py-3 text-sm">
            {note}
          </p>
        )}
        <p className="secondary-text mt-4 whitespace-pre-wrap break-words text-sm leading-6">
          {run.summary ?? "No summary yet."}
        </p>
        {result ? (
          <>
            <p className="warning-label mt-4 text-sm capitalize">{result.risk} risk</p>
            <Section title="Findings" items={result.findings} />
            <Section title="Requested actions" items={result.requestedActions} />
            <Section title="Validation" items={result.validation} />
          </>
        ) : (
          <p className="muted-text mt-4 text-sm">This run recorded no structured result.</p>
        )}
        {run.threadId && (
          <p className="thread-id mt-4 break-all font-mono text-[11px]">
            Codex thread · {run.threadId}
          </p>
        )}
        {retryFailure && (
          <div role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
            {retryFailure}
          </div>
        )}
        {onRetry && (
          <p className="muted-text mt-4 text-sm">
            {blocked
              ? "Another investigation of this event is already queued or running."
              : "Retrying starts a new investigation and uses one run from the hourly agent-run quota."}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          {event && (
            <button
              type="button"
              className="quiet-button"
              disabled={retrying}
              onClick={() => onOpenEvent(event)}
            >
              Open event
            </button>
          )}
          {action && (
            <button
              type="button"
              className="quiet-button"
              disabled={retrying}
              onClick={() => onOpenAction(action)}
            >
              Open proposal
            </button>
          )}
          {onRetry && !blocked && (
            <button type="button" className="action-button" disabled={retrying} onClick={onRetry}>
              {retrying ? "Retrying…" : "Retry investigation"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function Section({ title, items }: { title: string; items: string[] }) {
  return (
    <>
      <h3 className="mt-5 text-sm font-medium">{title}</h3>
      {items.length === 0 ? (
        <p className="muted-text mt-2 text-sm">None reported.</p>
      ) : (
        <ul className="secondary-text mt-2 list-disc space-y-1 pl-5 text-sm">
          {items.map((item, index) => (
            <li key={index} className="break-words">
              {item}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
