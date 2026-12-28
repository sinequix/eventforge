import { useCallback, useState } from "react";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { HostedConsole } from "./components/HostedConsole";
import SignInPage, { fetchSession, type Session } from "./SignInPage";

/**
 * True when the console is served from a developer machine rather than a hosted
 * origin.
 *
 * Hosted sign-in is a hosted concern: `/api/auth/*` is served by the deployed
 * Worker, and the Vite dev server has no such route. Gating localhost would ask
 * for a session that cannot be obtained, which broke `pnpm dev` for the console.
 *
 * Skipping the gate here does not widen access. The local control plane binds to
 * loopback only and is unauthenticated by design (see resolveRuntimeConfig:
 * `local` mode refuses any non-loopback host), so there is no credential for this
 * page to withhold. Remote mode is what requires an authenticated request
 * provider, and that path is unaffected.
 */
export function isLocalDevOrigin(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export default function ConsoleGate() {
  return (
    <ErrorBoundary>
      <GatedConsole />
    </ErrorBoundary>
  );
}

function GatedConsole() {
  const [signedIn, setSignedIn] = useState<{ session: Session; byLink: boolean }>();
  const [notice, setNotice] = useState<string>();
  const onSignedIn = useCallback((session: Session, byLink = false) => {
    setNotice(undefined);
    setSignedIn({ session, byLink });
  }, []);
  const onSignedOut = useCallback((reason?: string) => {
    setNotice(reason);
    setSignedIn(undefined);
  }, []);
  const onSessionChange = useCallback(() => {
    void fetchSession().then(
      (session) => {
        if (session) setSignedIn((current) => current && { ...current, session });
      },
      // The next data request reports a lost session.
      () => undefined,
    );
  }, []);

  // The desktop shell supplies its own control-plane URL and never has a hosted
  // session either.
  if (isLocalDevOrigin(window.location.hostname) || window.eventforgeDesktop) return <App />;

  // Hosted mode is decided here and nowhere else. This is presentation only: the
  // API re-authenticates every request and resolves the role from
  // workspace_memberships, so hiding the UI is not the boundary.
  return signedIn ? (
    <HostedConsole
      session={signedIn.session}
      signedInByLink={signedIn.byLink}
      onSessionChange={onSessionChange}
      onSignedOut={onSignedOut}
    />
  ) : (
    <SignInPage onSignedIn={onSignedIn} notice={notice} />
  );
}
