import { X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useDialog } from "../use-dialog";
import { accountApi, type AccountSession } from "./account-api";

const DEVICES: Record<string, string> = { desktop: "Desktop", mobile: "Mobile" };

function when(value: string): string {
  return new Date(value).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
}

export function AccountDialog({ onClose }: { onClose: () => void }) {
  const [sessions, setSessions] = useState<AccountSession[]>();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const dialogRef = useDialog(close);

  const load = useCallback(
    () =>
      accountApi.sessions().then(setSessions, (caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Sessions could not be loaded.");
      }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const perform = async (operation: () => Promise<string>) => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      setNotice(await operation());
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  };

  const signOutOthers = () => {
    setConfirming(false);
    void perform(async () => {
      const count = await accountApi.signOutOthers();
      return `Signed out ${count} other session${count === 1 ? "" : "s"}.`;
    });
  };

  const savePassword = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      const closed = await accountApi.setPassword(newPassword, currentPassword);
      setCurrentPassword("");
      setNewPassword("");
      return closed
        ? "Password saved. Other sessions were signed out."
        : "Password saved, but other sessions could not be signed out. Use “Sign out other sessions”.";
    });
  };

  return (
    <div className="dialog-backdrop fixed inset-0 z-20 grid place-items-center p-5">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-title"
        className="dialog-panel max-h-full w-full max-w-lg overflow-y-auto rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-5">
          <h2 id="account-title" className="text-xl font-semibold">
            Account security
          </h2>
          <button
            type="button"
            aria-label="Close account security"
            className="icon-button"
            disabled={busy}
            onClick={close}
          >
            <X />
          </button>
        </div>
        {notice && (
          <p role="status" className="notice mt-4 rounded-lg px-4 py-3 text-sm">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
            {error}
          </p>
        )}

        <h3 className="mt-5 text-sm font-medium">Sessions</h3>
        {!sessions && !error && <p className="muted-text mt-2 text-sm">Loading sessions…</p>}
        <ul className="mt-2 space-y-2">
          {sessions?.map((session, index) => (
            <li key={index} className="dialog-detail rounded-lg p-3 text-sm">
              <p>
                {DEVICES[session.device] ?? "Unknown device"}
                {session.current && <span className="warning-label ml-2">This session</span>}
              </p>
              <p className="muted-text mt-1 text-xs">
                Signed in {when(session.createdAt)} · Last used {when(session.lastUsedAt)}
              </p>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {confirming ? (
            <>
              <p className="secondary-text text-sm">
                Sign out every other session? This one stays signed in.
              </p>
              <button
                type="button"
                className="action-button"
                disabled={busy}
                onClick={signOutOthers}
              >
                Confirm sign out
              </button>
              <button type="button" className="quiet-button" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className="quiet-button"
              disabled={busy || !sessions}
              onClick={() => setConfirming(true)}
            >
              Sign out other sessions
            </button>
          )}
        </div>

        <form className="mt-6" onSubmit={savePassword}>
          <h3 className="text-sm font-medium">Password</h3>
          <p className="muted-text mt-1 text-xs leading-5">
            If you have a password, enter it to replace it. If you have never set one, leave the
            current password empty; this works for 10 minutes after signing in by email.
          </p>
          <label className="dim-text mt-3 block text-xs">
            Current password
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              className="forge-input mt-1 w-full rounded-lg p-2.5 text-sm"
            />
          </label>
          <label className="dim-text mt-3 block text-xs">
            New password (12 to 256 characters)
            {/* No maxLength: it would silently shorten a pasted password. */}
            <input
              type="password"
              autoComplete="new-password"
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              className="forge-input mt-1 w-full rounded-lg p-2.5 text-sm"
            />
          </label>
          <button type="submit" className="action-button mt-3" disabled={busy}>
            {busy ? "Working…" : "Save password"}
          </button>
        </form>
      </section>
    </div>
  );
}
