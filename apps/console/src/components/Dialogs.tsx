import { Check, FileCode2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ActionItem, DecisionFailure, ForgeItem } from "../api";
import { useDialog } from "../use-dialog";
import { decisionSummary } from "./DecisionHistory";
import { formatDate } from "./format";
import { HiddenWarning, Revealed } from "./hidden-text";

type DecisionProps = {
  busy: boolean;
  onClose: () => void;
  onDecide: (approved: boolean) => void;
};

function expiry(value: string | undefined): string {
  return value ? formatDate(value) : "No expiry set";
}

/**
 * When the decision buttons go away, focus moves to the close button rather than
 * being lost with them.
 */
function useKeptFocus(settled: boolean, dialogRef: RefObject<HTMLElement | null>) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (settled && (!dialogRef.current?.contains(active) || active?.matches(":disabled")))
      closeRef.current?.focus();
  }, [settled, dialogRef]);
  return closeRef;
}

type ApprovalProps = Omit<DecisionProps, "onDecide"> & {
  action: ActionItem;
  /** The version the reviewer opened, which is the one a decision is sent for. */
  seenVersion?: number;
  /** The control plane no longer lists this proposal. */
  missing?: boolean;
  failure?: DecisionFailure;
  onDecide: (approved: boolean, reason?: string) => void;
  /** The signed-in role may not decide. */
  readOnly?: boolean;
};

export function ApprovalDialog({
  action,
  seenVersion = action.version,
  missing,
  busy,
  failure,
  onClose,
  onDecide,
  readOnly,
}: ApprovalProps) {
  const [reason, setReason] = useState("");
  const decide = (approved: boolean) => onDecide(approved, reason.trim() || undefined);
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const dialogRef = useDialog(close);
  // While our own decision is being recorded, a new status is just its result.
  const settled = !busy && (missing || action.status !== "pending");
  const changed = !settled && !busy && action.version !== seenVersion;
  const blocks = changed ? "all" : failure?.blocks;
  const note = missing
    ? "The control plane no longer lists this proposal, so it cannot be decided."
    : settled
      ? action.status === "expired"
        ? "This proposal expired, so it can no longer be decided."
        : `This proposal is already ${action.status}. No decision is needed here.`
      : changed
        ? "This proposal changed since you opened it. Close this dialog and open it again to review the current version."
        : undefined;
  const closeRef = useKeptFocus(settled, dialogRef);
  return (
    <div className="dialog-backdrop fixed inset-0 z-20 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        aria-describedby="approval-description"
        className="dialog-panel max-h-full w-full max-w-2xl overflow-y-auto rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-5">
          <div>
            <p className="warning-label mb-2 text-xs font-medium uppercase tracking-[.18em]">
              {settled ? "Proposal" : "Approval required"}
            </p>
            <h2 id="approval-title" className="text-xl font-semibold">
              <Revealed text={action.title} />
            </h2>
            <p id="approval-description" className="muted-text mt-2 text-sm">
              {settled
                ? "The proposed capabilities and diff are shown for reference."
                : "This action has not been executed. Review its proposed capabilities and diff before deciding."}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            className="icon-button"
            disabled={busy}
            onClick={close}
          >
            <X />
          </button>
        </div>
        <HiddenWarning
          fields={[
            ["Title", action.title],
            ["Diff", action.diff ?? ""],
          ]}
        />
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Requested capabilities</p>
            <p className="secondary-text mt-2 text-sm">{action.requiredCapabilities.join(", ")}</p>
          </div>
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Risk assessment</p>
            <p className="warning-label mt-2 text-sm capitalize">{action.risk} risk</p>
          </div>
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Repository</p>
            <p className="secondary-text mt-2 break-all text-sm">
              {action.resources?.repository ?? "Not specified"}
            </p>
          </div>
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Provider</p>
            <p className="secondary-text mt-2 text-sm">
              {action.resources?.provider ?? "Not specified"}
            </p>
          </div>
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Expires</p>
            <p className="secondary-text mt-2 text-sm">{expiry(action.expiresAt)}</p>
          </div>
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Versions</p>
            <p className="secondary-text mt-2 text-sm">
              Proposal v{action.version ?? "?"} · Policy v{action.policyVersion ?? "?"}
            </p>
          </div>
        </div>
        <pre className="dialog-diff secondary-text mt-4 max-h-56 overflow-auto rounded-lg p-4 text-xs leading-5">
          <Revealed text={action.diff ?? "No code diff supplied."} />
        </pre>
        {!readOnly && (
          <label className="dim-text mt-4 block text-xs uppercase tracking-wider">
            Reason (optional)
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              disabled={busy || settled || blocks === "all"}
              className="forge-input mt-2 min-h-16 w-full resize-y rounded-lg p-3 text-sm normal-case tracking-normal"
            />
          </label>
        )}
        {failure && (
          <div role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
            <p>{failure.message}</p>
            {failure.reasons.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs">
                {failure.reasons.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {action.status !== "pending" && (
          <div className="dialog-detail mt-4 rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Decision</p>
            <p className="secondary-text mt-2 break-words text-sm">{decisionSummary(action)}</p>
            {action.decisionReason && (
              <p className="secondary-text mt-1 break-words text-sm">
                Reason: {action.decisionReason}
              </p>
            )}
          </div>
        )}
        {note && !failure && (
          <p role="status" className="notice mt-4 rounded-lg px-4 py-3 text-sm">
            {note}
          </p>
        )}
        {!settled && readOnly && (
          <p className="muted-text mt-6 text-right text-sm">
            Your role can read this but not decide it.
          </p>
        )}
        {!settled && !readOnly && (
          <div className="mt-6 flex justify-end gap-3">
            <button
              type="button"
              className="quiet-button"
              disabled={busy || blocks === "all"}
              onClick={() => decide(false)}
            >
              <X size={15} /> Reject
            </button>
            <button
              type="button"
              className="action-button"
              disabled={busy || blocks !== undefined}
              onClick={() => decide(true)}
            >
              <Check size={15} /> {busy ? "Recording…" : "Approve action"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

type ForgeReviewProps = DecisionProps & {
  forge: ForgeItem;
  /** The status the reviewer opened. */
  seenStatus?: string;
  /** The control plane no longer lists this draft. */
  missing?: boolean;
  failure?: string;
  selectedFilePath?: string;
  onSelectFile: (path: string) => void;
  /** The signed-in role may not decide. */
  readOnly?: boolean;
};

export function ForgeReviewDialog({
  forge,
  seenStatus = forge.status,
  missing,
  failure,
  busy,
  selectedFilePath,
  onSelectFile,
  onClose,
  onDecide,
  readOnly,
}: ForgeReviewProps) {
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const dialogRef = useDialog(close);
  const decidable = !missing && (busy || forge.status === "validated");
  const closeRef = useKeptFocus(!decidable, dialogRef);
  const selectedFile =
    forge.generatedFiles.find((file) => file.path === selectedFilePath) ?? forge.generatedFiles[0];
  const selectAdjacent = (currentIndex: number, offset: number) => {
    if (forge.generatedFiles.length === 0) return;
    const nextIndex =
      (currentIndex + offset + forge.generatedFiles.length) % forge.generatedFiles.length;
    const next = forge.generatedFiles[nextIndex];
    if (next) {
      onSelectFile(next.path);
      window.requestAnimationFrame(() =>
        document.getElementById(`forge-tab-${nextIndex}`)?.focus(),
      );
    }
  };

  return (
    <div className="dialog-backdrop fixed inset-0 z-20 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="forge-review-title"
        aria-describedby="forge-review-description"
        className="dialog-panel forge-review-panel w-full max-w-5xl rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-5">
          <div>
            <p className="eyebrow mb-2 text-xs font-medium uppercase tracking-[.18em]">
              Forge safety review
            </p>
            <h2 id="forge-review-title" className="text-xl font-semibold">
              Generated connector artifact
            </h2>
            <p id="forge-review-description" className="muted-text mt-2 max-w-3xl text-sm">
              Review the requested capabilities, validation results, and every generated file.
              Approval records the artifact; it does not install or execute it.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close forge review"
            className="icon-button"
            disabled={busy}
            onClick={close}
          >
            <X />
          </button>
        </div>
        <div className="mt-5 grid gap-4 md:grid-cols-[1.2fr_.8fr]">
          <div className="dialog-detail rounded-lg p-4">
            <p className="dim-text text-xs uppercase tracking-wider">Requested capabilities</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {forge.requestedScopes.map((scope) => (
                <span className="forge-scope" key={scope}>
                  {scope}
                </span>
              ))}
            </div>
          </div>
          <div
            className={`forge-validation rounded-lg p-4 ${forge.validation.passed ? "forge-validation-pass" : "forge-validation-fail"}`}
          >
            <p className="dim-text text-xs uppercase tracking-wider">Validation report</p>
            <p className="mt-2 text-sm font-medium">
              {forge.validation.passed
                ? "Scanner passed — no blocked patterns found."
                : "Scanner blocked this artifact."}
            </p>
            {forge.validation.findings.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs">
                {forge.validation.findings.map((finding) => (
                  <li key={finding}>{finding}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="forge-review-grid mt-4">
          <div role="tablist" aria-label="Generated files" className="forge-file-list">
            {forge.generatedFiles.map((file, index) => (
              <button
                key={file.path}
                id={`forge-tab-${index}`}
                role="tab"
                aria-controls="forge-source"
                aria-selected={file.path === selectedFile?.path}
                tabIndex={file.path === selectedFile?.path ? 0 : -1}
                className="forge-file-tab"
                onClick={() => onSelectFile(file.path)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                    event.preventDefault();
                    selectAdjacent(index, 1);
                  } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                    event.preventDefault();
                    selectAdjacent(index, -1);
                  }
                }}
              >
                <FileCode2 size={15} />
                {file.path}
              </button>
            ))}
          </div>
          <pre
            id="forge-source"
            role="tabpanel"
            tabIndex={0}
            aria-labelledby={`forge-tab-${Math.max(
              0,
              forge.generatedFiles.findIndex((file) => file.path === selectedFile?.path),
            )}`}
            className="dialog-diff forge-source secondary-text overflow-auto rounded-lg p-4 text-xs leading-5"
          >
            {selectedFile?.content ?? "No generated files were returned."}
          </pre>
        </div>
        {failure && (
          <div role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
            {failure}
          </div>
        )}
        {decidable && readOnly ? (
          <p className="muted-text mt-6 text-right text-sm">
            Only a workspace owner can decide this draft.
          </p>
        ) : decidable ? (
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => onDecide(false)}
            >
              <X size={15} /> Reject artifact
            </button>
            <button
              type="button"
              className="action-button"
              disabled={busy || !forge.validation.passed}
              onClick={() => onDecide(true)}
            >
              <Check size={15} /> {busy ? "Recording…" : "Approve artifact"}
            </button>
          </div>
        ) : (
          <p role="status" className="muted-text mt-6 text-right text-sm">
            {missing
              ? "The control plane no longer lists this draft, so it cannot be decided."
              : forge.status === seenStatus
                ? `This artifact is ${forge.status}.`
                : `This artifact is ${forge.status}. It was decided somewhere else.`}
          </p>
        )}
      </section>
    </div>
  );
}
