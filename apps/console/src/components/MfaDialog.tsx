import { X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { SecondFactor } from "../hosted-api";
import { useDialog } from "../use-dialog";
import { AccountError, accountApi } from "./account-api";
import { CopyText } from "./CopyText";
import { QrCode } from "./QrCode";

/** Base32 in fours, which is easier to type into an app. */
export const grouped = (secret: string) => secret.replace(/(.{4})(?=.)/g, "$1 ");

type Step = "loading" | "setup" | "codes" | "verify" | "stopped";

export function MfaDialog({
  kind,
  onDone,
}: {
  kind: SecondFactor;
  /** True when the session now has a fresh code. */
  onDone: (ok: boolean) => void;
}) {
  const [step, setStep] = useState<Step>(kind === "enroll" ? "loading" : "verify");
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string }>();
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Recovery codes are shown once, so this step closes only through its button.
  const close = useCallback(() => {
    if (!busy && step !== "codes") onDone(false);
  }, [busy, step, onDone]);
  const dialogRef = useDialog(close);
  const codeField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === "setup" || step === "verify") codeField.current?.focus();
  }, [step]);

  // Asked for once: a second request could replace the secret on screen.
  const asked = useRef(false);
  useEffect(() => {
    if (kind !== "enroll" || asked.current) return;
    asked.current = true;
    accountApi.mfaSetup().then(
      (result) => {
        setSetup(result);
        setStep("setup");
      },
      (caught: unknown) => {
        if (caught instanceof AccountError && caught.code === "ALREADY_ENROLLED")
          return setStep("verify");
        setError(caught instanceof Error ? caught.message : "Setup could not start.");
        setStep("stopped");
      },
    );
  }, [kind]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      if (step === "setup") {
        setRecoveryCodes(await accountApi.mfaConfirm(code.trim()));
        setStep("codes");
      } else {
        await accountApi.mfaVerify(code.trim());
        onDone(true);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Operation failed.");
    }
    setCode("");
    setBusy(false);
  };

  const enrolling = step === "loading" || step === "setup" || step === "codes";

  return (
    <div className="dialog-backdrop fixed inset-0 z-30 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mfa-title"
        className="dialog-panel max-h-full w-full max-w-lg overflow-y-auto rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-5">
          <h2 id="mfa-title" className="text-xl font-semibold">
            {step === "codes"
              ? "Save your recovery codes"
              : enrolling
                ? "Set up an authenticator app"
                : "Enter your authenticator code"}
          </h2>
          {step !== "codes" && (
            <button
              type="button"
              aria-label="Cancel"
              className="icon-button"
              disabled={busy}
              onClick={close}
            >
              <X />
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
            {error}
          </p>
        )}
        {step === "loading" && <p className="muted-text mt-4 text-sm">Preparing setup…</p>}
        {step === "setup" && setup && (
          <>
            <p className="secondary-text mt-3 text-sm leading-6">
              Decisions, policy changes and account deletion need a code from an authenticator app.
              Scan the code with your app, or add the key below as a time-based (TOTP) account. Then
              enter the 6-digit code the app shows.
            </p>
            <QrCode text={setup.otpauthUrl} label="QR code for your authenticator app" />
            <CopyText label="Setup key" value={setup.secret} shown={grouped(setup.secret)} />
            <p className="mt-3 text-sm">
              <a className="underline" href={setup.otpauthUrl}>
                Open in an authenticator app on this device
              </a>
            </p>
          </>
        )}
        {step === "verify" && (
          <p className="secondary-text mt-3 text-sm leading-6">
            Enter the 6-digit code from your authenticator app. If you cannot use the app, enter one
            of your recovery codes.
          </p>
        )}
        {(step === "setup" || step === "verify") && (
          <form className="mt-4" onSubmit={(event) => void submit(event)}>
            <label className="dim-text block text-xs">
              Code
              <input
                ref={codeField}
                type="text"
                inputMode={step === "setup" ? "numeric" : "text"}
                autoComplete="one-time-code"
                spellCheck={false}
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
                className="forge-input mt-1 w-full rounded-lg p-2.5 font-mono text-sm"
              />
            </label>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <button type="button" className="quiet-button" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button type="submit" className="action-button" disabled={busy || !code.trim()}>
                {busy ? "Checking…" : "Confirm code"}
              </button>
            </div>
          </form>
        )}
        {step === "codes" && (
          <>
            <p className="secondary-text mt-3 text-sm leading-6">
              Each code works once, in place of the app. They are shown only now.
            </p>
            <CopyText label="Recovery codes" value={recoveryCodes.join("\n")} />
            <label className="secondary-text mt-4 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={saved}
                onChange={(event) => setSaved(event.target.checked)}
              />
              I saved these recovery codes.
            </label>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                className="action-button"
                disabled={!saved}
                onClick={() => onDone(true)}
              >
                Done
              </button>
            </div>
          </>
        )}
        {step === "stopped" && (
          <div className="mt-4 flex justify-end">
            <button type="button" className="quiet-button" onClick={close}>
              Close
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
