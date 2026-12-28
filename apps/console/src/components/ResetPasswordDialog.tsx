import { type FormEvent, useCallback, useState } from "react";
import type { SecondFactor } from "../hosted-api";
import { useDialog } from "../use-dialog";
import { accountApi } from "./account-api";

/** Asks for a new password, and no current one, right after an emailed link was followed. */
export function ResetPasswordDialog({
  email,
  requireSecondFactor,
  onSaved,
  onClose,
}: {
  email: string;
  requireSecondFactor: (kind: SecondFactor) => Promise<boolean>;
  onSaved: (otherSessionsClosed: boolean) => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const dialogRef = useDialog(close);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await accountApi.setPassword(password, "", requireSecondFactor));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The password could not be saved.");
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop fixed inset-0 z-20 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-password-title"
        className="dialog-panel max-h-full w-full max-w-md overflow-y-auto rounded-2xl p-6 shadow-2xl"
      >
        <h2 id="reset-password-title" className="text-xl font-semibold">
          Choose a new password
        </h2>
        <p className="secondary-text mt-2 text-sm leading-6">
          For {email}. Save it within 10 minutes of following the link. Your other sessions will be
          signed out.
        </p>
        {error && (
          <p role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
            {error}
          </p>
        )}
        <form className="mt-4" onSubmit={(event) => void save(event)}>
          {/* Tells a password manager which account the password belongs to. The negative
              tabIndex keeps the dialog from trying to focus it first. */}
          <input type="email" autoComplete="username" value={email} readOnly hidden tabIndex={-1} />
          <label className="dim-text block text-xs">
            New password (12 to 256 characters)
            {/* No maxLength: it would silently shorten a pasted password. */}
            <input
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="forge-input mt-1 w-full rounded-lg p-2.5 text-sm"
            />
          </label>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="submit" className="action-button" disabled={busy}>
              {busy ? "Working…" : "Save password"}
            </button>
            <button type="button" className="quiet-button" disabled={busy} onClick={close}>
              Not now
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
