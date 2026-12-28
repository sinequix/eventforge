// The second factor: one authenticator app per identity, ten recovery codes, and a
// proof kept per session. Sign-in does not ask for it; privileged actions do.

import { type AuthEnv, type AuthenticatedCaller, RECENT_SIGN_IN_MS } from "./auth.js";
import { decryptSecret, encryptSecret, sha256 } from "./crypto.js";
import { BASE32, generateTotpSecret, matchTotpStep, otpauthUrl } from "./totp.js";

/** How long a code vouches for a session. */
export const MFA_RECENT_MS = 15 * 60_000;
/** How far ahead of this clock a stored proof may be. */
const CLOCK_SKEW_MS = 60_000;
export const MFA_MAX_ATTEMPTS = 5;
export const MFA_WINDOW_MS = 15 * 60_000;
export const RECOVERY_CODE_COUNT = 10;

const owner = (identityId: string) => `totp:${identityId}`;

type TotpRow = {
  encrypted_secret: string;
  nonce: string;
  confirmed_at: string | null;
  last_step: number;
};

function totpRow(db: D1Database, identityId: string): Promise<TotpRow | null> {
  return db
    .prepare(
      "select encrypted_secret, nonce, confirmed_at, last_step from identity_totp where identity_id = ?",
    )
    .bind(identityId)
    .first<TotpRow>();
}

export async function mfaState(
  env: AuthEnv,
  caller: AuthenticatedCaller,
): Promise<{ enrolled: boolean; verifiedAt?: string; recoveryCodesLeft: number }> {
  const identityId = caller.identity.id;
  const row = await totpRow(env.CONTROL_DB, identityId);
  if (!row?.confirmed_at) return { enrolled: false, recoveryCodesLeft: 0 };
  const proof = await env.CONTROL_DB.prepare(
    "select verified_at from session_mfa where session_hash = ? and identity_id = ?",
  )
    .bind(await sha256(caller.session.id), identityId)
    .first<{ verified_at: string }>();
  const codes = await env.CONTROL_DB.prepare(
    "select count(*) as count from recovery_codes where identity_id = ? and consumed_at is null",
  )
    .bind(identityId)
    .first<{ count: number }>();
  const verified = proof ? Date.parse(proof.verified_at) : Number.NaN;
  // An unreadable or future date is no proof.
  const usable = Number.isFinite(verified) && verified <= Date.now() + CLOCK_SKEW_MS;
  return {
    enrolled: true,
    ...(usable ? { verifiedAt: proof!.verified_at } : {}),
    recoveryCodesLeft: Number(codes?.count ?? 0),
  };
}

export async function requireRecentMfa(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: "MFA_ENROLLMENT_REQUIRED" | "MFA_REQUIRED" }> {
  const row = await totpRow(env.CONTROL_DB, caller.identity.id);
  if (!row?.confirmed_at) return { ok: false, code: "MFA_ENROLLMENT_REQUIRED" };
  const proof = await env.CONTROL_DB.prepare(
    "select verified_at from session_mfa where session_hash = ? and identity_id = ?",
  )
    .bind(await sha256(caller.session.id), caller.identity.id)
    .first<{ verified_at: string }>();
  const age = proof ? now.getTime() - Date.parse(proof.verified_at) : Number.NaN;
  // Written this way round so an unreadable date is refused.
  return age <= MFA_RECENT_MS && age >= -CLOCK_SKEW_MS
    ? { ok: true }
    : { ok: false, code: "MFA_REQUIRED" };
}

export type MfaSetup =
  | { ok: true; secret: string; otpauthUrl: string }
  | { ok: false; reason: "recent_sign_in_required" | "already_enrolled" | "unavailable" };

/** Starts, or restarts, enrolment. Nothing is enforced until a code confirms it. */
export async function setupMfa(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  now = new Date(),
): Promise<MfaSetup> {
  const age = now.getTime() - Date.parse(caller.session.createdAt);
  if (!(age < RECENT_SIGN_IN_MS)) return { ok: false, reason: "recent_sign_in_required" };
  if (!env.PAYLOAD_MASTER_KEY) return { ok: false, reason: "unavailable" };

  const secret = generateTotpSecret();
  const sealed = await encryptSecret(secret, env.PAYLOAD_MASTER_KEY, owner(caller.identity.id));
  // A confirmed secret is never replaced here. The failure count is left alone, so
  // starting again does not buy more guesses.
  const stored = await env.CONTROL_DB.prepare(
    `insert into identity_totp (identity_id, encrypted_secret, nonce, created_at) values (?, ?, ?, ?)
     on conflict(identity_id) do update set
       encrypted_secret = excluded.encrypted_secret, nonce = excluded.nonce,
       last_step = 0, created_at = excluded.created_at
     where confirmed_at is null`,
  )
    .bind(caller.identity.id, sealed.ciphertext, sealed.nonce, now.toISOString())
    .run();
  if (Number(stored.meta.changes ?? 0) === 0) return { ok: false, reason: "already_enrolled" };
  return { ok: true, secret, otpauthUrl: otpauthUrl(secret, caller.identity.normalizedEmail) };
}

/**
 * Takes one attempt from the budget before a code is checked, in one statement, so
 * codes sent together cannot all be tried. A right code resets the count.
 */
async function reserveMfaAttempt(db: D1Database, identityId: string, now: number) {
  const windowStart = new Date(now - MFA_WINDOW_MS).toISOString();
  const reserved = await db
    .prepare(
      `update identity_totp set
         failed_count = case when julianday(first_failed_at) > julianday(?)
           then failed_count + 1 else 1 end,
         first_failed_at = case when julianday(first_failed_at) > julianday(?)
           then first_failed_at else ? end
       where identity_id = ? and (first_failed_at is null
         or julianday(first_failed_at) <= julianday(?) or failed_count < ?)`,
    )
    .bind(
      windowStart,
      windowStart,
      new Date(now).toISOString(),
      identityId,
      windowStart,
      MFA_MAX_ATTEMPTS,
    )
    .run();
  return Number(reserved.meta.changes ?? 0) > 0;
}

/** Sixty random bits, grouped for reading. Too long to pass for a 6-digit code. */
function recoveryCode(): string {
  const characters = Array.from(
    crypto.getRandomValues(new Uint8Array(12)),
    // 256 is a multiple of 32, so every character is equally likely.
    (byte) => BASE32[byte % 32],
  ).join("");
  return characters.match(/.{4}/g)!.join("-");
}

const normalizeRecoveryCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, "");
const recoveryHash = (salt: string, code: string) =>
  sha256(`${salt}:${normalizeRecoveryCode(code)}`);

export type MfaConfirm =
  | { ok: true; recoveryCodes: string[]; verifiedAt: string }
  | {
      ok: false;
      reason: "invalid_code" | "rate_limited" | "not_set_up" | "already_enrolled" | "unavailable";
    };

export async function confirmMfa(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  code: string,
  now = new Date(),
): Promise<MfaConfirm> {
  const db = env.CONTROL_DB;
  const identityId = caller.identity.id;
  const row = await totpRow(db, identityId);
  if (!row) return { ok: false, reason: "not_set_up" };
  if (row.confirmed_at) return { ok: false, reason: "already_enrolled" };
  if (!env.PAYLOAD_MASTER_KEY) return { ok: false, reason: "unavailable" };
  if (!(await reserveMfaAttempt(db, identityId, now.getTime())))
    return { ok: false, reason: "rate_limited" };

  const secret = await decryptSecret(
    { ciphertext: row.encrypted_secret, nonce: row.nonce },
    env.PAYLOAD_MASTER_KEY,
    owner(identityId),
  );
  const step = await matchTotpStep(secret, code, now.getTime(), row.last_step);
  if (step === undefined) return { ok: false, reason: "invalid_code" };

  const timestamp = now.toISOString();
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, recoveryCode);
  const hashed = await Promise.all(
    codes.map(async (value) => {
      const salt = crypto.randomUUID();
      return { salt, hash: await recoveryHash(salt, value) };
    }),
  );
  const sessionHash = await sha256(caller.session.id);
  // Every statement holds only while the secret just proven is still the pending
  // one, and the last one ends that, so one confirmation writes and the rest do not.
  const pending =
    "exists (select 1 from identity_totp where identity_id = ? and confirmed_at is null and encrypted_secret = ?)";
  const guard = [identityId, row.encrypted_secret] as const;
  const results = await db.batch([
    db
      .prepare(`delete from recovery_codes where identity_id = ? and ${pending}`)
      .bind(identityId, ...guard),
    db
      .prepare(`delete from session_mfa where identity_id = ? and ${pending}`)
      .bind(identityId, ...guard),
    ...hashed.map(({ salt, hash }) =>
      db
        .prepare(
          `insert into recovery_codes (id, identity_id, salt, hash, created_at) select ?, ?, ?, ?, ? where ${pending}`,
        )
        .bind(crypto.randomUUID(), identityId, salt, hash, timestamp, ...guard),
    ),
    db
      .prepare(
        `insert into session_mfa (session_hash, identity_id, verified_at) select ?, ?, ? where ${pending}
         on conflict(session_hash) do update set verified_at = excluded.verified_at`,
      )
      .bind(sessionHash, identityId, timestamp, ...guard),
    db
      .prepare(
        "update identity_totp set confirmed_at = ?, last_step = ?, failed_count = 0, first_failed_at = null where identity_id = ? and confirmed_at is null and encrypted_secret = ?",
      )
      .bind(timestamp, step, ...guard),
  ]);
  if (Number(results.at(-1)?.meta.changes ?? 0) === 0) return { ok: false, reason: "invalid_code" };
  return { ok: true, recoveryCodes: codes, verifiedAt: timestamp };
}

type Spent =
  | { ok: true; secret: string }
  | {
      ok: false;
      reason: "invalid_code" | "rate_limited" | "not_enrolled" | "unavailable";
    };

/** Uses up one authenticator or recovery code of an enrolled identity. */
async function spendCode(
  env: AuthEnv,
  identityId: string,
  code: string,
  now: Date,
): Promise<Spent> {
  const db = env.CONTROL_DB;
  const row = await totpRow(db, identityId);
  if (!row?.confirmed_at) return { ok: false, reason: "not_enrolled" };
  const fromApp = /^\d{6}$/.test(code);
  // Recovery codes need no key, so they still work if it is missing.
  if (fromApp && !env.PAYLOAD_MASTER_KEY) return { ok: false, reason: "unavailable" };
  if (!(await reserveMfaAttempt(db, identityId, now.getTime())))
    return { ok: false, reason: "rate_limited" };
  const used: Spent = { ok: true, secret: row.encrypted_secret };

  if (fromApp) {
    const secret = await decryptSecret(
      { ciphertext: row.encrypted_secret, nonce: row.nonce },
      env.PAYLOAD_MASTER_KEY!,
      owner(identityId),
    );
    const step = await matchTotpStep(secret, code, now.getTime(), row.last_step);
    if (step === undefined) return { ok: false, reason: "invalid_code" };
    // Conditional on the step, so the same code sent twice is accepted once.
    const claimed = await db
      .prepare(
        "update identity_totp set last_step = ?, failed_count = 0, first_failed_at = null where identity_id = ? and last_step < ? and encrypted_secret = ?",
      )
      .bind(step, identityId, step, row.encrypted_secret)
      .run();
    return Number(claimed.meta.changes ?? 0) === 1 ? used : { ok: false, reason: "invalid_code" };
  }

  const { results } = await db
    .prepare(
      "select id, salt, hash from recovery_codes where identity_id = ? and consumed_at is null",
    )
    .bind(identityId)
    .all<{ id: string; salt: string; hash: string }>();
  for (const stored of results) {
    if ((await recoveryHash(stored.salt, code)) !== stored.hash) continue;
    const claimed = await db
      .prepare("update recovery_codes set consumed_at = ? where id = ? and consumed_at is null")
      .bind(now.toISOString(), stored.id)
      .run();
    if (Number(claimed.meta.changes ?? 0) !== 1) break;
    await db
      .prepare(
        "update identity_totp set failed_count = 0, first_failed_at = null where identity_id = ?",
      )
      .bind(identityId)
      .run();
    return used;
  }
  return { ok: false, reason: "invalid_code" };
}

type SpendFailure = Extract<Spent, { ok: false }>["reason"];

export async function verifyMfa(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  code: string,
  now = new Date(),
): Promise<{ ok: true; verifiedAt: string } | { ok: false; reason: SpendFailure }> {
  const spent = await spendCode(env, caller.identity.id, code, now);
  if (!spent.ok) return spent;
  const verifiedAt = now.toISOString();
  // No proof is written if the factor was removed or replaced meanwhile.
  await env.CONTROL_DB.prepare(
    `insert into session_mfa (session_hash, identity_id, verified_at)
     select ?, identity_id, ? from identity_totp
     where identity_id = ? and confirmed_at is not null and encrypted_secret = ?
     on conflict(session_hash) do update set verified_at = excluded.verified_at`,
  )
    .bind(await sha256(caller.session.id), verifiedAt, caller.identity.id, spent.secret)
    .run();
  return { ok: true, verifiedAt };
}

/** Takes a code in the request itself: an earlier proof or a fresh sign-in is not enough. */
export async function disableMfa(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  code: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; reason: SpendFailure }> {
  const identityId = caller.identity.id;
  const spent = await spendCode(env, identityId, code, now);
  if (!spent.ok) return spent;
  const db = env.CONTROL_DB;
  await db.batch([
    db.prepare("delete from session_mfa where identity_id = ?").bind(identityId),
    db
      .prepare("delete from recovery_codes where identity_id = ? and consumed_at is null")
      .bind(identityId),
    db.prepare("delete from identity_totp where identity_id = ?").bind(identityId),
  ]);
  return { ok: true };
}
