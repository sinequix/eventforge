import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../src/app.js";

describe("deferred startup", () => {
  it("leaves stored state alone until it is started", async () => {
    const store = new EventForgeStore();
    const run = store.addRun({
      id: randomUUID(),
      workflowId: randomUUID(),
      eventId: randomUUID(),
      status: "running",
      memoryIds: [],
      startedAt: new Date().toISOString(),
    });
    const changes: string[] = [];
    store.subscribeChanges((change) => changes.push(change.collection));

    const blocked = await createApp({ store, persistAudit: false, deferStartup: true });
    expect((await blocked.inject({ method: "GET", url: "/runs" })).statusCode).toBe(503);
    await blocked.close();
    expect(changes).toEqual([]);
    expect(store.runs()[0]).toMatchObject({ id: run.id, status: "running" });

    const app = await createApp({ store, persistAudit: false, deferStartup: true });
    app.startEventForge();
    expect(store.runs()[0]).toMatchObject({ status: "failed" });
    expect(store.workflows().length).toBeGreaterThan(0);
    await app.close();
  });
});
