// Scheduled retention cleanup. What sign-up and its limits leave behind is always
// removed. Everything else is off unless RETENTION_CLEANUP is exactly `delete`; `report`
// counts and logs all of it and deletes nothing. Every delete is by age, in a small batch.
//
// Waitlist `ip_hash` is left alone: no retention period is defined for it.

import { RECENT_SIGN_IN_MS } from "./auth.js";
import { SESSION_TTL_MS, sessionAuthorityFor } from "./session-authority.js";

export type RetentionMode = "report" | "delete";

const DAY_MS = 24 * 60 * 60_000;
/** Second-factor proofs removed per run. */
export const PROOF_BATCH = 100;
/** Sign-up attempts removed per run. */
export const ATTEMPT_BATCH = 500;
/** Attempts are only counted over a day, so two days leaves a margin. */
const ATTEMPT_KEPT_MS = 2 * DAY_MS;
/** Never-confirmed sign-ups removed per run. */
export const SIGNUP_BATCH = 25;
/** How long a sign-up may wait for its link to be confirmed. */
const UNCONFIRMED_KEPT_MS = 7 * DAY_MS;

/** Sign-in links removed per run. */
export const LINK_BATCH = 100;
/** Failed deliveries removed per run. */
export const DELIVERY_BATCH = 25;
/** Identities whose sessions are looked at per run; each one is a subrequest. */
export const IDENTITY_SLICE = 25;
/** Sessions examined per identity per run. */
export const SESSION_BATCH = 100;
const CRON_INTERVAL_MS = 5 * 60_000;

/** Anything missing or unrecognised means off. */
export function retentionMode(env: Env): RetentionMode | undefined {
  const value = (env as unknown as Record<string, unknown>).RETENTION_CLEANUP;
  return value === "report" || value === "delete" ? value : undefined;
}

type Result = { count: number } & Record<string, unknown>;

/**
 * A sign-in link is kept past its expiry (15 minutes) for as long as a session it
 * opened may use it as proof to replace a forgotten password.
 */
async function signInLinks(env: Env, mode: RetentionMode, now: string): Promise<Result> {
  const cutoff = new Date(Date.parse(now) - RECENT_SIGN_IN_MS).toISOString();
  if (mode === "report") {
    const row = await env.CONTROL_DB.prepare(
      "select count(*) as count from email_challenges where expires_at <= ?",
    )
      .bind(cutoff)
      .first<{ count: number }>();
    return { count: Number(row?.count ?? 0) };
  }
  const deleted = await env.CONTROL_DB.prepare(
    "delete from email_challenges where id in (select id from email_challenges where expires_at <= ? order by expires_at limit ?)",
  )
    .bind(cutoff, LINK_BATCH)
    .run();
  return { count: Number(deleted.meta.changes ?? 0) };
}

type SessionStub = { purgeExpired(limit: number, remove: boolean): Promise<number> };

/**
 * Sessions live in one object per identity, so each run visits one slice of the
 * identities that have signed in. The slice follows the scheduled time, which
 * needs no stored cursor. Counts cover that slice only.
 */
async function sessions(env: Env, mode: RetentionMode, scheduledTime: number): Promise<Result> {
  const total = Number(
    (
      await env.CONTROL_DB.prepare(
        "select count(*) as count from identities where verified_at is not null",
      )
        .bind()
        .first<{ count: number }>()
    )?.count ?? 0,
  );
  const slices = Math.ceil(total / IDENTITY_SLICE);
  if (slices === 0) return { count: 0, identitiesChecked: 0, identitiesTotal: 0, failed: 0 };
  const slice = Math.floor(scheduledTime / CRON_INTERVAL_MS) % slices;
  const identities = await env.CONTROL_DB.prepare(
    "select id from identities where verified_at is not null order by id limit ? offset ?",
  )
    .bind(IDENTITY_SLICE, slice * IDENTITY_SLICE)
    .all<{ id: string }>();

  let count = 0;
  let failed = 0;
  for (const identity of identities.results) {
    try {
      count += await sessionAuthorityFor<SessionStub>(env, identity.id).purgeExpired(
        SESSION_BATCH,
        mode === "delete",
      );
    } catch {
      failed += 1;
    }
  }
  return { count, identitiesChecked: identities.results.length, identitiesTotal: total, failed };
}

// A delivery with billing rows is left out: those rows are never deleted, and their
// foreign keys would refuse the whole batch.
const EXPIRED_DELIVERIES = `from delivery_dlq q join deliveries d on d.id = q.delivery_id and d.workspace_id = q.workspace_id
  where q.retain_until <= ? and d.status = 'quarantined'
  and not exists (select 1 from delivery_outcomes o where o.delivery_id = d.id)
  and not exists (select 1 from delivery_usage_records u where u.delivery_id = d.id)`;

/** True while the delivery is quarantined and its dead-letter record has expired. */
const STILL_EXPIRED =
  "exists (select 1 from delivery_dlq q join deliveries d on d.id = q.delivery_id where q.delivery_id = ? and q.retain_until <= ? and d.status = 'quarantined')";

/**
 * A failed delivery is kept until its dead-letter record's `retain_until` (30 days),
 * then removed with its stored payload, attempts and queue intent. Audit rows stay,
 * and one is added for each removal, as the delivery runbook requires.
 */
async function failedDeliveries(env: Env, mode: RetentionMode, cutoff: string): Promise<Result> {
  if (mode === "report") {
    const row = await env.EVENTS_DB.prepare(`select count(*) as count ${EXPIRED_DELIVERIES}`)
      .bind(cutoff)
      .first<{ count: number }>();
    return { count: Number(row?.count ?? 0) };
  }
  const expired = await env.EVENTS_DB.prepare(
    `select d.id as id, d.workspace_id as workspace_id, d.provider_delivery_id as provider_delivery_id, d.payload_ref as payload_ref ${EXPIRED_DELIVERIES} order by q.retain_until limit ?`,
  )
    .bind(cutoff, DELIVERY_BATCH)
    .all<{
      id: string;
      workspace_id: string;
      provider_delivery_id: string;
      payload_ref: string;
    }>();
  const rows = expired.results;
  if (rows.length === 0) return { count: 0 };

  // Payloads go first. If the rows then fail to delete, the next run finds them again;
  // the other order could leave a payload that nothing points to.
  await env.PAYLOADS.delete(rows.map((row) => row.payload_ref));

  const statements = rows.flatMap((row) => [
    env.EVENTS_DB.prepare(
      `insert into audit_entries (id,workspace_id,kind,subject_id,message,created_at) select ?,?,'delivery_expired',?,'Failed delivery removed after its retention period.',? where ${STILL_EXPIRED}`,
    ).bind(crypto.randomUUID(), row.workspace_id, row.id, cutoff, row.id, cutoff),
    // The queue intent would otherwise make a later redelivery fail on its unique key.
    env.EVENTS_DB.prepare(
      `delete from outbox where workspace_id = ? and operation = 'ingest' and idempotency_key = ? and ${STILL_EXPIRED}`,
    ).bind(row.workspace_id, `canary:${row.provider_delivery_id}`, row.id, cutoff),
    env.EVENTS_DB.prepare(
      `delete from delivery_attempts where workspace_id = ? and delivery_id = ? and ${STILL_EXPIRED}`,
    ).bind(row.workspace_id, row.id, row.id, cutoff),
    env.EVENTS_DB.prepare(
      "delete from delivery_dlq where delivery_id = ? and retain_until <= ? and exists (select 1 from deliveries where id = ? and status = 'quarantined')",
    ).bind(row.id, cutoff, row.id),
    env.EVENTS_DB.prepare(
      "delete from deliveries where id = ? and workspace_id = ? and status = 'quarantined' and not exists (select 1 from delivery_dlq where delivery_id = ?)",
    ).bind(row.id, row.workspace_id, row.id),
  ]);
  const results = await env.EVENTS_DB.batch(statements);
  // Every fifth statement removes the delivery itself.
  const count = results.reduce(
    (sum, result, index) => sum + (index % 5 === 4 ? Number(result.meta.changes ?? 0) : 0),
    0,
  );
  return { count };
}

/** Counts, or deletes a batch of, the rows whose `column` is `age` old or older. */
async function aged(
  env: Env,
  mode: RetentionMode,
  now: string,
  { table, column, age, batch }: { table: string; column: string; age: number; batch: number },
): Promise<Result> {
  const cutoff = new Date(Date.parse(now) - age).toISOString();
  if (mode === "report") {
    const row = await env.CONTROL_DB.prepare(
      `select count(*) as count from ${table} where ${column} <= ?`,
    )
      .bind(cutoff)
      .first<{ count: number }>();
    return { count: Number(row?.count ?? 0) };
  }
  const deleted = await env.CONTROL_DB.prepare(
    `delete from ${table} where rowid in (select rowid from ${table} where ${column} <= ? order by ${column} limit ?)`,
  )
    .bind(cutoff, batch)
    .run();
  return { count: Number(deleted.meta.changes ?? 0) };
}

// A sign-up nobody confirmed: no confirmed link, no way in and nothing owned.
const UNCONFIRMED = `from identity_signups s join identities i on i.id = s.identity_id
  where s.created_at <= ? and i.verified_at is null and i.closed_at is null
  and not exists (select 1 from workspace_memberships m where m.identity_id = i.id)
  and not exists (select 1 from identity_passwords p where p.identity_id = i.id)`;

async function unconfirmedSignups(env: Env, mode: RetentionMode, now: string): Promise<Result> {
  const cutoff = new Date(Date.parse(now) - UNCONFIRMED_KEPT_MS).toISOString();
  const db = env.CONTROL_DB;
  if (mode === "report") {
    const row = await db
      .prepare(`select count(*) as count ${UNCONFIRMED}`)
      .bind(cutoff)
      .first<{ count: number }>();
    return { count: Number(row?.count ?? 0) };
  }
  const { results: expired } = await db
    .prepare(`select s.identity_id as id ${UNCONFIRMED} order by s.created_at limit ?`)
    .bind(cutoff, SIGNUP_BATCH)
    .all<{ id: string }>();
  if (expired.length === 0) return { count: 0 };
  // Each statement checks again, in case the link was confirmed meanwhile.
  const still = `exists (select 1 ${UNCONFIRMED} and s.identity_id = ?)`;
  const results = await db.batch(
    expired.flatMap(({ id }) => [
      db
        .prepare(`delete from email_challenges where identity_id = ? and ${still}`)
        .bind(id, cutoff, id),
      db
        .prepare(`delete from identity_login_attempts where identity_id = ? and ${still}`)
        .bind(id, cutoff, id),
      db
        .prepare(`delete from identity_signups where identity_id = ? and ${still}`)
        .bind(id, cutoff, id),
      db
        .prepare(
          `delete from identities where id = ? and verified_at is null and closed_at is null
           and not exists (select 1 from identity_signups s where s.identity_id = identities.id)
           and not exists (select 1 from workspace_memberships m where m.identity_id = identities.id)
           and not exists (select 1 from identity_passwords p where p.identity_id = identities.id)`,
        )
        .bind(id),
    ]),
  );
  // Every fourth statement removes the identity itself.
  const count = results.reduce(
    (sum, result, index) => sum + (index % 4 === 3 ? Number(result.meta.changes ?? 0) : 0),
    0,
  );
  return { count };
}

/**
 * Runs each table on its own and writes one line for it. Never rejects. Without a
 * setting only the tables that open sign-up fills are cleaned: they hold addresses of
 * people who never confirmed them, and must not grow for ever.
 */
export async function runRetention(
  env: Env,
  setting: RetentionMode | undefined,
  scheduledTime: number,
): Promise<void> {
  const cutoff = new Date().toISOString();
  const mode = setting ?? "delete";
  const optional: [string, () => Promise<Result>][] = [
    ["email_challenges", () => signInLinks(env, mode, cutoff)],
    ["sessions", () => sessions(env, mode, scheduledTime)],
    ["deliveries", () => failedDeliveries(env, mode, cutoff)],
  ];
  const tables: [string, () => Promise<Result>][] = [
    ...(setting ? optional : []),
    [
      "session_mfa",
      () =>
        aged(env, mode, cutoff, {
          table: "session_mfa",
          column: "verified_at",
          // A proof older than a session belongs to a session that has ended.
          age: SESSION_TTL_MS,
          batch: PROOF_BATCH,
        }),
    ],
    [
      "signup_attempts",
      () =>
        aged(env, mode, cutoff, {
          table: "signup_attempts",
          column: "created_at",
          age: ATTEMPT_KEPT_MS,
          batch: ATTEMPT_BATCH,
        }),
    ],
    [
      "daily_usage",
      () =>
        aged(env, mode, cutoff, {
          table: "daily_usage",
          column: "day",
          age: ATTEMPT_KEPT_MS,
          batch: ATTEMPT_BATCH,
        }),
    ],
    ["identity_signups", () => unconfirmedSignups(env, mode, cutoff)],
  ];
  for (const [table, run] of tables) {
    try {
      const result = await run();
      // This runs every five minutes, so the part that is always on reports only work done.
      if (!setting && result.count === 0) continue;
      console.log(JSON.stringify({ event: "retention_cleanup", table, mode, cutoff, ...result }));
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown";
      console.error(
        JSON.stringify({ event: "retention_cleanup_failed", table, mode, cutoff, reason }),
      );
    }
  }
}
