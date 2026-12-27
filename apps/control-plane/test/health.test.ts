import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";

const status = {
  mode: "cloudflare" as const,
  host: "state.internal.example",
  pending: 3,
  lastError: "HTTP 503",
};

describe("GET /health", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives store details only to direct loopback or authenticated callers", async () => {
    vi.stubEnv("EVENTFORGE_API_TOKEN", "local-token");
    const app = await createApp({ persistAudit: false, stateStatus: () => status });
    const health = async (headers: Record<string, string>) =>
      (await app.inject({ method: "GET", url: "/health", headers })).json();

    expect((await health({ host: "127.0.0.1:4310" })).store).toEqual(status);
    const relayed: Array<Record<string, string>> = [
      { host: "calm-river.trycloudflare.com" },
      { host: "127.0.0.1:4310", "cf-connecting-ip": "203.0.113.7" },
    ];
    for (const headers of relayed) {
      const body = await health(headers);
      expect(body).toMatchObject({ ok: true, service: "eventforge-control-plane" });
      expect(body.store).toEqual({ mode: "cloudflare" });
    }
    expect(
      (
        await health({
          host: "calm-river.trycloudflare.com",
          authorization: "Bearer local-token",
        })
      ).store,
    ).toEqual(status);
    await app.close();
  });
});
