import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Mark } from "./Mark";

// Console sign-in.
//
// Primary path is email + password, gated by a Cloudflare Turnstile challenge that
// the server verifies against siteverify before doing any credential work.
//
// The one-time email link is kept as the recovery path: a password you cannot
// remember has to be reset through something, and email possession is that
// something.
//
// The request token returned on success is held in memory only. localStorage
// would expose it to any XSS, and it is the second factor that stops a stolen
// cookie from acting alone.

const REQUEST_TOKEN_HEADER = "x-eventforge-request-token";
const TURNSTILE_SITE_KEY = "0x4AAAAAAD9xmwCBw00F8QF2";
const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js";

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export type Session = {
  identity: { id: string; email: string };
  memberships: Array<{ workspaceId: string; role: string; version: number }>;
  capabilities: Record<string, boolean>;
};

let requestToken: string | undefined;
let signInToken: string | undefined;

// Called by main.tsx before anything else runs: moves a one-time link token from
// the address bar into memory, so no script, referrer or history entry sees it.
export function captureSignInToken(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("token")) return;
  signInToken = url.searchParams.get("token") || undefined;
  url.searchParams.delete("token");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

// Hands the token out once, so StrictMode's repeated effect cannot submit it twice.
function takeSignInToken(): string | undefined {
  const token = signInToken;
  signInToken = undefined;
  return token;
}

export function getRequestToken(): string | undefined {
  return requestToken;
}

export async function fetchSession(): Promise<Session | undefined> {
  if (!requestToken) return undefined;
  const response = await fetch("/api/auth/session", {
    headers: { [REQUEST_TOKEN_HEADER]: requestToken },
  });
  return response.ok ? ((await response.json()) as Session) : undefined;
}

function useTurnstile(onToken: (token: string) => void, enabled: boolean) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<string | undefined>(undefined);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    if (!enabled) return;

    function render() {
      if (cancelled || !containerRef.current || !window.turnstile || widgetRef.current) return;
      widgetRef.current = window.turnstile.render(containerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: "dark",
        callback: onToken,
        // An expired or errored challenge clears the token so the form cannot be
        // submitted with a stale one.
        "expired-callback": () => onToken(""),
        "error-callback": () => onToken(""),
      });
      setReady(true);
    }

    if (window.turnstile) {
      render();
      return () => {
        cancelled = true;
      };
    }
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="${TURNSTILE_SRC}"]`);
    const script = existing ?? document.createElement("script");
    if (!existing) {
      script.src = `${TURNSTILE_SRC}?render=explicit`;
      script.async = true;
      document.head.append(script);
    }
    script.addEventListener("load", render);
    return () => {
      cancelled = true;
      script.removeEventListener("load", render);
    };
  }, [onToken, enabled]);

  const reset = useCallback(() => {
    window.turnstile?.reset(widgetRef.current);
    onToken("");
  }, [onToken]);

  return { containerRef, ready, reset };
}

type Mode = "password" | "link";

export default function SignInPage({ onSignedIn }: { onSignedIn: (session: Session) => void }) {
  const [mode, setMode] = useState<Mode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [linkSent, setLinkSent] = useState(false);
  const [verifying, setVerifying] = useState(false);
  // A link token whose verification never reached the server, held in memory.
  const [retryToken, setRetryToken] = useState<string | undefined>();

  // undefined until the server answers, so the form never guesses.
  const [captchaNeeded, setCaptchaNeeded] = useState<boolean | undefined>();
  const onToken = useCallback((token: string) => setCaptchaToken(token), []);
  const { containerRef, ready, reset } = useTurnstile(onToken, captchaNeeded === true);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/auth/config");
        const body = (await response.json()) as { captchaRequired?: boolean };
        // Default to requiring it if the answer is unusable — the safe direction.
        setCaptchaNeeded(body.captchaRequired !== false);
      } catch {
        setCaptchaNeeded(true);
      }
    })();
  }, []);

  const verifyLink = useCallback(
    async (token: string) => {
      setRetryToken(undefined);
      setError(undefined);
      setVerifying(true);
      let response: Response;
      try {
        response = await fetch("/api/auth/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
      } catch {
        // The address no longer holds the token, so keep it for a retry.
        setRetryToken(token);
        setVerifying(false);
        setError("The sign-in service could not be reached. Check your connection and try again.");
        return;
      }
      if (!response.ok) {
        const problem = (await response.json().catch(() => ({}))) as { detail?: string };
        setVerifying(false);
        setError(problem.detail ?? "The sign-in link could not be verified.");
        return;
      }
      const body = (await response.json()) as { requestToken: string };
      requestToken = body.requestToken;
      const session = await fetchSession();
      setVerifying(false);
      if (session) onSignedIn(session);
      else setError("Signed in, but the session could not be read.");
    },
    [onSignedIn],
  );

  // A captured token means the operator followed a one-time link.
  useEffect(() => {
    const token = takeSignInToken();
    if (token) void Promise.resolve(token).then(verifyLink);
  }, [verifyLink]);

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, turnstileToken: captchaToken }),
      });
      if (!response.ok) {
        const problem = (await response.json().catch(() => ({}))) as { detail?: string };
        setError(problem.detail ?? "Sign-in failed.");
        // A consumed challenge cannot be replayed, so always issue a fresh one.
        reset();
        return;
      }
      const body = (await response.json()) as { requestToken: string };
      requestToken = body.requestToken;
      const session = await fetchSession();
      if (session) onSignedIn(session);
      else setError("Signed in, but the session could not be read.");
    } finally {
      setBusy(false);
    }
  }

  async function submitLink(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const response = await fetch("/api/auth/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      // 202 regardless of whether the address exists — no account enumeration.
      if (response.ok) setLinkSent(true);
      else setError("Sign-in is unavailable right now.");
    } finally {
      setBusy(false);
    }
  }

  if (verifying)
    return (
      <main className="ef-signin">
        <div className="ef-signin-card">
          <a className="ef-brand" href="/">
            <Mark />
            <span>EventForge</span>
          </a>
          <p className="ef-signin-status">Verifying your sign-in link…</p>
        </div>
      </main>
    );

  return (
    <main className="ef-signin">
      <div className="ef-signin-card">
        <a className="ef-brand" href="/">
          <Mark />
          <span>EventForge</span>
        </a>

        {linkSent ? (
          <>
            <h1>Check your email</h1>
            <p className="ef-signin-copy">
              If <strong>{email}</strong> has access, a one-time sign-in link is on its way. It
              expires in 15 minutes and works once.
            </p>
            <button
              className="ef-signin-secondary"
              onClick={() => {
                setLinkSent(false);
                setMode("password");
              }}
              type="button"
            >
              Back to sign in
            </button>
          </>
        ) : (
          <>
            <h1>Sign in</h1>
            <p className="ef-signin-copy">
              {mode === "password"
                ? "Use your email and password."
                : "We will email you a one-time sign-in link."}
            </p>

            {captchaNeeded === false && (
              <p className="ef-signin-notice">
                Bot protection is off on this environment. Never enable that in production.
              </p>
            )}

            {error && (
              <p className="ef-signin-error" role="alert">
                {error}
              </p>
            )}

            {retryToken && (
              <button
                className="ef-signin-secondary"
                onClick={() => void verifyLink(retryToken)}
                type="button"
              >
                Try the sign-in link again
              </button>
            )}

            <form onSubmit={mode === "password" ? submitPassword : submitLink}>
              <label htmlFor="ef-signin-email">Email</label>
              <input
                autoComplete="username"
                id="ef-signin-email"
                name="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@company.com"
                required
                type="email"
                value={email}
              />

              {mode === "password" && (
                <>
                  <label htmlFor="ef-signin-password">Password</label>
                  <input
                    autoComplete="current-password"
                    id="ef-signin-password"
                    minLength={12}
                    name="password"
                    onChange={(event) => setPassword(event.target.value)}
                    required
                    type="password"
                    value={password}
                  />
                  {captchaNeeded && <div className="ef-signin-captcha" ref={containerRef} />}
                </>
              )}

              <button
                className="ef-signin-primary"
                disabled={
                  busy ||
                  captchaNeeded === undefined ||
                  (mode === "password" && captchaNeeded && (!captchaToken || !ready))
                }
                type="submit"
              >
                {busy
                  ? "Working…"
                  : mode === "password"
                    ? !captchaNeeded || captchaToken
                      ? "Sign in"
                      : "Complete the challenge"
                    : "Email me a link"}
              </button>
            </form>

            <button
              className="ef-signin-link"
              onClick={() => {
                setMode(mode === "password" ? "link" : "password");
                setError(undefined);
              }}
              type="button"
            >
              {mode === "password" ? "Forgot your password? Sign in by email" : "Use a password"}
            </button>
          </>
        )}

        <p className="ef-signin-foot">
          Need access? <a href="/waitlist">Join the waitlist</a>
          {" · "}
          <a href="/">Return home</a>
        </p>
      </div>
    </main>
  );
}
