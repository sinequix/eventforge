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
const REQUEST_TIMEOUT_MS = 20_000;
const UNREACHABLE =
  "The sign-in service could not be reached. Check your connection and try again.";
const NO_SESSION = "Signed in, but the session could not be read.";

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
  remove: (widgetId: string) => void;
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

// A request that hangs would leave the form stuck, so every one is given up on.
// Longer than the proxy's own limit, so its answer normally arrives first.
function send(url: string, init?: RequestInit): Promise<Response> {
  const abort = new AbortController();
  setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  return fetch(url, { ...init, signal: abort.signal });
}

async function problemDetail(response: Response): Promise<string | undefined> {
  const problem = (await response.json().catch(() => ({}))) as { detail?: string };
  return problem.detail;
}

export async function fetchSession(): Promise<Session | undefined> {
  if (!requestToken) return undefined;
  const response = await send("/api/auth/session", {
    headers: { [REQUEST_TOKEN_HEADER]: requestToken },
  });
  return response.ok ? ((await response.json()) as Session) : undefined;
}

// Reads the session that follows an accepted sign-in; undefined if that fails.
async function openSession(accepted: Response): Promise<Session | undefined> {
  try {
    requestToken = ((await accepted.json()) as { requestToken: string }).requestToken;
    return await fetchSession();
  } catch {
    return undefined;
  }
}

function useTurnstile(onToken: (token: string) => void, enabled: boolean) {
  // State rather than a ref: the form unmounts while a link is verified or the
  // email mode is open, and each new container needs its own widget.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const widgetRef = useRef<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !container) return;
    let script: HTMLScriptElement | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function fail() {
      clearTimeout(timer);
      // A failed script element never fires again, so a retry needs a new one.
      script?.remove();
      setFailed(true);
    }

    function render() {
      clearTimeout(timer);
      if (!window.turnstile || !container) return fail();
      setFailed(false);
      widgetRef.current = window.turnstile.render(container, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: "dark",
        callback: onToken,
        // An expired or errored challenge clears the token so the form cannot be
        // submitted with a stale one.
        "expired-callback": () => onToken(""),
        "error-callback": () => onToken(""),
      });
    }

    if (window.turnstile) render();
    else {
      const existing = document.querySelector<HTMLScriptElement>(`script[src^="${TURNSTILE_SRC}"]`);
      script = existing ?? document.createElement("script");
      script.addEventListener("load", render);
      script.addEventListener("error", fail);
      timer = setTimeout(fail, REQUEST_TIMEOUT_MS);
      if (!existing) {
        script.src = `${TURNSTILE_SRC}?render=explicit`;
        script.async = true;
        document.head.append(script);
      }
    }

    return () => {
      clearTimeout(timer);
      script?.removeEventListener("load", render);
      script?.removeEventListener("error", fail);
      if (widgetRef.current) window.turnstile?.remove(widgetRef.current);
      widgetRef.current = undefined;
      onToken("");
    };
  }, [container, enabled, attempt, onToken]);

  const reset = useCallback(() => {
    if (widgetRef.current) window.turnstile?.reset(widgetRef.current);
    onToken("");
  }, [onToken]);

  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((count) => count + 1);
  }, []);

  return { setContainer, failed, reset, retry };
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
  const {
    setContainer,
    failed: captchaFailed,
    reset,
    retry: retryCaptcha,
  } = useTurnstile(onToken, captchaNeeded === true);
  // Set by any refused password, whatever the account's state.
  const [passwordRefused, setPasswordRefused] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const response = await send("/api/auth/config");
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
        response = await send("/api/auth/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
      } catch {
        // The address no longer holds the token, so keep it for a retry.
        setRetryToken(token);
        setVerifying(false);
        setError(UNREACHABLE);
        return;
      }
      if (!response.ok) {
        const detail = await problemDetail(response);
        // After a server error the link may still be unused.
        if (response.status >= 500) setRetryToken(token);
        setVerifying(false);
        setError(detail ?? "The sign-in link could not be verified.");
        return;
      }
      const session = await openSession(response);
      setVerifying(false);
      if (session) onSignedIn(session);
      else setError(NO_SESSION);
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
    setPasswordRefused(false);
    setBusy(true);
    try {
      const response = await send("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, turnstileToken: captchaToken }),
      });
      if (!response.ok) {
        setError((await problemDetail(response)) ?? "Sign-in failed.");
        setPasswordRefused(response.status === 401);
        // A consumed challenge cannot be replayed, so always issue a fresh one.
        reset();
        return;
      }
      const session = await openSession(response);
      if (session) return onSignedIn(session);
      setError(NO_SESSION);
      reset();
    } catch {
      setError(UNREACHABLE);
      reset();
    } finally {
      setBusy(false);
    }
  }

  async function submitLink(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const response = await send("/api/auth/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      // 202 regardless of whether the address exists — no account enumeration.
      if (response.ok) setLinkSent(true);
      else setError((await problemDetail(response)) ?? "Sign-in is unavailable right now.");
    } catch {
      setError(UNREACHABLE);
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

            {passwordRefused && mode === "password" && (
              <p className="ef-signin-copy">
                Repeated failed attempts pause password sign-in for a while. Signing in by email
                still works.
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
                  {captchaNeeded && <div className="ef-signin-captcha" ref={setContainer} />}
                  {captchaNeeded && captchaFailed && (
                    <>
                      <p className="ef-signin-error" role="alert">
                        The bot check could not load. A content blocker or network filter may be
                        blocking challenges.cloudflare.com.
                      </p>
                      <button className="ef-signin-secondary" onClick={retryCaptcha} type="button">
                        Retry the bot check
                      </button>
                    </>
                  )}
                </>
              )}

              <button
                className="ef-signin-primary"
                disabled={
                  busy ||
                  captchaNeeded === undefined ||
                  (mode === "password" && captchaNeeded && !captchaToken)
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
                setPasswordRefused(false);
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
