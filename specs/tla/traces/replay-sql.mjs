/**
 * Replays the delivery and login statements against SQLite and writes the
 * traces under this directory.
 *
 * The SQL text is the statements in apps/cloudflare/src/index.ts and
 * apps/cloudflare/src/auth.ts. Scheduling is the counterexample everystate
 * produced: the awaits between those statements are where the other
 * request runs. This is not a live Worker log. Hosted D1 is not started.
 */
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

function open() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE deliveries (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts_count INTEGER NOT NULL DEFAULT 0,
      first_attempt_at TEXT,
      lease_expires_at TEXT,
      completed_at TEXT,
      quarantined_at TEXT,
      updated_at TEXT,
      safe_reason TEXT,
      correlation_id TEXT NOT NULL DEFAULT 'correlation-1'
    );
    CREATE TABLE delivery_dlq (
      delivery_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      safe_reason TEXT NOT NULL,
      correlation_id TEXT NOT NULL,
      attempts_count INTEGER NOT NULL,
      quarantined_at TEXT NOT NULL,
      retain_until TEXT NOT NULL
    );
    CREATE TABLE delivery_usage_records (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, idempotency_key)
    );
    CREATE TABLE identity_login_attempts (
      identity_id TEXT PRIMARY KEY,
      failed_count INTEGER NOT NULL,
      first_failed_at TEXT,
      locked_until TEXT
    );
  `);
  return db;
}

function changes(db) {
  return db.prepare("SELECT changes() AS n").get().n;
}

function writeTrace(name, lines) {
  const path = join(dir, name);
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return path;
}

function deliverySnapshot(db, phase, suspended, extra) {
  const row = db
    .prepare("SELECT status, lease_expires_at FROM deliveries WHERE id = 'delivery-1'")
    .get();
  const dlq = db.prepare("SELECT count(*) AS n FROM delivery_dlq").get().n;
  const usage = db.prepare("SELECT count(*) AS n FROM delivery_usage_records").get().n;
  return {
    status: row.status,
    owner: row.status === "processing" && row.lease_expires_at ? "w1" : "none",
    phase: { w1: phase },
    suspended,
    extra,
    dlq: dlq > 0,
    usage,
  };
}

function observe(lines, action, params, state) {
  const entry = { action, state };
  if (params) entry.params = params;
  lines.push(entry);
}

/**
 * Schedule from the Delivery counterexample.
 * Returns the trace lines and the row the code's completion UPDATE left behind.
 */
function replayDelivery(fenceCommit) {
  const db = open();
  db.prepare(
    `INSERT INTO deliveries
       (id, workspace_id, installation_id, status, attempts_count, updated_at)
     VALUES ('delivery-1', 'workspace-1', 'installation-1', 'queued', 0, 't0')`,
  ).run();

  let phase = "idle";
  let suspended = false;
  let extra = "none";
  const lines = [];
  const snap = () => deliverySnapshot(db, phase, suspended, extra);
  lines.push({ state: snap() });

  extra = "queued";
  observe(lines, "PublishDuplicate", undefined, snap());

  phase = "checked";
  observe(lines, "ObserveActive", { w: "w1" }, snap());

  suspended = true;
  observe(lines, "Suspend", undefined, snap());

  db.prepare(
    `UPDATE deliveries
        SET status = 'processing',
            attempts_count = attempts_count + 1,
            first_attempt_at = coalesce(first_attempt_at, ?),
            lease_expires_at = ?,
            updated_at = ?
      WHERE id = ?
        AND workspace_id = ?
        AND installation_id = ?
        AND attempts_count = ?
        AND (status IN ('accepted','queued','retrying')
             OR (status = 'processing' AND lease_expires_at <= ?))`,
  ).run("t1", "t1-lease", "t1", "delivery-1", "workspace-1", "installation-1", 0, "t1");
  if (changes(db) !== 1) throw new Error("claim did not match the queued row");
  phase = "claimed";
  observe(lines, "Claim", { w: "w1" }, snap());

  const quarantined = db
    .prepare(
      `UPDATE deliveries
        SET status = 'quarantined',
            safe_reason = ?,
            quarantined_at = ?,
            updated_at = ?,
            lease_expires_at = NULL
      WHERE id = ?
        AND workspace_id = ?
        AND status NOT IN ('completed','quarantined','rejected')`,
    )
    .run("workspace_suspended", "t2", "t2", "delivery-1", "workspace-1");
  if (changes(db) !== 1) throw new Error("quarantine did not match the processing row");
  void quarantined;
  db.prepare(
    `INSERT INTO delivery_dlq
       (delivery_id, workspace_id, safe_reason, correlation_id, attempts_count, quarantined_at, retain_until)
     SELECT id, workspace_id, ?, correlation_id, attempts_count, ?, ?
       FROM deliveries
      WHERE id = ? AND workspace_id = ? AND status = 'quarantined' AND safe_reason = ?
     ON CONFLICT(delivery_id) DO NOTHING`,
  ).run(
    "workspace_suspended",
    "t2",
    "t2-retain",
    "delivery-1",
    "workspace-1",
    "workspace_suspended",
  );
  extra = "done";
  observe(lines, "QuarantineDuplicate", undefined, snap());

  phase = "ready";
  observe(lines, "PassHead", { w: "w1" }, snap());

  const commitSql = fenceCommit
    ? `UPDATE deliveries
          SET status = 'completed', completed_at = ?, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND workspace_id = ? AND status = 'processing'`
    : `UPDATE deliveries
          SET status = 'completed', completed_at = ?, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND workspace_id = ?`;
  db.prepare(commitSql).run("t3", "t3", "delivery-1", "workspace-1");
  const commitChanges = changes(db);
  if (commitChanges === 1) {
    db.prepare(
      `INSERT INTO delivery_usage_records
         (id, workspace_id, delivery_id, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, idempotency_key) DO NOTHING`,
    ).run("usage-1", "workspace-1", "delivery-1", "delivery:workspace-1:delivery-1", "t3");
  }
  phase = "idle";
  observe(lines, "Commit", { w: "w1" }, snap());
  return { lines, commitChanges, final: snap() };
}

/**
 * Two failed sign-ins. threshold is the model bound (production
 * MAX_FAILED_ATTEMPTS is 8). absolute=true runs the code's upsert.
 *
 * absolute=false increments in SQL so the trace can be told apart from
 * the lost update. Its CASE ... ELSE NULL is not a production fix: on a
 * row that is already locked it would clear locked_until, and it does
 * not implement the one-hour window in nextFailureState. This schedule
 * starts from an empty table, so that clause never clears a prior lock.
 */
function replayLogin(absolute, threshold) {
  const db = open();
  const identity = "identity-1";
  const probes = ["p1", "p2"];
  const seen = { p1: 0, p2: 0 };
  const busy = { p1: false, p2: false };
  const done = { p1: false, p2: false };
  let actual = 0;

  const read = () => {
    const row = db
      .prepare(
        "SELECT failed_count, locked_until FROM identity_login_attempts WHERE identity_id = ?",
      )
      .get(identity);
    return {
      stored: row ? row.failed_count : 0,
      locked: Boolean(row?.locked_until),
    };
  };
  const snap = () => ({
    ...read(),
    actual,
    busy: { ...busy },
    done: { ...done },
    seen: { ...seen },
  });
  const lines = [{ state: snap() }];

  const snapshots = {};
  for (const probe of probes) {
    const current = read();
    snapshots[probe] = current.stored;
    seen[probe] = current.stored;
    busy[probe] = true;
    lines.push({ action: "Start", params: { p: probe }, state: snap() });
  }

  for (const probe of probes) {
    if (absolute) {
      const next = snapshots[probe] + 1;
      const lockedUntil = next >= threshold ? "t-lock" : null;
      db.prepare(
        `INSERT INTO identity_login_attempts
           (identity_id, failed_count, first_failed_at, locked_until)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(identity_id) DO UPDATE SET
           failed_count = excluded.failed_count,
           first_failed_at = excluded.first_failed_at,
           locked_until = excluded.locked_until`,
      ).run(identity, next, "t0", lockedUntil);
    } else {
      db.prepare(
        `INSERT INTO identity_login_attempts
           (identity_id, failed_count, first_failed_at, locked_until)
         VALUES (?, 1, ?, NULL)
         ON CONFLICT(identity_id) DO UPDATE SET
           failed_count = identity_login_attempts.failed_count + 1,
           first_failed_at = excluded.first_failed_at,
           locked_until = CASE
             WHEN identity_login_attempts.failed_count + 1 >= ? THEN ?
             ELSE identity_login_attempts.locked_until END`,
      ).run(identity, "t0", threshold, "t-lock");
    }
    actual += 1;
    busy[probe] = false;
    done[probe] = true;
    lines.push({ action: "Finish", params: { p: probe }, state: snap() });
  }
  return { lines, final: snap() };
}

const code = replayDelivery(false);
const fenced = replayDelivery(true);
if (
  code.commitChanges !== 1 ||
  code.final.status !== "completed" ||
  !code.final.dlq ||
  code.final.usage !== 1
) {
  throw new Error(`code SQL did not resurrect the delivery: ${JSON.stringify(code.final)}`);
}
if (
  fenced.commitChanges !== 0 ||
  fenced.final.status !== "quarantined" ||
  fenced.final.usage !== 0
) {
  throw new Error(`fenced SQL did not keep the quarantine: ${JSON.stringify(fenced.final)}`);
}

const lost = replayLogin(true, 2);
const atomic = replayLogin(false, 2);
if (lost.final.stored !== 1 || lost.final.actual !== 2 || lost.final.locked) {
  throw new Error(`absolute upsert did not lose a failure: ${JSON.stringify(lost.final)}`);
}
if (atomic.final.stored !== 2 || !atomic.final.locked) {
  throw new Error(`increment upsert did not lock: ${JSON.stringify(atomic.final)}`);
}

writeTrace("delivery-code.jsonl", code.lines);
writeTrace("delivery-fenced.jsonl", fenced.lines);
writeTrace("login-code.jsonl", lost.lines);
writeTrace("login-atomic.jsonl", atomic.lines);

console.log(
  JSON.stringify(
    {
      deliveryCode: { commitChanges: code.commitChanges, ...code.final },
      deliveryFenced: { commitChanges: fenced.commitChanges, ...fenced.final },
      loginCode: lost.final,
      loginAtomic: atomic.final,
    },
    null,
    2,
  ),
);
