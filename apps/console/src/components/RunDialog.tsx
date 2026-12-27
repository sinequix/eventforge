import { X } from "lucide-react";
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
};

export function RunDialog({ run, event, action, onOpenEvent, onOpenAction, onClose }: Props) {
  const dialogRef = useDialog(onClose);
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
          <button type="button" aria-label="Close" className="icon-button" onClick={onClose}>
            <X />
          </button>
        </div>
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
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          {event && (
            <button type="button" className="quiet-button" onClick={() => onOpenEvent(event)}>
              Open event
            </button>
          )}
          {action && (
            <button type="button" className="quiet-button" onClick={() => onOpenAction(action)}>
              Open proposal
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
