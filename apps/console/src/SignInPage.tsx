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
// The request token returned on success stops a stolen cookie from acting alone.
// It is kept in this tab's session storage so that a reload does not sign the
// user out; the server still needs both. The console runs no third-party scripts
// but the bot check, and public pages drop the token before their analytics load
// (public/forget-sign-in.js).

const REQUEST_TOKEN_HEADER = "x-eventforge-request-token";
// Also in public/forget-sign-in.js.
export const REQUEST_TOKEN_KEY = "eventforge.request-token";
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
  mfa?: { enrolled: boolean; verifiedAt?: string; recoveryCodesLeft: number };
};

let requestToken = storedRequestToken();

// Storage can be blocked. The token then lasts until the page is reloaded.
function storedRequestToken(): string | undefined {
  try {
    return window.sessionStorage.getItem(REQUEST_TOKEN_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function keepRequestToken(token: string): void {
  requestToken = token;
  try {
    window.sessionStorage.setItem(REQUEST_TOKEN_KEY, token);
  } catch {
    // Held in memory only.
  }
}

export function forgetRequestToken(): void {
  requestToken = undefined;
  try {
    window.sessionStorage.removeItem(REQUEST_TOKEN_KEY);
  } catch {
    // Nothing was stored.
  }
}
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

/** True when this tab has a sign-in to resume and no newer link to follow. */
export function canResumeSession(): boolean {
  return Boolean(requestToken) && !signInToken;
}

/**
 * Reads the session this tab had before a reload; undefined if it has ended.
 * Throws when the service cannot tell, and then the token is kept for a retry.
 */
export async function resumeSession(): Promise<Session | undefined> {
  const response = await send("/api/auth/session", {
    headers: { [REQUEST_TOKEN_HEADER]: requestToken ?? "" },
  });
  if (response.ok) return (await response.json()) as Session;
  if (response.status !== 401) throw new Error(`Session check failed: ${response.status}`);
  forgetRequestToken();
  return undefined;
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
    keepRequestToken(((await accepted.json()) as { requestToken: string }).requestToken);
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

type Mode = "password" | "link" | "signup";

export default function SignInPage({
  onSignedIn,
  notice,
}: {
  onSignedIn: (session: Session, byLink?: boolean) => void;
  /** Why the user is back here. */
  notice?: string;
}) {
  const [mode, setMode] = useState<Mode>("password");
  const [signupEnabled, setSignupEnabled] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);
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
        const body = (await response.json()) as {
          captchaRequired?: boolean;
          signupEnabled?: boolean;
        };
        // Default to requiring it if the answer is unusable — the safe direction.
        setCaptchaNeeded(body.captchaRequired !== false);
        setSignupEnabled(body.signupEnabled === true);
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
      if (session) onSignedIn(session, true);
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

  async function submitSignup(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    if (!acceptTerms) return setError("Accept the terms and the privacy notice to continue.");
    setBusy(true);
    try {
      const response = await send("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, turnstileToken: captchaToken, acceptTerms: true }),
      });
      // The same 202 whether or not the address is known.
      if (response.ok) setLinkSent(true);
      else {
        setError((await problemDetail(response)) ?? "An account cannot be created right now.");
        reset();
      }
    } catch {
      setError(UNREACHABLE);
      reset();
    } finally {
      setBusy(false);
    }
  }

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(undefined);
    setPasswordRefused(false);
    setLinkSent(false);
  };
  // Sign-up is bot-checked like a password.
  const challenged = mode !== "link" && captchaNeeded === true;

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
              {mode === "signup" ? (
                <>
                  We sent a link to <strong>{email}</strong> if it can be used. Follow it to confirm
                  the address and sign in. It expires in 15 minutes and works once.
                </>
              ) : (
                <>
                  If <strong>{email}</strong> has access, a one-time sign-in link is on its way. It
                  expires in 15 minutes and works once.
                </>
              )}
            </p>
            <button
              className="ef-signin-secondary"
              onClick={() => switchMode("password")}
              type="button"
            >
              Back to sign in
            </button>
          </>
        ) : (
          <>
            <h1>{mode === "signup" ? "Create an account" : "Sign in"}</h1>
            <p className="ef-signin-copy">
              {mode === "password"
                ? "Use your email and password."
                : mode === "signup"
                  ? "We will email you a link that confirms your address. You can set a password afterwards."
                  : "We will email you a one-time sign-in link."}
            </p>

            {notice && (
              <p className="ef-signin-notice" role="status">
                {notice}
              </p>
            )}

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

            <form
              onSubmit={
                mode === "password" ? submitPassword : mode === "signup" ? submitSignup : submitLink
              }
            >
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
                </>
              )}

              {mode === "signup" && (
                <label className="ef-waitlist-consent">
                  <input
                    checked={acceptTerms}
                    name="acceptTerms"
                    onChange={(event) => setAcceptTerms(event.target.checked)}
                    required
                    type="checkbox"
                  />
                  <span>
                    I accept the{" "}
                    <a href="/terms" rel="noreferrer" target="_blank">
                      terms
                    </a>{" "}
                    and have read the{" "}
                    <a href="/privacy" rel="noreferrer" target="_blank">
                      privacy notice
                    </a>
                    .
                  </span>
                </label>
              )}

              {challenged && <div className="ef-signin-captcha" key={mode} ref={setContainer} />}
              {challenged && captchaFailed && (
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

              <button
                className="ef-signin-primary"
                disabled={busy || captchaNeeded === undefined || (challenged && !captchaToken)}
                type="submit"
              >
                {busy
                  ? "Working…"
                  : challenged && !captchaToken
                    ? "Complete the challenge"
                    : mode === "password"
                      ? "Sign in"
                      : mode === "signup"
                        ? "Create account"
                        : "Email me a link"}
              </button>
            </form>

            <button
              className="ef-signin-link"
              onClick={() => switchMode(mode === "password" ? "link" : "password")}
              type="button"
            >
              {mode === "password"
                ? "Forgot your password? Sign in by email"
                : mode === "signup"
                  ? "Already have an account? Sign in"
                  : "Use a password"}
            </button>
          </>
        )}

        <p className="ef-signin-foot">
          {!signupEnabled ? (
            <>
              Sign-up is paused. <a href="/waitlist">Get product updates</a>
              {" · "}
            </>
          ) : (
            mode !== "signup" && (
              <>
                Need access?{" "}
                <button
                  className="ef-signin-link"
                  onClick={() => switchMode("signup")}
                  type="button"
                >
                  Create an account
                </button>
                {" · "}
              </>
            )
          )}
          <a href="/">Return home</a>
          {" · "}
          <a href="/privacy">Privacy</a>
          {" · "}
          <a href="/terms">Terms</a>
        </p>
      </div>
    </main>
  );
}
