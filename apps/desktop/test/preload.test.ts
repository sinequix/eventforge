import { describe, expect, it, vi } from "vitest";
import { runPreload } from "./preload-sandbox.js";

type Send = (event: unknown, id: unknown) => void;
let open: Send = () => {};

function load(argv: string[] = [], env: Record<string, string> = {}) {
  const exposed: Record<string, Record<string, unknown>> = {};
  runPreload(
    "preload",
    {
      contextBridge: {
        exposeInMainWorld: (name: string, api: Record<string, unknown>) => {
          exposed[name] = api;
        },
      },
      ipcRenderer: {
        invoke: vi.fn(),
        on: (_channel: string, handler: Send) => {
          open = handler;
        },
      },
    },
    { process: { argv, env, platform: "linux" } },
  );
  return exposed.eventforgeDesktop ?? {};
}

describe("preload bridge", () => {
  it("does not expose the API token to the renderer", () => {
    const bridge = load([], { EVENTFORGE_API_TOKEN: "sentinel-api-token-0123456789" });
    expect(Object.keys(bridge).sort()).toEqual([
      "controlPlaneUrl",
      "localDaemonUrl",
      "onOpenProposal",
      "platform",
      "request",
    ]);
    expect(JSON.stringify(bridge)).not.toContain("sentinel");
    expect(bridge.localDaemonUrl).toBe("http://127.0.0.1:4311");
  });

  it("takes the control plane address from the main process", () => {
    const bridge = load(["--eventforge-control-plane=https://plane.example"], {
      EVENTFORGE_API_URL: "https://other.example",
    });
    expect(bridge.controlPlaneUrl).toBe("https://plane.example");
  });

  it("hands the listener only a valid proposal id, even one sent before it subscribed", () => {
    const bridge = load();
    const subscribe = bridge.onOpenProposal as (next: (id: string) => void) => () => void;
    const first = "00000000-0000-4000-8000-000000000001";
    const second = "00000000-0000-4000-8000-000000000002";
    open({ sender: "secret" }, first);
    const listener = vi.fn();
    const remove = subscribe(listener);
    open({}, "javascript:alert(1)");
    open({}, { id: second });
    open({}, second);
    expect(listener.mock.calls).toEqual([[first], [second]]);
    remove();
    open({}, first);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("gives no daemon address when the daemon is not running", () => {
    expect(load(["--eventforge-no-local-daemon"]).localDaemonUrl).toBe("");
  });
});
