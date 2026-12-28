// Retention cleanup: off by default, counting in report mode, and in delete mode
// removing only what has aged out. Runs the real SQL and the real SessionAuthority.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { DELIVERY_BATCH, LINK_BATCH, retentionMode } from "../src/retention.js";
import { authorityObjectName } from "../src/session-authority.js";
import { authorityStorage } from "./session-storage.js";
import { sqliteD1 } from "./sqlite-d1.js";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const at = (offset: number) => new Date(NOW + offset).toISOString();
const IDENTITY = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup() {
  const control = sqliteD1("control");
  const events = sqliteD1("events");
  const storage = authorityStorage();
  const authority = storage.open();
  const send = vi.fn(async () => undefined);
  const deletePayloads = vi.fn(async (_keys: string[]) => undefined);
  const byName = vi.fn((name: string) => {
    if (name !== authorityObjectName(IDENTITY)) throw new Error(`unexpected authority ${name}`);
    return authority;
  });

  control.sqlite.exec(`
    insert into identities (id, normalized_email, verified_at, created_at)
      values ('${IDENTITY}', 'ana@example.com', '${at(-DAY)}', '${at(-DAY)}');
    insert into waitlist_signups (id, email, source, consent_at, ip_hash, created_at)
      values ('w1', 'old@example.com', 'direct', '${at(-900 * DAY)}', 'hash', '${at(-900 * DAY)}');
  `);

  const link = (id: string, expires: number, used: string | null = null) =>
    control.sqlite
      .prepare(
        "insert into email_challenges (id, identity_id, token_hash, expires_at, used_at, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(id, IDENTITY, `hash-${id}`, at(expires), used, at(-DAY));

  const session = (id: string, age: number) =>
    authority.create({
      id,
      requestToken: `token-${id}`,
      membershipVersion: 1,
      createdAt: at(-age),
      lastUsedAt: at(-age),
      userAgentLabel: "desktop",
      ipLabel: "AR",
    });

  /** A delivery, with its outbox row, one attempt and, when quarantined, a dead-letter record. */
  const delivery = (id: string, status: string, retainUntil?: number) => {
    events.sqlite
      .prepare(
        "insert into deliveries (id,workspace_id,installation_id,provider,provider_delivery_id,payload_ref,payload_checksum,status,correlation_id,created_at,updated_at) values (?,'workspace-1','installation-1','custom',?,?,'checksum',?,?,?,?)",
      )
      .run(id, `provider-${id}`, `workspace-1/${id}`, status, `c-${id}`, at(-90 * DAY), at(0));
    events.sqlite
      .prepare(
        "insert into outbox (id,workspace_id,operation,idempotency_key,payload,published_at,created_at) values (?,'workspace-1','ingest',?,'{}',?,?)",
      )
      .run(`o-${id}`, `canary:provider-${id}`, at(-90 * DAY), at(-90 * DAY));
    events.sqlite
      .prepare(
        "insert into delivery_attempts (id,workspace_id,delivery_id,attempt_number,operation,status,started_at) values (?,'workspace-1',?,1,'process','quarantined',?)",
      )
      .run(`a-${id}`, id, at(-90 * DAY));
    if (retainUntil !== undefined)
      events.sqlite
        .prepare(
          "insert into delivery_dlq (delivery_id,workspace_id,safe_reason,correlation_id,attempts_count,quarantined_at,retain_until) values (?,'workspace-1','internal_error',?,1,?,?)",
        )
        .run(id, `c-${id}`, at(-90 * DAY), at(retainUntil));
  };

  const cron = async (setting?: string) => {
    let done: Promise<unknown> = Promise.resolve();
    await worker.scheduled!(
      { scheduledTime: NOW } as ScheduledController,
      {
        CONTROL_DB: control,
        EVENTS_DB: events,
        PAYLOADS: { delete: deletePayloads, head: vi.fn() },
        INGEST_QUEUE: { send },
        IDENTITY_AUTHORITY: { getByName: byName },
        ...(setting === undefined ? {} : { RETENTION_CLEANUP: setting }),
      } as unknown as Env,
      {
        waitUntil: (promise: Promise<unknown>) => {
          done = promise;
        },
      } as unknown as ExecutionContext,
    );
    await done;
  };

  const ids = (db: typeof control, sql: string) =>
    (db.sqlite.prepare(sql).all() as { id: string }[]).map((row) => row.id);
  const snapshot = () => ({
    links: ids(control, "select id from email_challenges order by id"),
    sessions: ids(storage as never, "select id from sessions order by id"),
    waitlist: ids(control, "select id from waitlist_signups"),
    deliveries: ids(events, "select id from deliveries order by id"),
    attempts: ids(events, "select id from delivery_attempts order by id"),
    deadLetters: ids(events, "select delivery_id as id from delivery_dlq order by delivery_id"),
    outbox: ids(events, "select id from outbox order by id"),
  });

  /** One row that should age out in each table, and one of everything that must stay. */
  async function seed() {
    link("expired", -HOUR);
    link("used-expired", -HOUR, at(-HOUR));
    link("valid", 60_000);
    await session("old", 13 * HOUR);
    await session("active", HOUR);
    delivery("expired", "quarantined", -1);
    delivery("kept", "quarantined", DAY);
    delivery("pending", "queued");
  }

  const lines = () =>
    vi
      .mocked(console.log)
      .mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((line) => line.event === "retention_cleanup");

  return {
    control,
    events,
    link,
    delivery,
    seed,
    cron,
    snapshot,
    lines,
    deletePayloads,
    byName,
    send,
  };
}

describe("retention cleanup setting", () => {
  it("is off unless it is exactly report or delete", () => {
    for (const value of [undefined, "", "off", "Delete", "REPORT", "true", " delete", true])
      expect(retentionMode({ RETENTION_CLEANUP: value } as unknown as Env)).toBeUndefined();
    expect(retentionMode({ RETENTION_CLEANUP: "report" } as unknown as Env)).toBe("report");
    expect(retentionMode({ RETENTION_CLEANUP: "delete" } as unknown as Env)).toBe("delete");
  });

  it("touches nothing when off", async () => {
    const { seed, cron, snapshot, lines, deletePayloads, byName } = await setup();
    await seed();
    const before = snapshot();
    for (const setting of [undefined, "off", "Delete", "true"]) await cron(setting);
    expect(snapshot()).toEqual(before);
    expect(lines()).toEqual([]);
    expect(deletePayloads).not.toHaveBeenCalled();
    expect(byName).not.toHaveBeenCalled();
  });
});

describe("retention cleanup", () => {
  it("counts and logs one line per table in report mode, deleting nothing", async () => {
    const { seed, cron, snapshot, lines, deletePayloads } = await setup();
    await seed();
    const before = snapshot();
    await cron("report");
    expect(snapshot()).toEqual(before);
    expect(deletePayloads).not.toHaveBeenCalled();
    expect(lines().map(({ table, count }) => [table, count])).toEqual([
      ["email_challenges", 2],
      ["sessions", 1],
      ["deliveries", 1],
      ["session_mfa", 0],
      ["signup_attempts", 0],
      ["daily_usage", 0],
      ["identity_signups", 0],
    ]);
  });

  it("deletes only what has aged out", async () => {
    const { events, seed, cron, snapshot, deletePayloads } = await setup();
    await seed();
    await cron("delete");
    expect(snapshot()).toEqual({
      links: ["valid"],
      sessions: ["active"],
      waitlist: ["w1"],
      deliveries: ["kept", "pending"],
      attempts: ["a-kept", "a-pending"],
      deadLetters: ["kept"],
      outbox: ["o-kept", "o-pending"],
    });
    expect(deletePayloads).toHaveBeenCalledExactlyOnceWith(["workspace-1/expired"]);
    expect(events.sqlite.prepare("select kind, subject_id from audit_entries").all()).toEqual([
      { kind: "delivery_expired", subject_id: "expired" },
    ]);
  });

  it("keeps a link while a session it opened can still replace a password", async () => {
    const { link, cron, snapshot } = await setup();
    link("just-expired", -1, at(-60_000));
    await cron("delete");
    expect(snapshot().links).toEqual(["just-expired"]);
  });

  it("never removes a delivery that has billing rows", async () => {
    const { events, delivery, cron, snapshot, deletePayloads } = await setup();
    delivery("billed", "quarantined", -1);
    events.sqlite
      .prepare(
        "insert into delivery_usage_records (id,workspace_id,delivery_id,idempotency_key,created_at) values ('u1','workspace-1','billed','k',?)",
      )
      .run(at(-DAY));
    await cron("delete");
    expect(snapshot().deliveries).toEqual(["billed"]);
    expect(deletePayloads).not.toHaveBeenCalled();
  });

  it("works in bounded batches", async () => {
    const { link, delivery, cron, snapshot } = await setup();
    for (let i = 0; i <= LINK_BATCH; i += 1) link(`l${i}`, -HOUR);
    for (let i = 0; i <= DELIVERY_BATCH; i += 1) delivery(`d${i}`, "quarantined", -HOUR);
    await cron("delete");
    expect(snapshot().links).toHaveLength(1);
    expect(snapshot().deliveries).toHaveLength(1);
    await cron("delete");
    expect(snapshot().links).toEqual([]);
    expect(snapshot().deliveries).toEqual([]);
  });

  it("carries on when one table fails, and still publishes the outbox", async () => {
    const { control, events, seed, cron, snapshot, lines, send } = await setup();
    await seed();
    events.sqlite
      .prepare(
        "insert into outbox (id,workspace_id,operation,idempotency_key,payload,created_at) values ('due','workspace-1','ingest','k',?,?)",
      )
      .run(
        JSON.stringify({
          deliveryId: "pending",
          workspaceId: "workspace-1",
          installationId: "installation-1",
          provider: "custom",
          correlationId: "c",
        }),
        at(0),
      );
    control.sqlite.exec("drop table email_challenges");
    control.sqlite.exec("create table email_challenges (id text)");
    await cron("delete");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('"table":"email_challenges"'),
    );
    expect(lines().map(({ table }) => table)).toEqual([
      "sessions",
      "deliveries",
      "session_mfa",
      "signup_attempts",
      "daily_usage",
      "identity_signups",
    ]);
    expect(snapshot().sessions).toEqual(["active"]);
    expect(send).toHaveBeenCalledOnce();
  });
});
