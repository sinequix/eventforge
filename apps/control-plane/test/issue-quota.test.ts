import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";

describe("agent-run quota", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is not used up by deterministic issue reviews", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_RUNS_PER_HOUR", "1");
    const app = await createApp({ persistAudit: false, notifier: null });
    const emit = (topic: string, payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/events",
        payload: { provider: "github", topic, payload },
      });
    for (const number of [1, 2, 3])
      await emit("issues", {
        action: "opened",
        issue: { number, title: "Flaky test" },
        sender: { login: "someone" },
      });
    const ci = await emit("check_run", { check_run: { conclusion: "failure" } });

    expect(ci.json().runs[0].summary).not.toMatch(/quota/);
    const runs = (await app.inject({ method: "GET", url: "/runs" })).json();
    expect(runs.filter((run: { status: string }) => run.status === "failed")).toHaveLength(0);
    await app.close();
  });
});
