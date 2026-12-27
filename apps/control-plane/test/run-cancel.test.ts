import { afterEach, describe, expect, it, vi } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../src/app.js";
import type { AgentRunner } from "../src/runner.js";

/** Never settles, so only a cancel can free its slot. */
const stuck: AgentRunner = { investigate: () => new Promise(() => undefined) };

describe("POST /agent-runs/:id/cancel", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("cancels a running and a queued run and frees the slot", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_CONCURRENCY", "1");
    const store = new EventForgeStore();
    const app = await createApp({ store, runner: stuck, persistAudit: false, notifier: null });
    const demo = () => app.inject({ method: "POST", url: "/events/demo", payload: {} });
    void demo();
    await vi.waitFor(() => expect(store.runs()[0]?.status).toBe("running"));
    const running = store.runs()[0]!;
    await new Promise((resolve) => setTimeout(resolve, 2));
    void demo();
    await vi.waitFor(() => expect(store.runs()).toHaveLength(2));
    const queued = store.runs().find((run) => run.id !== running.id)!;
    expect(queued.status).toBe("queued");

    for (const run of [queued, running]) {
      const response = await app.inject({
        method: "POST",
        url: `/agent-runs/${run.id}/cancel`,
        payload: { reason: "not needed" },
      });
      expect(response.json()).toMatchObject({
        status: "failed",
        summary: "Cancelled: not needed",
        cancelledBy: "local-owner",
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
    void demo();
    await vi.waitFor(() =>
      expect(store.runs().filter((run) => run.status === "running")).toHaveLength(1),
    );
    expect(store.actions()).toEqual([]);
    await app.close();
  });
});
