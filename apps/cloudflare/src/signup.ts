// Self-serve sign-up. A request only records an identity and sends a link; the
// workspace is created when that link is confirmed.

import { type AuthEnv, type RequestOutcome, requestSignIn } from "./auth.js";
import { sha256 } from "./crypto.js";
import { normalizeIdentityEmail } from "./identity.js";

export const SIGNUP_HOURLY_LIMIT = 5;
const DEFAULT_DAILY_LIMIT = 200;
const HOUR_MS = 60 * 60_000;

export function signupEnabled(env: AuthEnv): boolean {
  return env.SIGNUP_ENABLED === "true";
}

/** Unset means the default. A value that is not a whole number allows none. */
export function signupLimit(env: Pick<AuthEnv, "SIGNUP_DAILY_LIMIT">): number {
  const value = env.SIGNUP_DAILY_LIMIT?.trim();
  if (!value) return DEFAULT_DAILY_LIMIT;
  return /^\d+$/.test(value) ? Number(value) : 0;
}

export async function signupClientHash(env: AuthEnv, request: Request): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const secret = env.WAITLIST_RATE_LIMIT_SECRET || `local-${env.ENVIRONMENT}`;
  return sha256(`${secret}:${ip}`);
}

/**
 * Counts this request against the client's hour and the service's day, whatever
 * the address. False, writing nothing, once either is used up.
 */
export async function reserveSignup(
  env: AuthEnv,
  ipHash: string,
  now = new Date(),
): Promise<boolean> {
  const ago = (milliseconds: number) => new Date(now.getTime() - milliseconds).toISOString();
  // The limits are part of the insert, so concurrent requests cannot all pass them.
  const stored = await env.CONTROL_DB.prepare(
    "insert into signup_attempts (id, ip_hash, created_at) select ?, ?, ? where (select count(*) from signup_attempts where ip_hash = ? and created_at > ?) < ? and (select count(*) from signup_attempts where created_at > ?) < ?",
  )
    .bind(
      crypto.randomUUID(),
      ipHash,
      now.toISOString(),
      ipHash,
      ago(HOUR_MS),
      SIGNUP_HOURLY_LIMIT,
      ago(24 * HOUR_MS),
      signupLimit(env),
    )
    .run();
  return Number(stored.meta.changes ?? 0) > 0;
}

/**
 * Creates the identity for a new address, then sends an ordinary sign-in link. A
 * known address is left as it is. A closed identity keeps its address, so nothing
 * is created for it and, having no open identity, it is sent nothing.
 */
export async function signUp(
  env: AuthEnv,
  rawEmail: string,
  ipHash: string,
  now = new Date(),
): Promise<RequestOutcome> {
  const email = normalizeIdentityEmail(rawEmail);
  if (!email) return { accepted: true };
  const db = env.CONTROL_DB;
  const id = crypto.randomUUID();
  const timestamp = now.toISOString();
  // The sign-up row, which earns a workspace, exists only for an identity made here.
  await db.batch([
    db
      .prepare(
        "insert into identities (id, normalized_email, created_at) values (?, ?, ?) on conflict(normalized_email) do nothing",
      )
      .bind(id, email, timestamp),
    db
      .prepare(
        "insert into identity_signups (identity_id, accepted_terms_at, ip_hash, created_at) select id, ?, ?, ? from identities where id = ?",
      )
      .bind(timestamp, ipHash, timestamp, id),
  ]);
  return requestSignIn(env, email, now);
}

/**
 * Gives a signed-up identity its workspace, once. Safe to call on every confirmed
 * link: after the first time, including when the membership was later removed, it
 * does nothing.
 */
export async function provisionWorkspace(
  db: D1Database,
  identityId: string,
  now = new Date(),
): Promise<void> {
  const workspaceId = crypto.randomUUID();
  const timestamp = now.toISOString();
  // One transaction. The later writes depend on the workspace the first one makes,
  // because a statement that changes no row does not stop a batch.
  await db.batch([
    db
      .prepare(
        `insert into workspaces (id, name, created_at) select ?, 'My workspace', ? from identity_signups s
         join identities i on i.id = s.identity_id
         where s.identity_id = ? and s.provisioned_at is null and i.closed_at is null
         and not exists (select 1 from workspace_memberships m where m.identity_id = s.identity_id)`,
      )
      .bind(workspaceId, timestamp, identityId),
    db
      .prepare(
        "insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at) select id, ?, 'owner', ?, ? from workspaces where id = ?",
      )
      .bind(identityId, timestamp, timestamp, workspaceId),
    // Also set for an identity that already had a membership, so that losing it
    // later does not bring a new workspace.
    db
      .prepare(
        "update identity_signups set provisioned_at = ? where identity_id = ? and provisioned_at is null",
      )
      .bind(timestamp, identityId),
  ]);
}
