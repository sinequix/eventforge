import { deleteAccount } from "./account.js";
import {
  type AuthEnv,
  type AuthenticatedCaller,
  authenticate,
  changePassword,
  signInWithPassword,
  clearedSessionCookie,
  consoleOriginFor,
  listSessions,
  notifyPasswordChanged,
  requestSignIn,
  revokeOtherSessions,
  revokeOwnSession,
  revokeSession,
  roleAllows,
  sessionCookie,
  sessionCookieValue,
  verifySignIn,
} from "./auth.js";
import { destroyWorkspace } from "./hosted-plane.js";
import { normalizeIdentityEmail } from "./identity.js";
import { confirmMfa, disableMfa, mfaState, setupMfa, verifyMfa } from "./mfa.js";
import { captchaRequired, passwordComplaint, verifyTurnstile } from "./passwords.js";
import { reserveSignup, signUp, signupClientHash, signupEnabled } from "./signup.js";

// HTTP surface for hosted accounts: sign-up, sign-in, the second factor and
// deletion. Signing in creates no identity; only an open sign-up does.
//
// The console reaches these through a same-origin proxy, so the session cookie is
// SameSite=Strict and the request token travels in a header the browser will not
// attach automatically. A cross-site form post therefore cannot act on a session.

const REQUEST_TOKEN_HEADER = "x-eventforge-request-token";

function json(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, {
    ...init,
    headers: { "cache-control": "no-store", ...init.headers },
  });
}

function fault(status: number, code: string, detail: string, headers?: HeadersInit): Response {
  return Response.json(
    { type: "about:blank", title: code, status, code, retryable: status >= 500, detail },
    {
      status,
      headers: {
        "content-type": "application/problem+json",
        "cache-control": "no-store",
        ...headers,
      },
    },
  );
}

/** Coarse labels only. Storing a full user agent or raw IP against a session
 * would put identifying data in the authority for no operational gain. */
function labelsFor(request: Request): { userAgentLabel: string; ipLabel: string } {
  const agent = request.headers.get("user-agent") ?? "";
  const platform = /Mobi|Android|iPhone/.test(agent)
    ? "mobile"
    : /Mac|Windows|Linux|CrOS/.test(agent)
      ? "desktop"
      : "unknown";
  return {
    userAgentLabel: platform,
    ipLabel: request.headers.get("cf-ipcountry") ?? "unknown",
  };
}

async function readEmail(request: Request): Promise<string | undefined> {
  try {
    const body = (await request.json()) as { email?: unknown };
    return typeof body.email === "string" ? body.email : undefined;
  } catch {
    return undefined;
  }
}

/** The refusal to send, or undefined when the captcha is solved or not required. */
async function refuseCaptcha(
  request: Request,
  env: AuthEnv,
  token: unknown,
): Promise<Response | undefined> {
  if (!captchaRequired(env)) {
    // Logged every time so a deploy running without the control is obvious in
    // the logs rather than something you have to infer from config.
    console.warn(
      JSON.stringify({
        event: "captcha_disabled",
        environment: env.ENVIRONMENT,
        detail: "AUTH_CAPTCHA_DISABLED is set on a non-production surface",
      }),
    );
    return undefined;
  }
  const captcha = await verifyTurnstile(
    env.TURNSTILE_SECRET,
    typeof token === "string" ? token : undefined,
    request.headers.get("cf-connecting-ip") ?? undefined,
  );
  if (captcha.ok) return undefined;
  console.error(JSON.stringify({ event: "captcha_rejected", reason: captcha.reason }));
  return fault(400, "CAPTCHA_REQUIRED", "Complete the verification challenge and try again.");
}

async function readBody(request: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Runs after the response. The error name only: a message can quote the recipient. */
function inBackground(
  ctx: Pick<ExecutionContext, "waitUntil">,
  event: string,
  work: Promise<unknown>,
): void {
  ctx.waitUntil(
    work.catch((error: unknown) => {
      console.error(
        JSON.stringify({ event, error: error instanceof Error ? error.name : "unknown" }),
      );
    }),
  );
}

function mailUnavailable(env: AuthEnv): Response | undefined {
  if (env.EMAIL || env.ENVIRONMENT === "development") return undefined;
  console.error(JSON.stringify({ event: "auth_mail_unconfigured" }));
  return fault(503, "MAIL_UNAVAILABLE", "Sign-in email could not be sent.");
}

async function handleSignup(
  request: Request,
  env: AuthEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  if (!signupEnabled(env)) return fault(403, "SIGNUP_CLOSED", "Sign-up is closed.");
  const body = await readBody(request);
  const email = body?.email;
  if (typeof email !== "string" || !normalizeIdentityEmail(email))
    return fault(400, "INVALID_BODY", "Expected a JSON body with an email.");
  if (body!.acceptTerms !== true)
    return fault(400, "TERMS_REQUIRED", "Accept the terms to create an account.");
  const refusal = await refuseCaptcha(request, env, body!.turnstileToken);
  if (refusal) return refusal;
  // Before anything is counted or looked up, so every caller gets this answer.
  const unavailable = mailUnavailable(env);
  if (unavailable) return unavailable;

  const ipHash = await signupClientHash(env, request);
  if (!(await reserveSignup(env, ipHash)))
    return fault(429, "RATE_LIMITED", "Too many sign-ups. Try again later.", {
      "retry-after": "3600",
    });
  // Only a local run without a mail binding waits, to echo the token.
  if (!env.EMAIL) {
    const { devToken } = await signUp(env, email, ipHash);
    return json({ accepted: true, ...(devToken ? { devToken } : {}) }, { status: 202 });
  }
  // As for sign-in links: neither content nor timing depends on the address.
  inBackground(ctx, "auth_signup_failed", signUp(env, email, ipHash));
  return json({ accepted: true }, { status: 202 });
}

const MFA_FAILURES = {
  recent_sign_in_required: [403, "RECENT_SIGN_IN_REQUIRED", "Sign in again, then try."],
  already_enrolled: [409, "ALREADY_ENROLLED", "An authenticator app is already set up."],
  not_set_up: [409, "MFA_NOT_SET_UP", "Start the authenticator setup first."],
  not_enrolled: [403, "MFA_ENROLLMENT_REQUIRED", "Set up an authenticator app first."],
  invalid_code: [403, "INVALID_CODE", "The code was not accepted."],
  rate_limited: [429, "RATE_LIMITED", "Too many wrong codes. Try again in 15 minutes."],
  unavailable: [503, "MFA_UNAVAILABLE", "Authenticator codes cannot be checked right now."],
} as const;

function mfaAnswer(
  result: { ok: true } | { ok: false; reason: keyof typeof MFA_FAILURES },
): Response {
  if (result.ok) {
    // Everything but the `ok` flag is the response.
    const body: Record<string, unknown> = { ...result };
    delete body.ok;
    return json(body);
  }
  const [status, code, detail] = MFA_FAILURES[result.reason];
  return fault(status, code, detail, status === 429 ? { "retry-after": "900" } : undefined);
}

async function handleAccount(
  request: Request,
  env: AuthEnv,
  caller: AuthenticatedCaller,
  route: string,
): Promise<Response> {
  if (route === "mfa/setup") return mfaAnswer(await setupMfa(env, caller));
  const body = await readBody(request);

  if (route === "account/delete") {
    if (typeof body?.email !== "string")
      return fault(400, "INVALID_BODY", "Expected a JSON body with your email.");
    const result = await deleteAccount(env, caller, body.email, destroyWorkspace);
    if (result.ok) return json({ ok: true }, { headers: { "set-cookie": clearedSessionCookie } });
    switch (result.reason) {
      case "email_mismatch":
        return fault(400, "EMAIL_MISMATCH", "Type the email address of this account.");
      case "mfa_required":
        return fault(403, "MFA_REQUIRED", "Enter an authenticator code, then try again.");
      case "sign_in_again":
        return fault(403, "RECENT_SIGN_IN_REQUIRED", "Sign in again, then try.");
      case "sole_owner":
        return fault(
          409,
          "SOLE_OWNER",
          "You are the only owner of a shared workspace. Make someone else an owner first.",
        );
      case "failed":
        return fault(503, "DELETE_FAILED", "The account could not be deleted. Try again.");
    }
  }

  if (typeof body?.code !== "string" || body.code.length > 64)
    return fault(400, "INVALID_BODY", "Expected a JSON body with a code.");
  const code = body.code.trim();
  if (route === "mfa/confirm") return mfaAnswer(await confirmMfa(env, caller, code));
  if (route === "mfa/verify") return mfaAnswer(await verifyMfa(env, caller, code));
  const result = await disableMfa(env, caller, code);
  return result.ok ? json({ ok: true }) : mfaAnswer(result);
}

const ACCOUNT_ROUTES = new Set([
  "mfa/setup",
  "mfa/confirm",
  "mfa/verify",
  "mfa/disable",
  "account/delete",
]);
/** POSTs that carry no body, so they may omit the content type. */
const BODILESS = new Set(["logout", "mfa/setup"]);

/**
 * Refuses POSTs a browser can send cross-site without a preflight, and any POST
 * from another origin. Requests without an Origin are not from a browser page.
 */
function refusePost(request: Request, env: AuthEnv, url: URL, route: string): Response | undefined {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== url.origin && origin !== consoleOriginFor(env))
    return fault(403, "FOREIGN_ORIGIN", "Requests from this origin are not accepted.");

  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type === undefined ? !BODILESS.has(route) : type !== "application/json")
    return fault(415, "UNSUPPORTED_MEDIA_TYPE", "Send the request as application/json.");
  return undefined;
}

export async function handleAuth(
  request: Request,
  env: AuthEnv,
  url: URL,
  ctx: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  const route = url.pathname.slice("/api/auth/".length);

  if (request.method === "POST") {
    const refusal = refusePost(request, env, url, route);
    if (refusal) return refusal;
  }

  if (route === "request" && request.method === "POST") {
    const email = await readEmail(request);
    if (email === undefined)
      return fault(400, "INVALID_BODY", "Expected a JSON body with an email.");
    // Checked before the address is looked at, so every caller gets this answer.
    const unavailable = mailUnavailable(env);
    if (unavailable) return unavailable;
    // Only a local run without a mail binding waits, to echo the token.
    if (!env.EMAIL) {
      const { devToken } = await requestSignIn(env, email);
      return json({ accepted: true, ...(devToken ? { devToken } : {}) }, { status: 202 });
    }
    // Everything that depends on the address happens after the response, so
    // neither its content nor its timing says whether the address has an account.
    inBackground(ctx, "auth_request_failed", requestSignIn(env, email));
    return json({ accepted: true }, { status: 202 });
  }

  if (route === "signup" && request.method === "POST") return handleSignup(request, env, ctx);

  // The console reads this so the form and the server cannot disagree about
  // whether a captcha is needed. Getting that wrong once already produced a login
  // that rejected every attempt for a missing token while showing no widget.
  if (route === "config" && request.method === "GET") {
    return json({
      captchaRequired: captchaRequired(env),
      environment: env.ENVIRONMENT,
      signupEnabled: signupEnabled(env),
    });
  }

  if (route === "login" && request.method === "POST") {
    let body: { email?: unknown; password?: unknown; turnstileToken?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return fault(400, "INVALID_BODY", "Expected a JSON body.");
    }
    // A body of `null` parses, so it has to be tolerated here.
    if (typeof body?.email !== "string" || typeof body.password !== "string")
      return fault(400, "INVALID_BODY", "Email and password are required.");

    // The captcha is checked before any credential work, so a bot cannot use the
    // login endpoint as a password oracle even at low volume.
    const refused = await refuseCaptcha(request, env, body.turnstileToken);
    if (refused) return refused;

    const result = await signInWithPassword(env, body.email, body.password, labelsFor(request));
    if (!result.ok) {
      if (result.reason === "no_membership")
        return fault(
          403,
          "NO_MEMBERSHIP",
          "This account belongs to no workspace. Ask a workspace owner for access.",
        );
      // Deliberately identical for unknown address, no password set, wrong
      // password and locked account: only a real account can be locked.
      return fault(401, "INVALID_CREDENTIALS", "Incorrect email or password.");
    }
    return json(
      {
        identity: { id: result.identity.id, email: result.identity.normalizedEmail },
        requestToken: result.requestToken,
      },
      {
        headers: {
          "set-cookie": sessionCookie(
            sessionCookieValue(result.identity.id, result.sessionId),
            result.maxAgeSeconds,
          ),
        },
      },
    );
  }

  if (route === "verify" && request.method === "POST") {
    let token: string | undefined;
    try {
      const body = (await request.json()) as { token?: unknown };
      token = typeof body.token === "string" ? body.token : undefined;
    } catch {
      token = undefined;
    }
    if (!token) return fault(400, "INVALID_BODY", "Expected a JSON body with a token.");

    const result = await verifySignIn(env, token, labelsFor(request));
    if (!result.ok) {
      // A verified address with no membership is a distinct, safe-to-report state:
      // the link worked, but nothing has granted this identity access.
      if (result.reason === "no_membership")
        return fault(
          403,
          "NO_MEMBERSHIP",
          "This address belongs to no workspace. Ask a workspace owner for access.",
        );
      return fault(400, "INVALID_TOKEN", "The sign-in link is invalid, used, or expired.");
    }
    return json(
      {
        identity: { id: result.identity.id, email: result.identity.normalizedEmail },
        requestToken: result.requestToken,
      },
      {
        headers: {
          "set-cookie": sessionCookie(
            sessionCookieValue(result.identity.id, result.sessionId),
            result.maxAgeSeconds,
          ),
        },
      },
    );
  }

  if (route === "session" && request.method === "GET") {
    const caller = await authenticate(
      env,
      request,
      request.headers.get(REQUEST_TOKEN_HEADER) ?? undefined,
    );
    if (!caller)
      return fault(401, "UNAUTHENTICATED", "No valid session.", {
        "set-cookie": clearedSessionCookie,
      });
    return json({
      identity: { id: caller.identity.id, email: caller.identity.normalizedEmail },
      memberships: caller.memberships,
      // Reported so the console can hide what the caller cannot do. The server
      // still re-checks on every request; this is presentation, not enforcement.
      capabilities: {
        canRead: caller.memberships.some((m) => roleAllows(m.role, "viewer")),
        canOperate: caller.memberships.some((m) => roleAllows(m.role, "operator")),
        canAdminister: caller.memberships.some((m) => roleAllows(m.role, "admin")),
        canOwn: caller.memberships.some((m) => roleAllows(m.role, "owner")),
      },
      mfa: await mfaState(env, caller),
    });
  }

  if (ACCOUNT_ROUTES.has(route) && request.method === "POST") {
    const caller = await authenticate(
      env,
      request,
      request.headers.get(REQUEST_TOKEN_HEADER) ?? undefined,
    );
    if (!caller)
      return fault(401, "UNAUTHENTICATED", "No valid session.", {
        "set-cookie": clearedSessionCookie,
      });
    return handleAccount(request, env, caller, route);
  }

  const list = route === "sessions" && request.method === "GET";
  if (list || (route === "sessions/revoke-all" && request.method === "POST")) {
    const caller = await authenticate(
      env,
      request,
      request.headers.get(REQUEST_TOKEN_HEADER) ?? undefined,
    );
    if (!caller)
      return fault(401, "UNAUTHENTICATED", "No valid session.", {
        "set-cookie": clearedSessionCookie,
      });
    return list
      ? json({ sessions: await listSessions(env, caller) })
      : json({ ok: true, revoked: await revokeOtherSessions(env, caller) });
  }

  if (route === "sessions/revoke" && request.method === "POST") {
    const caller = await authenticate(
      env,
      request,
      request.headers.get(REQUEST_TOKEN_HEADER) ?? undefined,
    );
    if (!caller)
      return fault(401, "UNAUTHENTICATED", "No valid session.", {
        "set-cookie": clearedSessionCookie,
      });
    let handle: unknown;
    try {
      handle = ((await request.json()) as { handle?: unknown } | null)?.handle;
    } catch {
      handle = undefined;
    }
    if (typeof handle !== "string" || !/^[0-9a-f]{32}$/.test(handle))
      return fault(400, "INVALID_BODY", "Expected a JSON body with a session handle.");
    const result = await revokeOwnSession(env, caller, handle);
    // Closing the session in use is a sign-out, so the cookie goes too.
    return json(
      { ok: true, ...result },
      result.current ? { headers: { "set-cookie": clearedSessionCookie } } : {},
    );
  }

  if (route === "password" && request.method === "POST") {
    const caller = await authenticate(
      env,
      request,
      request.headers.get(REQUEST_TOKEN_HEADER) ?? undefined,
    );
    if (!caller)
      return fault(401, "UNAUTHENTICATED", "No valid session.", {
        "set-cookie": clearedSessionCookie,
      });

    let body: { currentPassword?: unknown; newPassword?: unknown } | null | undefined;
    try {
      body = (await request.json()) as typeof body;
    } catch {
      body = undefined;
    }
    const newPassword = body?.newPassword;
    const currentPassword = body?.currentPassword;
    if (
      typeof newPassword !== "string" ||
      (currentPassword !== undefined && typeof currentPassword !== "string")
    )
      return fault(400, "INVALID_BODY", "Expected a JSON body with a newPassword.");
    // Checked first, so a rejected new password costs no sign-in attempt.
    const complaint = passwordComplaint(newPassword);
    if (complaint) return fault(400, "WEAK_PASSWORD", complaint);

    const result = await changePassword(env, caller, currentPassword, newPassword);
    if (result.ok) {
      // After the response, so mail can neither delay nor fail the change.
      ctx.waitUntil(notifyPasswordChanged(env, caller.identity.normalizedEmail));
      return json({ ok: true, otherSessionsClosed: result.otherSessionsClosed });
    }
    // Not 401 for a wrong password: the session itself is still good.
    switch (result.reason) {
      case "current_required":
        return fault(
          400,
          "CURRENT_PASSWORD_REQUIRED",
          "Enter your current password, or sign in again with an emailed link to replace it.",
        );
      case "current_invalid":
        return fault(403, "INVALID_CURRENT_PASSWORD", "The current password was not accepted.");
      case "sign_in_again":
        return fault(
          403,
          "RECENT_SIGN_IN_REQUIRED",
          "Sign in again with an emailed link, then set a password.",
        );
      case "mfa_required":
        return fault(403, "MFA_REQUIRED", "Enter an authenticator code, then set the password.");
      case "conflict":
        return fault(409, "PASSWORD_CHANGED", "The password changed meanwhile. Try again.");
    }
  }

  if (route === "logout" && request.method === "POST") {
    const caller = await authenticate(
      env,
      request,
      request.headers.get(REQUEST_TOKEN_HEADER) ?? undefined,
    );
    if (caller) await revokeSession(env, caller.identity.id, caller.session.id);
    // Always clear the cookie, even when the session was already invalid.
    return json({ ok: true }, { headers: { "set-cookie": clearedSessionCookie } });
  }

  return fault(404, "NOT_FOUND", "Unknown auth route.");
}
