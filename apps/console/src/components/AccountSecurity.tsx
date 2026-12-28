import { type FormEvent, useState } from "react";
import type { SecondFactor } from "../hosted-api";
import type { Session } from "../SignInPage";
import { AccountError, accountApi } from "./account-api";

type Props = {
  session: Session;
  requireSecondFactor: (kind: SecondFactor) => Promise<boolean>;
  onSessionChange: () => void;
  /** The account is gone, and this session with it. */
  onDeleted: () => void;
};

const message = (caught: unknown) =>
  caught instanceof Error ? caught.message : "Operation failed.";

/** The authenticator app and account deletion, inside the account dialog. */
export function AccountSecurity({
  session,
  requireSecondFactor,
  onSessionChange,
  onDeleted,
}: Props) {
  const mfa = session.mfa;
  const [disabling, setDisabling] = useState(false);
  const [code, setCode] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const address = session.identity.email;
  const matches = email.trim().toLowerCase() === address.toLowerCase();

  const perform = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await operation();
    } catch (caught) {
      setError(message(caught));
    }
    setBusy(false);
  };

  const disable = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      await accountApi.mfaDisable(code.trim());
      setDisabling(false);
      setCode("");
      setNotice("The authenticator app is turned off.");
      onSessionChange();
    });
  };

  const remove = (event: FormEvent) => {
    event.preventDefault();
    if (!matches) return;
    void perform(async () => {
      try {
        await accountApi.deleteAccount(email.trim());
      } catch (caught) {
        if (!(caught instanceof AccountError) || caught.code !== "MFA_REQUIRED") throw caught;
        if (!(await requireSecondFactor("verify")))
          throw new Error("The account was not deleted: a code is needed.");
        await accountApi.deleteAccount(email.trim());
      }
      onDeleted();
    });
  };

  return (
    <>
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
      {mfa && (
        <div className="mt-6">
          <h3 className="text-sm font-medium">Authenticator app</h3>
          {mfa.enrolled ? (
            <>
              <p className="secondary-text mt-1 text-sm">
                On. {mfa.recoveryCodesLeft} recovery{" "}
                {mfa.recoveryCodesLeft === 1 ? "code" : "codes"} left.
              </p>
              {disabling ? (
                <form className="mt-2" onSubmit={disable}>
                  <label className="dim-text block text-xs">
                    Code from the app, or a recovery code
                    <input
                      type="text"
                      autoComplete="one-time-code"
                      spellCheck={false}
                      required
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      className="forge-input mt-1 w-full rounded-lg p-2.5 font-mono text-sm"
                    />
                  </label>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <button type="submit" className="action-button" disabled={busy || !code.trim()}>
                      Turn it off
                    </button>
                    <button
                      type="button"
                      className="quiet-button"
                      onClick={() => setDisabling(false)}
                    >
                      Keep it on
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="quiet-button mt-2 text-xs"
                  onClick={() => setDisabling(true)}
                >
                  Turn off authenticator app
                </button>
              )}
            </>
          ) : (
            <>
              <p className="secondary-text mt-1 text-sm">
                Not set up. Decisions and policy changes need it.
              </p>
              <button
                type="button"
                className="quiet-button mt-2 text-xs"
                disabled={busy}
                onClick={() => void requireSecondFactor("enroll")}
              >
                Set up authenticator app
              </button>
            </>
          )}
        </div>
      )}

      <div className="mt-6">
        <h3 className="text-sm font-medium">Delete account</h3>
        {deleting ? (
          <form className="mt-2" onSubmit={remove}>
            <p className="secondary-text text-sm leading-6">
              This deletes your account, its sessions, and every workspace that only you belong to,
              with that workspace’s connections, events, runs and records. It cannot be undone.
              Workspaces shared with other people stay.
            </p>
            <label className="dim-text mt-3 block break-all text-xs">
              Type {address} to confirm
              <input
                type="email"
                autoComplete="off"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="forge-input mt-1 w-full rounded-lg p-2.5 text-sm"
              />
            </label>
            <div className="mt-3 flex flex-wrap gap-3">
              <button type="submit" className="action-button" disabled={busy || !matches}>
                {busy ? "Deleting…" : "Delete my account"}
              </button>
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => setDeleting(false)}
              >
                Keep my account
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="quiet-button mt-2 text-xs"
            onClick={() => setDeleting(true)}
          >
            Delete account
          </button>
        )}
      </div>
    </>
  );
}
