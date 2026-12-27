import {
  type AuthEnv,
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
import { captchaRequired, passwordComplaint, verifyTurnstile } from "./passwords.js";

// HTTP surface for hosted sign-in. Sign-in is live; self-serve signup is not.
// See requestSignIn: unknown addresses never create identities.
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

/**
 * Refuses POSTs a browser can send cross-site without a preflight, and any POST
 * from another origin. Requests without an Origin are not from a browser page.
 */
function refusePost(request: Request, env: AuthEnv, url: URL, route: string): Response | undefined {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== url.origin && origin !== consoleOriginFor(env))
    return fault(403, "FOREIGN_ORIGIN", "Requests from this origin are not accepted.");

  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  // Logout takes no body, so it may omit the header.
  if (type === undefined ? route !== "logout" : type !== "application/json")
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
    if (!env.EMAIL && env.ENVIRONMENT !== "development") {
      console.error(JSON.stringify({ event: "auth_mail_unconfigured" }));
      return fault(503, "MAIL_UNAVAILABLE", "Sign-in email could not be sent.");
    }
    // Only a local run without a mail binding waits, to echo the token.
    if (!env.EMAIL) {
      const { devToken } = await requestSignIn(env, email);
      return json({ accepted: true, ...(devToken ? { devToken } : {}) }, { status: 202 });
    }
    // Everything that depends on the address happens after the response, so
    // neither its content nor its timing says whether the address has an account.
    ctx.waitUntil(
      requestSignIn(env, email).catch((error: unknown) => {
        // The error name only: a message can quote the recipient or the link.
        console.error(
          JSON.stringify({
            event: "auth_request_failed",
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
      }),
    );
    return json({ accepted: true }, { status: 202 });
  }

  // The console reads this so the form and the server cannot disagree about
  // whether a captcha is needed. Getting that wrong once already produced a login
  // that rejected every attempt for a missing token while showing no widget.
  if (route === "config" && request.method === "GET") {
    return json({ captchaRequired: captchaRequired(env), environment: env.ENVIRONMENT });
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
    if (captchaRequired(env)) {
      const captcha = await verifyTurnstile(
        env.TURNSTILE_SECRET,
        typeof body.turnstileToken === "string" ? body.turnstileToken : undefined,
        request.headers.get("cf-connecting-ip") ?? undefined,
      );
      if (!captcha.ok) {
        console.error(JSON.stringify({ event: "captcha_rejected", reason: captcha.reason }));
        return fault(400, "CAPTCHA_REQUIRED", "Complete the verification challenge and try again.");
      }
    } else {
      // Logged every time so a deploy running without the control is obvious in
      // the logs rather than something you have to infer from config.
      console.warn(
        JSON.stringify({
          event: "captcha_disabled",
          environment: env.ENVIRONMENT,
          detail: "AUTH_CAPTCHA_DISABLED is set on a non-production surface",
        }),
      );
    }

    const result = await signInWithPassword(env, body.email, body.password, labelsFor(request));
    if (!result.ok) {
      if (result.reason === "no_membership")
        return fault(
          403,
          "NO_MEMBERSHIP",
          "This account has no workspace membership. Join the waitlist to request access.",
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
          "This address has no workspace membership. Join the waitlist to request access.",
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
    });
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
