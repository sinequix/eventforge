import { useCallback, useState } from "react";
import App from "../App";
import { ApiContext } from "../api-context";
import { createHostedApi } from "../hosted-api";
import { getRequestToken, type Session } from "../SignInPage";
import { accountApi } from "./account-api";
import { AccountDialog } from "./AccountDialog";
import { useMfaGate } from "./use-mfa-gate";

export const SESSION_ENDED = "Your session ended. Sign in again.";

/** The console after a hosted sign-in, talking to `/api/v1` on this origin. */
export function HostedConsole({
  session,
  signedInByLink,
  onSessionChange,
  onSignedOut,
}: {
  session: Session;
  signedInByLink?: boolean;
  /** Something about the session changed, such as its authenticator. */
  onSessionChange: () => void;
  /** The reason, when the user did not ask to leave. */
  onSignedOut: (reason?: string) => void;
}) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string>();
  const [offerPassword, setOfferPassword] = useState(Boolean(signedInByLink));
  const { require: requireSecondFactor, dialog } = useMfaGate(onSessionChange);

  // One client for the life of this sign-in: the dashboard restarts if it changes.
  // `onSignedOut` is therefore taken from the first render, and must be stable.
  const [client] = useState(() =>
    createHostedApi({
      getToken: getRequestToken,
      onUnauthenticated: () => onSignedOut(SESSION_ENDED),
      requireSecondFactor,
    }),
  );

  const signOut = useCallback(async () => {
    setSigningOut(true);
    setError(undefined);
    try {
      await accountApi.signOut();
      onSignedOut();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-out failed.");
      setSigningOut(false);
    }
  }, [onSignedOut]);

  const headerActions = (
    <>
      <button
        type="button"
        className="quiet-button refresh-button"
        onClick={() => setAccountOpen(true)}
      >
        Account
      </button>
      <button
        type="button"
        className="quiet-button refresh-button"
        disabled={signingOut}
        onClick={() => void signOut()}
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
    </>
  );

  const banner = (
    <>
      {error && (
        <div role="alert" className="error-notice mb-5 rounded-lg px-4 py-3 text-sm">
          {error}
        </div>
      )}
      {offerPassword && (
        <div className="notice mb-5 flex flex-wrap items-center gap-3 rounded-lg px-4 py-3 text-sm">
          <p className="min-w-60 flex-1">
            You signed in with an email link. To sign in with a password next time, set one in the
            next 10 minutes.
          </p>
          <button
            type="button"
            className="quiet-button text-xs"
            onClick={() => setAccountOpen(true)}
          >
            Set a password
          </button>
          <button
            type="button"
            className="quiet-button text-xs"
            onClick={() => setOfferPassword(false)}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );

  return (
    <ApiContext.Provider value={client}>
      <App chrome={{ role: session.memberships?.[0]?.role, headerActions, banner }} />
      {accountOpen && (
        <AccountDialog
          session={session}
          requireSecondFactor={requireSecondFactor}
          onSessionChange={onSessionChange}
          onClose={() => setAccountOpen(false)}
          onSignedOut={() => onSignedOut()}
          onDeleted={() => onSignedOut("Your account was deleted.")}
        />
      )}
      {dialog}
    </ApiContext.Provider>
  );
}
