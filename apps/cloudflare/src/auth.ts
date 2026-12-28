import { isNew, takeDaily, takeShared } from "./daily-usage.js";
import { type IdentityRole, normalizeIdentityEmail } from "./identity.js";
import { requireRecentMfa } from "./mfa.js";
import {
  ATTEMPT_WINDOW_MS,
  DECOY_PASSWORD_RECORD,
  hashPassword,
  LOCKOUT_MS,
  MAX_ATTEMPTS,
  type PasswordRecord,
  verifyPassword,
} from "./passwords.js";
import {
  type AuthoritySession,
  SESSION_TTL_MS,
  type SessionSummary,
  sessionAuthorityFor,
} from "./session-authority.js";
import { provisionWorkspace } from "./signup.js";

// Hosted passwordless sign-in.
//
// Sign-in creates no accounts. An unknown address is accepted with the same
// response as a known one so the endpoint cannot be used to test whether someone
// has access. New accounts come from sign-up (`signup.ts`), when it is open, or
// from rows written out of band.
//
// Design constraints that matter:
//   - The challenge token is never stored. D1 holds only its SHA-256, so a
//     database read cannot be replayed into a sign-in.
//   - Sessions live only in SessionAuthority (one durable object per identity).
//     D1 deliberately has no sessions table.
//   - The session cookie carries the session id; a second `requestToken` is
//     returned to the caller and required on state-changing calls, so a stolen
//     cookie alone cannot act.
//   - Role is resolved from `workspace_memberships` on every request. It is
//     never taken from the cookie, the client, or the session record.

export const SESSION_COOKIE = "ef_session";
const CHALLENGE_TTL_MS = 15 * 60_000;
/** Unused, unexpired sign-in links one address may hold at a time. */
const CHALLENGE_LIMIT = 3;
/** Sign-in links sent to one address in a UTC day. */
export const DAILY_LINKS = 20;
const DEFAULT_MAIL_LIMIT = 1_000;

/** Unset means the default. A value that is not a whole number allows none. */
export function mailLimit(env: Pick<AuthEnv, "MAIL_DAILY_LIMIT">): number {
  const value = env.MAIL_DAILY_LIMIT?.trim();
  if (!value) return DEFAULT_MAIL_LIMIT;
  return /^\d+$/.test(value) ? Number(value) : 0;
}

export type AuthEnv = {
  CONTROL_DB: D1Database;
  TURNSTILE_SECRET?: string;
  AUTH_CAPTCHA_DISABLED?: string;
  IDENTITY_AUTHORITY: { getByName(name: string): SessionAuthorityStub };
  EMAIL?: { send(message: EmailMessage): Promise<unknown> };
  ENVIRONMENT: string;
  AUTH_MAIL_FROM?: string;
  AUTH_CONSOLE_ORIGIN?: string;
  /** "true" emails the owner about account changes. Anything else is off. */
  SECURITY_NOTIFICATION_EMAILS?: string;
  /** "true" opens sign-up. Anything else is closed. */
  SIGNUP_ENABLED?: string;
  SIGNUP_DAILY_LIMIT?: string;
  /** Sign-in links sent a day, whole service. */
  MAIL_DAILY_LIMIT?: string;
  WAITLIST_RATE_LIMIT_SECRET?: string;
  /** Encrypts authenticator secrets. */
  PAYLOAD_MASTER_KEY?: string;
  /** Only handed on to `destroyWorkspace`, so its shape is not repeated here. */
  WORKSPACE_PLANE?: unknown;
};

type EmailMessage = {
  to: string;
  from: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
};

type SessionAuthorityStub = {
  create(session: AuthoritySession): Promise<number>;
  validate(
    sessionId: string,
    requestToken: string,
    membershipVersion: number,
  ): Promise<
    | { ok: true; session: AuthoritySession; epoch: number }
    | { ok: false; reason: "unknown" | "blocked" | "stale" | "quarantined" }
  >;
  revoke(sessionId?: string): Promise<void>;
  list(currentSessionId: string, membershipVersion: number): Promise<SessionSummary[]>;
  revokeOthers(keepSessionId: string, membershipVersion: number): Promise<number>;
  revokeByHandle(
    handle: string,
    currentSessionId: string,
    membershipVersion: number,
  ): Promise<{ revoked: number; current: boolean }>;
};

export type Identity = { id: string; normalizedEmail: string; verifiedAt?: string };
export type Membership = { workspaceId: string; role: IdentityRole; version: number };

export type AuthenticatedCaller = {
  identity: Identity;
  session: AuthoritySession;
  memberships: Membership[];
};

function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Constant-time compare so a token check cannot be narrowed by timing. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1)
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

/**
 * Roles are ordered, and every gate compares against this order rather than
 * checking equality against a single role.
 *
 * This closes the gap the enterprise-governance review left open: roles were
 * declared but no gate consumed them, so an auditor would have received the same
 * scope as an owner. An unknown role resolves to -1 and is denied.
 */
const ROLE_RANK: Record<IdentityRole, number> = { viewer: 0, operator: 1, admin: 2, owner: 3 };

export function rankOf(role: string): number {
  return Object.hasOwn(ROLE_RANK, role) ? ROLE_RANK[role as IdentityRole] : -1;
}

export function roleAllows(role: string, required: IdentityRole): boolean {
  const rank = rankOf(role);
  return rank >= 0 && rank >= ROLE_RANK[required];
}

export function parseCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || undefined;
  }
  return undefined;
}

/**
 * The cookie carries `<identityId>.<sessionId>`.
 *
 * The identity id is not a secret and is not an authorization signal — it only
 * names which SessionAuthority object owns the session, so a request resolves in
 * one hop. Authority still rests on the session id plus the request token, both
 * verified inside that object.
 */
export function sessionCookieValue(identityId: string, sessionId: string): string {
  return `${identityId}.${sessionId}`;
}

export function parseSessionCookieValue(
  value: string | undefined,
): { identityId: string; sessionId: string } | undefined {
  if (!value) return undefined;
  const separator = value.indexOf(".");
  if (separator <= 0) return undefined;
  const identityId = value.slice(0, separator);
  const sessionId = value.slice(separator + 1);
  const uuid = /^[0-9a-f-]{36}$/;
  return uuid.test(identityId) && uuid.test(sessionId) ? { identityId, sessionId } : undefined;
}

export function sessionCookie(cookieValue: string, maxAgeSeconds: number): string {
  // Same-origin only: the console worker proxies /api, so the cookie never needs
  // SameSite=None and is not exposed to cross-site requests.
  return [
    `${SESSION_COOKIE}=${cookieValue}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
  ].join("; ");
}

export const clearedSessionCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

const PRODUCTION_CONSOLE_ORIGIN = "https://eventforge.dev";
const CONSOLE_ORIGIN_PATTERN =
  /^https:\/\/eventforge\.dev$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function consoleOriginFor(env: AuthEnv): string {
  const configured = env.AUTH_CONSOLE_ORIGIN?.trim();
  return configured && CONSOLE_ORIGIN_PATTERN.test(configured)
    ? configured
    : PRODUCTION_CONSOLE_ORIGIN;
}

async function findOpenIdentity(
  db: D1Database,
  normalizedEmail: string,
): Promise<(Identity & { createdAt: string }) | undefined> {
  const existing = await db
    .prepare(
      "select id, normalized_email, verified_at, created_at from identities where normalized_email = ? and closed_at is null",
    )
    .bind(normalizedEmail)
    .first<{
      id: string;
      normalized_email: string;
      verified_at: string | null;
      created_at: string;
    }>();
  if (!existing) return undefined;
  return {
    id: existing.id,
    normalizedEmail: existing.normalized_email,
    verifiedAt: existing.verified_at ?? undefined,
    createdAt: existing.created_at,
  };
}

export async function membershipsFor(db: D1Database, identityId: string): Promise<Membership[]> {
  const { results } = await db
    .prepare(
      "select workspace_id, role, version from workspace_memberships where identity_id = ? order by workspace_id",
    )
    .bind(identityId)
    .all<{ workspace_id: string; role: string; version: number }>();
  // An unrecognised role is dropped rather than defaulted, so a bad row cannot
  // widen access.
  return (results ?? [])
    .filter((row) => rankOf(row.role) >= 0)
    .map((row) => ({
      workspaceId: row.workspace_id,
      role: row.role as IdentityRole,
      version: row.version,
    }));
}

function verificationEmail(challengeUrl: string, expiresAt: Date) {
  const minutes = Math.round(CHALLENGE_TTL_MS / 60_000);
  return {
    subject: "Your EventForge sign-in link",
    text: `Sign in to EventForge:\n\n${challengeUrl}\n\nThis link expires in ${minutes} minutes (${expiresAt.toISOString()}) and can be used once.\nIf you did not request it, ignore this email.\n`,
    html: `<p>Sign in to EventForge:</p><p><a href="${challengeUrl}">Complete sign-in</a></p><p>This link expires in ${minutes} minutes and can be used once. If you did not request it, ignore this email.</p>`,
  };
}

function resetEmail(challengeUrl: string) {
  const terms = `This link signs you in, expires in ${Math.round(CHALLENGE_TTL_MS / 60_000)} minutes and can be used once. If you did not request it, ignore this email: your password stays the same.`;
  return {
    subject: "Reset your EventForge password",
    text: `Choose a new EventForge password:\n\n${challengeUrl}\n\n${terms}\n`,
    html: `<p>Choose a new EventForge password:</p><p><a href="${challengeUrl.replaceAll("&", "&amp;")}">Reset password</a></p><p>${terms}</p>`,
  };
}

/**
 * Tells the owner their password changed, when that setting is on. The message
 * carries no link and no code, so it cannot be turned into a sign-in.
 *
 * There is no notice for a sign-in from a new device: sessions keep only a coarse
 * device kind and country, and are forgotten when they end, so nothing stored can
 * tell a new device from a familiar one.
 */
export async function notifyPasswordChanged(
  env: AuthEnv,
  email: string,
  at = new Date(),
): Promise<void> {
  if (env.SECURITY_NOTIFICATION_EMAILS !== "true" || !env.EMAIL) return;
  const lines = [
    `The password for your EventForge account was changed at ${at.toISOString()}.`,
    "If you made this change, there is nothing to do.",
    "If you did not, sign in with an emailed link and set a new password.",
  ];
  try {
    await env.EMAIL.send({
      to: email,
      from: { email: env.AUTH_MAIL_FROM ?? "no-reply@mail.eventforge.dev", name: "EventForge" },
      subject: "Your EventForge password was changed",
      text: `${lines.join("\n")}\n`,
      html: lines.map((line) => `<p>${line}</p>`).join(""),
    });
  } catch (error) {
    // The change stands whether or not the notice leaves. Name only: a message
    // can quote the recipient.
    console.error(
      JSON.stringify({
        event: "security_notice_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
}

export type RequestOutcome = { accepted: true; devToken?: string };

/**
 * Always reports the same outcome so the endpoint cannot be used to test whether
 * an address has an account.
 *
 * A reset is the same link with other words: it signs in, and the console then asks
 * for the new password. What allows the change is the recent sign-in, not the address.
 */
export async function requestSignIn(
  env: AuthEnv,
  rawEmail: string,
  now = new Date(),
  reset = false,
): Promise<RequestOutcome> {
  const email = normalizeIdentityEmail(rawEmail);
  if (!email) return { accepted: true };

  const identity = await findOpenIdentity(env.CONTROL_DB, email);
  // Do not create an identity. Unknown addresses still return accepted so this
  // cannot be used to learn whether an address has access.
  if (!identity) return { accepted: true };

  const token = randomToken();
  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  const challengeId = crypto.randomUUID();
  // The limit is part of the insert, so concurrent requests cannot all pass it.
  const stored = await env.CONTROL_DB.prepare(
    "insert into email_challenges (id, identity_id, token_hash, expires_at, created_at) select ?, ?, ?, ?, ? where (select count(*) from email_challenges where identity_id = ? and used_at is null and expires_at > ?) < ?",
  )
    .bind(
      challengeId,
      identity.id,
      await hashToken(token),
      expiresAt.toISOString(),
      now.toISOString(),
      identity.id,
      now.toISOString(),
      CHALLENGE_LIMIT,
    )
    .run();
  // Over the limit nothing is sent, and the answer stays the same.
  if (Number(stored.meta.changes ?? 0) === 0) return { accepted: true };
  const discard = () =>
    env.CONTROL_DB.prepare("delete from email_challenges where id = ?").bind(challengeId).run();

  // Anyone can ask for a link to any address with an account, so a day has a limit too.
  if (
    env.EMAIL &&
    !(
      (await takeDaily(env.CONTROL_DB, `mail:${identity.id}`, DAILY_LINKS, now)) &&
      (await takeShared(
        env.CONTROL_DB,
        "mail",
        mailLimit(env),
        isNew(identity.createdAt, now),
        now,
      ))
    )
  ) {
    await discard();
    console.error(JSON.stringify({ event: "sign_in_mail_limit_reached" }));
    return { accepted: true };
  }

  const origin = consoleOriginFor(env);
  const challengeUrl = `${origin}/console?token=${token}`;
  const body = reset
    ? resetEmail(`${challengeUrl}&reset=1`)
    : verificationEmail(challengeUrl, expiresAt);

  if (env.EMAIL) {
    try {
      await env.EMAIL.send({
        to: email,
        from: {
          email: env.AUTH_MAIL_FROM ?? "no-reply@mail.eventforge.dev",
          name: "EventForge",
        },
        ...body,
      });
    } catch (error) {
      // A link that never left must not use up the address's limit.
      await discard();
      throw error;
    }
    return { accepted: true };
  }
  // No mail binding: fail closed in production-like surfaces by refusing to
  // hand the token back. Only a local run may echo it.
  if (env.ENVIRONMENT === "development") return { accepted: true, devToken: token };
  throw new Error("email delivery is not configured");
}

export type VerifyResult =
  | { ok: true; identity: Identity; sessionId: string; requestToken: string; maxAgeSeconds: number }
  | { ok: false; reason: "invalid" | "no_membership" };

export async function verifySignIn(
  env: AuthEnv,
  token: string,
  labels: { userAgentLabel: string; ipLabel: string },
  now = new Date(),
): Promise<VerifyResult> {
  if (!/^[a-f0-9]{64}$/.test(token)) return { ok: false, reason: "invalid" };
  const tokenHash = await hashToken(token);
  const challenge = await env.CONTROL_DB.prepare(
    "select id, identity_id, expires_at, used_at from email_challenges where token_hash = ?",
  )
    .bind(tokenHash)
    .first<{ id: string; identity_id: string; expires_at: string; used_at: string | null }>();

  const expiresAt = challenge ? Date.parse(challenge.expires_at) : Number.NaN;
  // A non-finite expiry must read as expired, never as "never expires".
  if (!challenge || challenge.used_at || !Number.isFinite(expiresAt) || expiresAt <= now.getTime())
    return { ok: false, reason: "invalid" };

  // Single-use: consuming the challenge is conditional on it still being unused,
  // so two concurrent verifies cannot both mint a session.
  const consumed = await env.CONTROL_DB.prepare(
    "update email_challenges set used_at = ? where id = ? and used_at is null",
  )
    .bind(now.toISOString(), challenge.id)
    .run();
  if ((consumed.meta.changes ?? 0) !== 1) return { ok: false, reason: "invalid" };

  await env.CONTROL_DB.prepare("update identities set verified_at = ? where id = ?")
    .bind(now.toISOString(), challenge.identity_id)
    .run();
  // The first confirmed sign-up link is what creates the workspace.
  await provisionWorkspace(env.CONTROL_DB, challenge.identity_id, now);

  const memberships = await membershipsFor(env.CONTROL_DB, challenge.identity_id);
  // A verified email is not authorization. Without a membership there is nothing
  // to scope a session to, so no session is minted.
  if (memberships.length === 0) return { ok: false, reason: "no_membership" };

  // The session takes the id of the link that opened it. That is what later shows
  // it came from an emailed link: see `signedInByEmailLink`.
  const sessionId = challenge.id;
  const requestToken = randomToken();
  const session: AuthoritySession = {
    id: sessionId,
    requestToken,
    membershipVersion: memberships[0]!.version,
    createdAt: now.toISOString(),
    lastUsedAt: now.toISOString(),
    userAgentLabel: labels.userAgentLabel,
    ipLabel: labels.ipLabel,
  };
  await sessionAuthorityFor<SessionAuthorityStub>(env, challenge.identity_id).create(session);

  const identity = await env.CONTROL_DB.prepare(
    "select id, normalized_email, verified_at from identities where id = ?",
  )
    .bind(challenge.identity_id)
    .first<{ id: string; normalized_email: string; verified_at: string | null }>();

  return {
    ok: true,
    identity: {
      id: identity!.id,
      normalizedEmail: identity!.normalized_email,
      verifiedAt: identity!.verified_at ?? undefined,
    },
    sessionId,
    requestToken,
    maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000),
  };
}

/**
 * Resolves the caller from the session cookie. Membership and role are read from
 * D1 every time, so a role change or removal takes effect on the next request
 * rather than when the session happens to expire.
 */
export async function authenticate(
  env: AuthEnv,
  request: Request,
  requestToken: string | undefined,
): Promise<AuthenticatedCaller | undefined> {
  const parsed = parseSessionCookieValue(
    parseCookie(request.headers.get("cookie"), SESSION_COOKIE),
  );
  if (!parsed || !requestToken) return undefined;

  const row = await env.CONTROL_DB.prepare(
    "select id, normalized_email, verified_at from identities where id = ? and closed_at is null and verified_at is not null",
  )
    .bind(parsed.identityId)
    .first<{ id: string; normalized_email: string; verified_at: string | null }>();
  if (!row) return undefined;

  const memberships = await membershipsFor(env.CONTROL_DB, row.id);
  // A session without a surviving membership is not authenticated. Removing a
  // member therefore ends their access on the next request.
  if (memberships.length === 0) return undefined;

  const validation = await sessionAuthorityFor<SessionAuthorityStub>(env, row.id).validate(
    parsed.sessionId,
    requestToken,
    memberships[0]!.version,
  );
  if (!validation.ok) return undefined;

  return {
    identity: {
      id: row.id,
      normalizedEmail: row.normalized_email,
      verifiedAt: row.verified_at ?? undefined,
    },
    session: validation.session,
    memberships,
  };
}

export async function revokeSession(
  env: AuthEnv,
  identityId: string,
  sessionId: string,
): Promise<void> {
  await sessionAuthorityFor<SessionAuthorityStub>(env, identityId).revoke(sessionId);
}

// These take an authenticated caller, never an identity from the request, so they
// can only reach the caller's own authority.
export async function listSessions(
  env: AuthEnv,
  caller: AuthenticatedCaller,
): Promise<SessionSummary[]> {
  return sessionAuthorityFor<SessionAuthorityStub>(env, caller.identity.id).list(
    caller.session.id,
    caller.memberships[0]!.version,
  );
}

export async function revokeOwnSession(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  handle: string,
): Promise<{ revoked: number; current: boolean }> {
  return sessionAuthorityFor<SessionAuthorityStub>(env, caller.identity.id).revokeByHandle(
    handle,
    caller.session.id,
    caller.memberships[0]!.version,
  );
}

export async function revokeOtherSessions(
  env: AuthEnv,
  caller: AuthenticatedCaller,
): Promise<number> {
  return sessionAuthorityFor<SessionAuthorityStub>(env, caller.identity.id).revokeOthers(
    caller.session.id,
    caller.memberships[0]!.version,
  );
}

export type PasswordSignIn =
  | { ok: true; identity: Identity; sessionId: string; requestToken: string; maxAgeSeconds: number }
  | {
      ok: false;
      // "locked" is internal: the HTTP surface must not distinguish it.
      reason: "invalid_credentials" | "no_membership" | "locked";
    };

/**
 * Takes one attempt from an account's budget before its password is checked.
 * Returns false, writing nothing, while a lock is live or unreadable.
 *
 * The count, the window restart and the lock are all computed from the stored row
 * inside a single statement. Verification is slow and runs concurrently, so an
 * attempt counted only afterwards would let any number of requests be checked
 * before the lock exists. A successful sign-in deletes the row.
 */
async function reserveSignInAttempt(
  db: D1Database,
  identityId: string,
  now: number,
): Promise<boolean> {
  const iso = (time: number) => new Date(time).toISOString();
  const current = iso(now);
  const windowStart = iso(now - ATTEMPT_WINDOW_MS);
  const lockExpiry = iso(now + LOCKOUT_MS);
  const result = await db
    .prepare(
      // Every right-hand side of the update reads the row as it was before it.
      `insert into identity_login_attempts (identity_id, failed_count, first_failed_at, locked_until)
       values (?, 1, ?, case when ? <= 1 then ? end)
       on conflict(identity_id) do update set
         failed_count = case when julianday(first_failed_at) > julianday(?)
           then failed_count + 1 else 1 end,
         first_failed_at = case when julianday(first_failed_at) > julianday(?)
           then first_failed_at else ? end,
         locked_until = case
           when case when julianday(first_failed_at) > julianday(?)
             then failed_count + 1 else 1 end >= ? then ?
         end
       where locked_until is null or julianday(locked_until) <= julianday(?)`,
    )
    .bind(
      identityId,
      current,
      MAX_ATTEMPTS,
      lockExpiry,
      windowStart,
      windowStart,
      current,
      windowStart,
      MAX_ATTEMPTS,
      lockExpiry,
      current,
    )
    .run();
  return Number(result.meta.changes ?? 0) > 0;
}

/**
 * How recently the caller must have signed in to set a password without giving the
 * current one. Sessions are not extended by use, so their creation time is the
 * sign-in time. An older session, or a copied one, cannot add a credential that
 * outlives it.
 */
export const RECENT_SIGN_IN_MS = 10 * 60_000;

/**
 * Whether this very session was opened by an emailed link. Only `verifySignIn`
 * gives a session the id of a sign-in challenge; a password session draws a random
 * one, so no timing can make it match. `used_at` alone would not do: changing a
 * password stamps every unused link with the time of the change.
 */
async function signedInByEmailLink(db: D1Database, caller: AuthenticatedCaller): Promise<boolean> {
  const link = await db
    .prepare(
      "select 1 as found from email_challenges where id = ? and identity_id = ? and used_at = ?",
    )
    .bind(caller.session.id, caller.identity.id, caller.session.createdAt)
    .first<{ found: number }>();
  return Boolean(link);
}

export type PasswordChange =
  | { ok: true; otherSessionsClosed: boolean }
  | {
      ok: false;
      reason:
        "current_required" | "current_invalid" | "sign_in_again" | "mfa_required" | "conflict";
    };

/**
 * Sets or replaces the caller's password, which the route has already held to
 * the password rules. Replacing one needs the current password, counted against
 * the same lockout as sign-in, unless it is left out by a session that came from
 * an emailed link moments ago: that is how a forgotten password is replaced. Such a
 * session can do so once, and not after anyone else changed the password. With an
 * authenticator app enrolled, writing a password without the current one also
 * needs a recent code, so access to the mailbox alone is not enough.
 */
export async function changePassword(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  currentPassword: string | undefined,
  newPassword: string,
  now = new Date(),
): Promise<PasswordChange> {
  const db = env.CONTROL_DB;
  const identityId = caller.identity.id;
  const existing = await db
    .prepare(
      "select algorithm, iterations, salt, hash, updated_at from identity_passwords where identity_id = ?",
    )
    .bind(identityId)
    .first<PasswordRecord & { updated_at: string }>();

  const recent = now.getTime() - Date.parse(caller.session.createdAt) < RECENT_SIGN_IN_MS;
  if (existing && currentPassword === undefined) {
    const unchanged = Date.parse(existing.updated_at) < Date.parse(caller.session.createdAt);
    if (!recent || !unchanged || !(await signedInByEmailLink(db, caller)))
      return { ok: false, reason: "current_required" };
  } else if (existing && currentPassword !== undefined) {
    // A password that is sent is always checked, however the caller signed in.
    const reserved = await reserveSignInAttempt(db, identityId, now.getTime());
    // A locked account does the same work and gets the same answer as a wrong guess.
    const matched = await verifyPassword(
      currentPassword,
      reserved ? existing : DECOY_PASSWORD_RECORD,
    );
    if (!reserved || !matched) return { ok: false, reason: "current_invalid" };
  } else if (!recent) {
    return { ok: false, reason: "sign_in_again" };
  }
  if (currentPassword === undefined || !existing) {
    const proof = await requireRecentMfa(env, caller, now);
    if (!proof.ok && proof.code === "MFA_REQUIRED") return { ok: false, reason: "mfa_required" };
  }

  const record = await hashPassword(newPassword);
  const timestamp = now.toISOString();
  // Both writes are conditional on what was checked above, so neither can
  // overwrite a password set in the meantime.
  const write = existing
    ? db
        .prepare(
          "update identity_passwords set algorithm = ?, iterations = ?, salt = ?, hash = ?, updated_at = ? where identity_id = ? and hash = ?",
        )
        .bind(
          record.algorithm,
          record.iterations,
          record.salt,
          record.hash,
          timestamp,
          identityId,
          existing.hash,
        )
    : db
        .prepare(
          "insert into identity_passwords (identity_id, algorithm, iterations, salt, hash, updated_at, created_at) values (?, ?, ?, ?, ?, ?, ?) on conflict(identity_id) do nothing",
        )
        .bind(
          identityId,
          record.algorithm,
          record.iterations,
          record.salt,
          record.hash,
          timestamp,
          timestamp,
        );
  // One transaction: the password never changes while an emailed link stays usable.
  const results = await db.batch([
    write,
    db
      .prepare("update email_challenges set used_at = ? where identity_id = ? and used_at is null")
      .bind(timestamp, identityId),
    db.prepare("delete from identity_login_attempts where identity_id = ?").bind(identityId),
  ]);
  if (Number(results[0]?.meta.changes ?? 0) === 0) return { ok: false, reason: "conflict" };

  // The password is stored by now, so a failure here must not read as a failed change.
  try {
    await revokeOtherSessions(env, caller);
    return { ok: true, otherSessionsClosed: true };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "password_session_revocation_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
    return { ok: true, otherSessionsClosed: false };
  }
}

/**
 * Password sign-in.
 *
 * Every credential failure returns `invalid_credentials` with the same shape, so
 * that response does not say whether an address exists or has a password set. The
 * PBKDF2 work is paid even when there is no password row; the database work
 * around it is not identical on every path.
 */
export async function signInWithPassword(
  env: AuthEnv,
  rawEmail: string,
  password: string,
  labels: { userAgentLabel: string; ipLabel: string },
  now = new Date(),
): Promise<PasswordSignIn> {
  const email = normalizeIdentityEmail(rawEmail);
  if (!email) return { ok: false, reason: "invalid_credentials" };

  const identityRow = await env.CONTROL_DB.prepare(
    "select id, normalized_email, verified_at from identities where normalized_email = ? and closed_at is null",
  )
    .bind(email)
    .first<{ id: string; normalized_email: string; verified_at: string | null }>();

  if (identityRow && !(await reserveSignInAttempt(env.CONTROL_DB, identityRow.id, now.getTime()))) {
    // Same PBKDF2 work as a wrong password, against no real credential, so a lock
    // is not visible in the response time.
    await verifyPassword(password, DECOY_PASSWORD_RECORD);
    return { ok: false, reason: "locked" };
  }

  const record = identityRow
    ? await env.CONTROL_DB.prepare(
        "select algorithm, iterations, salt, hash from identity_passwords where identity_id = ?",
      )
        .bind(identityRow.id)
        .first<PasswordRecord>()
    : null;

  // Always run a derivation. Skipping it for unknown accounts would make them
  // measurably faster to probe.
  const matched = await verifyPassword(password, record ?? DECOY_PASSWORD_RECORD);

  // A failure needs no further write: its attempt is already counted.
  if (!identityRow || !record || !matched) return { ok: false, reason: "invalid_credentials" };

  // A correct password clears the counter, whether or not it leads to a session.
  await env.CONTROL_DB.prepare("delete from identity_login_attempts where identity_id = ?")
    .bind(identityRow.id)
    .run();

  const memberships = await membershipsFor(env.CONTROL_DB, identityRow.id);
  // A correct password is not authorization. No membership, no session.
  if (memberships.length === 0) return { ok: false, reason: "no_membership" };

  await env.CONTROL_DB.prepare(
    "update identities set verified_at = coalesce(verified_at, ?) where id = ?",
  )
    .bind(now.toISOString(), identityRow.id)
    .run();

  const sessionId = crypto.randomUUID();
  const requestToken = randomToken();
  const authority = sessionAuthorityFor<SessionAuthorityStub>(env, identityRow.id);
  await authority.create({
    id: sessionId,
    requestToken,
    membershipVersion: memberships[0]!.version,
    createdAt: now.toISOString(),
    lastUsedAt: now.toISOString(),
    userAgentLabel: labels.userAgentLabel,
    ipLabel: labels.ipLabel,
  });
  // The password can be changed between the check above and this session. The change
  // closes the sessions it finds, and this one may have come too late to be found.
  const current = await env.CONTROL_DB.prepare(
    "select hash from identity_passwords where identity_id = ?",
  )
    .bind(identityRow.id)
    .first<{ hash: string }>();
  if (current?.hash !== record.hash) {
    await authority.revoke(sessionId);
    return { ok: false, reason: "invalid_credentials" };
  }

  return {
    ok: true,
    identity: {
      id: identityRow.id,
      normalizedEmail: identityRow.normalized_email,
      verifiedAt: identityRow.verified_at ?? now.toISOString(),
    },
    sessionId,
    requestToken,
    maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000),
  };
}
