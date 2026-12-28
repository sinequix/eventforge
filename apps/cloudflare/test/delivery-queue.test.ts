// The dormant delivery queue: how often it re-sends, that no attempt is left open,
// and that one bad outbox row does not hold back the others. Runs the real SQL.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { sqliteD1 } from "./sqlite-d1.js";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const at = (offset: number) => new Date(NOW + offset).toISOString();
const payload = { customMetadata: { checksum: "checksum", nonce: "nonce" } };
const message = (deliveryId: string) => ({
  deliveryId,
  workspaceId: "workspace-1",
  installationId: "installation-1",
  provider: "custom",
  correlationId: `correlation-${deliveryId}`,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const db = sqliteD1("events");
  const installation = { status: "active" };
  const control = {
    prepare: () => ({
      bind() {
        return this;
      },
      first: async () => ({
        id: "installation-1",
        workspace_id: "workspace-1",
        status: installation.status,
      }),
      all: async () => ({ results: [] }),
    }),
  };
  const send = vi.fn(async (_body: { deliveryId: string }) => undefined);
  const env = (head: () => Promise<unknown> = async () => payload) =>
    ({
      CONTROL_DB: control,
      EVENTS_DB: db,
      PAYLOADS: { head },
      INGEST_QUEUE: { send },
    }) as unknown as Env;

  const delivery = (id: string, status: string, updated = -60 * MINUTE) =>
    db.sqlite
      .prepare(
        "insert into deliveries (id,workspace_id,installation_id,provider,provider_delivery_id,payload_ref,payload_checksum,status,correlation_id,created_at,updated_at) values (?,'workspace-1','installation-1','custom',?,'ref','checksum',?,?,?,?)",
      )
      .run(id, `provider-${id}`, status, `correlation-${id}`, at(-60 * MINUTE), at(updated));
  const outbox = (id: string, text: string, created: number) =>
    db.sqlite
      .prepare(
        "insert into outbox (id,workspace_id,operation,idempotency_key,payload,created_at) values (?,'workspace-1','ingest',?,?,?)",
      )
      .run(id, id, text, at(created));

  const cron = async () => {
    let done: Promise<unknown> = Promise.resolve();
    await worker.scheduled!({} as ScheduledController, env(), {
      waitUntil: (promise: Promise<unknown>) => {
        done = promise;
      },
    } as unknown as ExecutionContext);
    await done;
  };
  const consume = async (head?: () => Promise<unknown>) => {
    const queued = { body: message("d1"), ack: vi.fn(), retry: vi.fn() };
    await worker.queue!({ messages: [queued] } as never, env(head));
    return queued;
  };
  const rows = (sql: string) => db.sqlite.prepare(sql).all() as Record<string, unknown>[];
  const attempts = () =>
    rows(
      "select attempt_number as n, status, safe_reason as reason, lease_expires_at as lease, finished_at is not null as finished from delivery_attempts order by attempt_number",
    );
  const sent = () => send.mock.calls.map(([body]) => body.deliveryId);
  return { db, installation, send, sent, delivery, outbox, cron, consume, rows, attempts };
}

describe("reconciliation re-sends", () => {
  it("waits 15 minutes before sending a queued delivery again", async () => {
    const { delivery, cron, sent } = setup();
    delivery("d1", "queued");
    for (const minutes of [0, 5, 10]) {
      vi.setSystemTime(NOW + minutes * MINUTE);
      await cron();
    }
    expect(sent()).toEqual(["d1"]);
    vi.setSystemTime(NOW + 15 * MINUTE);
    await cron();
    expect(sent()).toEqual(["d1", "d1"]);
  });

  it("leaves a delivery alone that was queued a moment ago, however old it is", async () => {
    const { delivery, cron, sent } = setup();
    delivery("d1", "queued", -MINUTE);
    await cron();
    expect(sent()).toEqual([]);
  });

  it("recovers a delivery whose re-send failed", async () => {
    const { delivery, cron, send, sent } = setup();
    delivery("d1", "queued");
    send.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(cron()).rejects.toThrow("queue unavailable");
    vi.setSystemTime(NOW + 15 * MINUTE);
    await cron();
    expect(sent()).toEqual(["d1", "d1"]);
  });
});

describe("delivery attempts", () => {
  const closed = (n: number, status: string, reason: string | null) => ({
    n,
    status,
    reason,
    lease: null,
    finished: 1,
  });

  it("closes the attempt when the delivery will be retried", async () => {
    const { delivery, consume, attempts } = setup();
    delivery("d1", "queued");
    const queued = await consume(async () => {
      throw new Error("rate_limited");
    });
    expect(queued.retry).toHaveBeenCalledOnce();
    expect(attempts()).toEqual([closed(1, "failed", "rate_limited")]);
  });

  it("retries after an error nobody classified", async () => {
    const { delivery, consume, rows } = setup();
    delivery("d1", "queued");
    const queued = await consume(async () => {
      throw new Error("D1_ERROR: network connection lost");
    });
    expect(queued.retry).toHaveBeenCalledOnce();
    expect(rows("select status from deliveries")).toEqual([{ status: "retrying" }]);
  });

  it("lets the last attempt finish when a spare message arrives", async () => {
    const { db, delivery, consume, rows } = setup();
    delivery("d1", "queued");
    db.sqlite.exec("update deliveries set attempts_count = 7");
    await consume(async () => {
      await consume();
      return payload;
    });
    expect(rows("select status from deliveries")).toEqual([{ status: "completed" }]);
  });

  it("closes the attempt when the delivery is quarantined", async () => {
    const { delivery, consume, attempts } = setup();
    delivery("d1", "queued");
    await consume(async () => null);
    expect(attempts()).toEqual([closed(1, "quarantined", "payload_unavailable")]);
  });

  it("closes a live attempt when the delivery is quarantined by someone else", async () => {
    const { delivery, consume, installation, attempts } = setup();
    delivery("d1", "queued");
    await consume(async () => {
      installation.status = "suspended";
      await consume();
      return payload;
    });
    expect(attempts()).toEqual([closed(1, "quarantined", "workspace_suspended")]);
  });

  it("closes the abandoned attempt when an expired lease is taken over", async () => {
    const { db, delivery, consume, attempts } = setup();
    delivery("d1", "processing");
    db.sqlite
      .prepare("update deliveries set attempts_count = 1, lease_expires_at = ?")
      .run(at(-MINUTE));
    db.sqlite
      .prepare(
        "insert into delivery_attempts (id,workspace_id,delivery_id,attempt_number,operation,status,lease_expires_at,started_at) values ('a1','workspace-1','d1',1,'process','processing',?,?)",
      )
      .run(at(-MINUTE), at(-2 * MINUTE));
    await consume();
    expect(attempts()).toEqual([closed(1, "failed", "timeout"), closed(2, "completed", null)]);
  });

  it("closes only its own attempt when a later claim has superseded it", async () => {
    const { db, delivery, consume, attempts, rows } = setup();
    delivery("d1", "queued");
    await consume(async () => {
      db.sqlite
        .prepare("update deliveries set attempts_count = 2, lease_expires_at = ?")
        .run(at(MINUTE));
      db.sqlite
        .prepare(
          "insert into delivery_attempts (id,workspace_id,delivery_id,attempt_number,operation,status,lease_expires_at,started_at) values ('a2','workspace-1','d1',2,'process','processing',?,?)",
        )
        .run(at(MINUTE), at(0));
      return payload;
    });
    expect(attempts()).toEqual([
      closed(1, "failed", "timeout"),
      { n: 2, status: "processing", reason: null, lease: at(MINUTE), finished: 0 },
    ]);
    expect(rows("select id from delivery_outcomes")).toEqual([]);
  });
});

describe("an early copy of a message", () => {
  it.each([
    ["before the retry is due", MINUTE, 0],
    ["once it is due", -MINUTE, 1],
  ])("%s", async (_name, due, processed) => {
    const { db, delivery, consume, attempts } = setup();
    delivery("d1", "retrying");
    db.sqlite.prepare("update deliveries set next_retry_at = ?").run(at(due));

    const queued = await consume();

    expect(queued.ack).toHaveBeenCalledOnce();
    expect(queued.retry).not.toHaveBeenCalled();
    expect(attempts()).toHaveLength(processed);
  });
});

describe("outbox publishing", () => {
  it("sets an unreadable row aside and publishes the ones behind it", async () => {
    const { delivery, outbox, cron, sent, rows } = setup();
    delivery("d1", "accepted", -MINUTE);
    outbox("broken", "{not json", -3 * MINUTE);
    outbox("partial", JSON.stringify({ deliveryId: "d0" }), -2 * MINUTE);
    outbox("good", JSON.stringify(message("d1")), -MINUTE);
    await cron();
    await cron();
    expect(sent()).toEqual(["d1"]);
    expect(rows("select id from outbox where published_at is null")).toEqual([]);
    expect(
      rows("select workspace_id, kind, subject_id from audit_entries order by subject_id"),
    ).toEqual([
      { workspace_id: "workspace-1", kind: "outbox_unreadable", subject_id: "broken" },
      { workspace_id: "workspace-1", kind: "outbox_unreadable", subject_id: "partial" },
    ]);
  });

  it("keeps a row whose send failed", async () => {
    const { delivery, outbox, cron, send, rows } = setup();
    delivery("d1", "accepted", -MINUTE);
    outbox("good", JSON.stringify(message("d1")), -MINUTE);
    send.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(cron()).rejects.toThrow("queue unavailable");
    expect(rows("select id from outbox where published_at is null")).toEqual([{ id: "good" }]);
    expect(rows("select id from audit_entries")).toEqual([]);
  });

  it("sends a row once when two publishers overlap", async () => {
    const { delivery, outbox, cron, sent } = setup();
    delivery("d1", "accepted", -MINUTE);
    outbox("good", JSON.stringify(message("d1")), -MINUTE);
    await Promise.all([cron(), cron()]);
    expect(sent()).toEqual(["d1"]);
  });

  it("publishes the rows behind one whose send failed", async () => {
    const { delivery, outbox, cron, send, sent, rows } = setup();
    delivery("d1", "accepted", -MINUTE);
    delivery("d2", "accepted", -MINUTE);
    outbox("first", JSON.stringify(message("d1")), -2 * MINUTE);
    outbox("second", JSON.stringify(message("d2")), -MINUTE);
    send.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(cron()).rejects.toThrow("queue unavailable");
    expect(sent()).toEqual(["d1", "d2"]);
    expect(rows("select id from outbox where published_at is null")).toEqual([{ id: "first" }]);
  });

  it("repairs the other deliveries when one cannot be re-sent", async () => {
    const { delivery, cron, send, sent } = setup();
    delivery("d1", "queued");
    delivery("d2", "queued");
    send.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(cron()).rejects.toThrow("queue unavailable");
    expect(sent()).toHaveLength(2);
  });

  it("writes and sends nothing when there is no work", async () => {
    const { db, cron, sent } = setup();
    const batch = vi.spyOn(db, "batch");
    await cron();
    expect(sent()).toEqual([]);
    expect(batch).not.toHaveBeenCalled();
  });
});
