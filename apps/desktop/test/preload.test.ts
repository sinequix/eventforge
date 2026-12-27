import { afterEach, describe, expect, it, vi } from "vitest";

const exposed: Record<string, Record<string, unknown>> = {};
vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: Record<string, unknown>) => {
      exposed[name] = api;
    },
  },
  ipcRenderer: { invoke: vi.fn() },
}));

afterEach(() => vi.unstubAllEnvs());

describe("preload bridge", () => {
  it("does not expose the API token to the renderer", async () => {
    vi.stubEnv("EVENTFORGE_API_TOKEN", "sentinel-api-token-0123456789");
    await import("../src/preload.js");
    const bridge = exposed.eventforgeDesktop ?? {};
    expect(Object.keys(bridge).sort()).toEqual([
      "controlPlaneUrl",
      "localDaemonUrl",
      "platform",
      "request",
    ]);
    expect(JSON.stringify(bridge)).not.toContain("sentinel");
  });
});
