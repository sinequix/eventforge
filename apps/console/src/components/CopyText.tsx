import { useState } from "react";

/** A value to take elsewhere, with a button that copies it. */
export function CopyText({
  label,
  value,
  shown = value,
}: {
  label: string;
  value: string;
  /** What is displayed, when it differs from what is copied. */
  shown?: string;
}) {
  const [state, setState] = useState<"copied" | "failed">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="mt-3">
      <p className="dim-text text-xs">{label}</p>
      <div className="mt-1 flex items-start gap-2">
        <code className="soft-card min-w-0 flex-1 whitespace-pre-wrap break-all rounded-lg p-2.5 font-mono text-xs leading-5">
          {shown}
        </code>
        <button
          type="button"
          className="quiet-button shrink-0 text-xs"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() => void copy()}
        >
          {state === "copied" ? "Copied" : "Copy"}
        </button>
      </div>
      {state === "failed" && (
        <p role="status" className="resource-warning mt-1 text-xs">
          Copying did not work. Select the text and copy it.
        </p>
      )}
    </div>
  );
}
