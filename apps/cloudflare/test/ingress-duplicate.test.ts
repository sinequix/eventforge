// Two requests with one delivery id that both get past the lookup. Runs the real SQL.
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { sqliteD1 } from "./sqlite-d1.js";

const SECRET = "canary-test-secret";
const BODY = '{"hello":"world"}';

describe("a concurrent repeated delivery", () => {
  it("answers as a duplicate and keeps only the winner's payload", async () => {
    const db = sqliteD1("events");
    const payloads = new Set<string>();
    const env = {
      ENVIRONMENT: "preview",
      PUBLIC_INGRESS_ENABLED: "true",
      DURABLE_DELIVERY_ENABLED: "true",
      MONITORING_ENABLED: "true",
      CANARY_WEBHOOK_SECRET: SECRET,
      PAYLOAD_MASTER_KEY: Buffer.alloc(32, 1).toString("base64"),
      CONTROL_DB: {
        prepare: () => ({
          bind() {
            return this;
          },
          first: async () => ({
            id: "installation-1",
            workspace_id: "workspace-1",
            status: "active",
          }),
        }),
      },
      EVENTS_DB: db,
      PAYLOADS: {
        put: async (ref: string) => void payloads.add(ref),
        delete: async (ref: string) => void payloads.delete(ref),
      },
      INGEST_QUEUE: { send: vi.fn(async () => undefined) },
    } as unknown as Env;
    const deliver = () =>
      worker.fetch(
        new Request("https://preview.test/webhooks/canary", {
          method: "POST",
          headers: {
            "x-eventforge-signature": createHmac("sha256", SECRET).update(BODY).digest("hex"),
            "x-eventforge-delivery-id": "delivery-1",
            "x-eventforge-installation-key": "key-1",
          },
          body: BODY,
        }),
        env,
        { waitUntil: () => {} } as unknown as ExecutionContext,
      );

    const responses = await Promise.all([deliver(), deliver()]);
    const answers = (await Promise.all(responses.map((response) => response.json()))) as {
      duplicate: boolean;
      eventId: string;
    }[];

    expect(responses.map((response) => response.status)).toEqual([202, 202]);
    expect(answers.map((answer) => answer.duplicate).sort()).toEqual([false, true]);
    expect(answers[0]!.eventId).toBe(answers[1]!.eventId);
    expect([...payloads]).toEqual([`workspace-1/${answers[0]!.eventId}`]);
  });
});
