// Invariant: a queue consumer may finish a delivery only while it still owns the
// attempt it claimed and the delivery is not terminal. Otherwise it writes no
// status, outcome or billable usage. Storage reads are the await points where
// another actor can change the row, so the tests act from inside them.
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { sqliteD1 } from "./sqlite-d1.js";

const body = {
  deliveryId: "delivery-1",
  workspaceId: "workspace-1",
  installationId: "installation-1",
  provider: "custom",
  correlationId: "correlation-1",
};
const payload = { customMetadata: { checksum: "checksum", nonce: "nonce" } };

function setup() {
  const db = sqliteD1("events");
  const created = new Date().toISOString();
  db.sqlite
    .prepare(
      "insert into deliveries (id,workspace_id,installation_id,provider,provider_delivery_id,payload_ref,payload_checksum,status,correlation_id,created_at,updated_at) values (?,?,?,?,'provider-1','ref','checksum','queued',?,?,?)",
    )
    .run(
      body.deliveryId,
      body.workspaceId,
      body.installationId,
      body.provider,
      body.correlationId,
      created,
      created,
    );
  const installation = { status: "active" };
  const control = {
    prepare: () => ({
      bind() {
        return this;
      },
      first: async () => ({
        id: body.installationId,
        workspace_id: body.workspaceId,
        status: installation.status,
      }),
    }),
  };
  const consume = async (head: () => Promise<unknown>) => {
    const message = { body, ack: vi.fn(), retry: vi.fn() };
    await worker.queue!(
      { messages: [message] } as unknown as MessageBatch<typeof body>,
      { CONTROL_DB: control, EVENTS_DB: db, PAYLOADS: { head } } as unknown as Env,
    );
    return message;
  };
  const state = () => ({
    ...(db.sqlite.prepare("select status from deliveries").get() as { status: string }),
    ...(db.sqlite
      .prepare(
        "select (select count(*) from delivery_outcomes) as outcomes, (select count(*) from delivery_usage_records) as usage, (select count(*) from delivery_dlq) as dlq",
      )
      .get() as { outcomes: number; usage: number; dlq: number }),
  });
  // A second message for the same delivery, arriving once the workspace is off.
  const quarantineElsewhere = async () => {
    installation.status = "suspended";
    await consume(async () => payload);
  };
  return { db, consume, state, quarantineElsewhere };
}

describe("delivery completion fence", () => {
  it("completes and bills once while the consumer owns the attempt", async () => {
    const { consume, state } = setup();
    const message = await consume(async () => payload);

    expect(state()).toEqual({ status: "completed", outcomes: 1, usage: 1, dlq: 0 });
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it("leaves a delivery quarantined in the meantime unbilled", async () => {
    const { consume, state, quarantineElsewhere } = setup();
    const message = await consume(async () => {
      await quarantineElsewhere();
      return payload;
    });

    expect(state()).toEqual({ status: "quarantined", outcomes: 0, usage: 0, dlq: 1 });
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it("writes nothing once another consumer has claimed a later attempt", async () => {
    const { db, consume, state } = setup();
    const message = await consume(async () => {
      db.sqlite.exec(
        "update deliveries set attempts_count = attempts_count + 1, lease_expires_at = '2099-01-01T00:00:00.000Z'",
      );
      return payload;
    });

    expect(state()).toEqual({ status: "processing", outcomes: 0, usage: 0, dlq: 0 });
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it("does not put a quarantined delivery back into retry", async () => {
    const { consume, state, quarantineElsewhere } = setup();
    const message = await consume(async () => {
      await quarantineElsewhere();
      throw new Error("upstream_unavailable");
    });

    expect(state().status).toBe("quarantined");
    expect(message.retry).not.toHaveBeenCalled();
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it("does not quarantine a delivery another consumer now owns", async () => {
    const { db, consume, state } = setup();
    await consume(async () => {
      db.sqlite.exec("update deliveries set attempts_count = attempts_count + 1");
      return null; // payload_unavailable
    });

    expect(state()).toEqual({ status: "processing", outcomes: 0, usage: 0, dlq: 0 });
  });
});
