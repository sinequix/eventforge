import { X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { SecondFactor } from "../hosted-api";
import type { Session } from "../SignInPage";
import { useDialog } from "../use-dialog";
import { accountApi, type AccountSession } from "./account-api";
import { AccountSecurity } from "./AccountSecurity";
import { formatDate } from "./format";

const DEVICES: Record<string, string> = { desktop: "Desktop", mobile: "Mobile" };

export function AccountDialog({
  onClose,
  onSignedOut,
  session,
  requireSecondFactor,
  onSessionChange,
  onDeleted = onSignedOut,
}: {
  onClose: () => void;
  /** The user closed the session in use. */
  onSignedOut: () => void;
  /** With these, the dialog also manages the authenticator app and deletion. */
  session?: Session;
  requireSecondFactor?: (kind: SecondFactor) => Promise<boolean>;
  onSessionChange?: () => void;
  onDeleted?: () => void;
}) {
  const [sessions, setSessions] = useState<AccountSession[]>();
  const [closing, setClosing] = useState<string>();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [forgot, setForgot] = useState(false);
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

  /** An operation that returns no notice has ended this session, so nothing is reloaded. */
  const perform = async (operation: () => Promise<string | undefined>) => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const message = await operation();
      if (message === undefined) return;
      setNotice(message);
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

  const signOutSession = (handle: string) => {
    setClosing(undefined);
    void perform(async () => {
      const { revoked, current } = await accountApi.revokeSession(handle);
      if (current) {
        onSignedOut();
        return undefined;
      }
      return revoked ? "Signed out that session." : "That session had already ended.";
    });
  };

  const savePassword = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      const closed = await accountApi.setPassword(
        newPassword,
        forgot ? "" : currentPassword,
        requireSecondFactor,
      );
      setForgot(false);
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
          {sessions?.map((session) => (
            <li key={session.handle} className="dialog-detail rounded-lg p-3 text-sm">
              <p>
                {DEVICES[session.device] ?? "Unknown device"}
                {session.current && <span className="warning-label ml-2">This session</span>}
              </p>
              <p className="muted-text mt-1 text-xs">
                Signed in {formatDate(session.createdAt)} · Last used{" "}
                {formatDate(session.lastUsedAt)}
              </p>
              {closing === session.handle ? (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <p className="secondary-text">
                    {session.current
                      ? "Sign out here? You will need to sign in again."
                      : "Sign out that session?"}
                  </p>
                  <button
                    type="button"
                    className="action-button"
                    disabled={busy}
                    onClick={() => signOutSession(session.handle)}
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() => setClosing(undefined)}
                  >
                    Keep it
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="quiet-button mt-2 text-xs"
                  disabled={busy}
                  onClick={() => setClosing(session.handle)}
                >
                  {session.current ? "Sign out this session" : "Sign out"}
                </button>
              )}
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
          {forgot ? (
            <div className="notice mt-3 rounded-lg px-4 py-3 text-sm leading-6">
              <p>
                Ask for a reset link and follow it to choose a new password. If you followed an
                emailed link in the last 10 minutes, save the new password here instead.
              </p>
              {session && (
                <button
                  type="button"
                  className="action-button mt-2"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await accountApi.requestReset(session.identity.email);
                      return `A reset link is on its way to ${session.identity.email}. It expires in 15 minutes and works once.`;
                    })
                  }
                >
                  Email me a reset link
                </button>
              )}
            </div>
          ) : (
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
          )}
          <button
            type="button"
            className="quiet-button mt-2 text-xs"
            disabled={busy}
            onClick={() => {
              setForgot(!forgot);
              setCurrentPassword("");
              setError(undefined);
            }}
          >
            {forgot ? "I remember my current password" : "I forgot my current password"}
          </button>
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
        {session && requireSecondFactor && onSessionChange && (
          <AccountSecurity
            session={session}
            requireSecondFactor={requireSecondFactor}
            onSessionChange={onSessionChange}
            onDeleted={onDeleted}
          />
        )}
      </section>
    </div>
  );
}
