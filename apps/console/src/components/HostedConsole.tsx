import { useState } from "react";
import { Lock, Terminal } from "lucide-react";
import { accountApi } from "./account-api";
import { AccountDialog } from "./AccountDialog";
import { Brand } from "./Brand";
import { ThemeControl } from "./ThemeControl";
import { Panel } from "./ui";

const RUN_LOCALLY = `git clone https://github.com/sinequix/eventforge.git
cd eventforge
cp .env.example .env
pnpm install --frozen-lockfile
pnpm dev            # control plane, http://localhost:4310
pnpm dev:console    # second terminal, http://localhost:5173`;

/**
 * What a hosted sign-in sees. The hosted API serves no control-plane data to
 * this console, so nothing here requests or polls any.
 */
export function HostedConsole({ onSignedOut }: { onSignedOut: () => void }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string>();

  const signOut = async () => {
    setSigningOut(true);
    setError(undefined);
    try {
      await accountApi.signOut();
      onSignedOut();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-out failed.");
      setSigningOut(false);
    }
  };

  return (
    <main className="console-shell min-h-screen">
      <div className="console-ambient fixed inset-0 -z-10" />
      <header className="mx-auto flex max-w-[1540px] flex-wrap items-center justify-between gap-3 px-6 py-5 lg:px-10">
        <Brand />
        <div className="flex shrink-0 items-center gap-2 text-sm sm:gap-3">
          <ThemeControl />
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
        </div>
      </header>
      <section className="mx-auto max-w-3xl space-y-5 px-6 pb-10">
        {error && (
          <div role="alert" className="error-notice rounded-lg px-4 py-3 text-sm">
            {error}
          </div>
        )}
        <Panel title="Hosted data is not available yet" icon={<Lock size={17} />}>
          <p className="secondary-text text-sm leading-6">
            You are signed in, but the hosted service does not serve events, runs, approvals or
            memory to this console yet. Your account settings work here.
          </p>
        </Panel>
        <Panel title="Run the console locally" icon={<Terminal size={17} />}>
          <p className="secondary-text mb-3 text-sm leading-6">
            The full console runs against a control plane on your own machine. It needs Node.js
            22.17 or newer and pnpm.
          </p>
          <pre className="soft-card overflow-x-auto rounded-lg p-3.5 font-mono text-xs leading-6">
            {RUN_LOCALLY}
          </pre>
        </Panel>
      </section>
      {accountOpen && (
        <AccountDialog onClose={() => setAccountOpen(false)} onSignedOut={onSignedOut} />
      )}
    </main>
  );
}
