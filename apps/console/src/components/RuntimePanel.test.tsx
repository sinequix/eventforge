import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { RuntimePanel } from "./RuntimePanel";

afterEach(() => vi.unstubAllGlobals());

it.each([409, 503])(
  "reads a %s from the relay as unavailable, not as a failure",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response('{"error":"No relay here."}', { status })),
    );
    await expect(api.relay()).resolves.toEqual({ state: "unavailable", error: "No relay here." });
  },
);

it("shows both statuses and leaves out what the relay did not report", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <RuntimePanel
        health={{
          data: { ok: true, runtime: "local", runner: "demo", storeMode: "memory" },
          loading: false,
        }}
        relay={{ data: { state: "stopped" }, loading: false }}
      />,
    ),
  );
  expect(container.textContent).toContain("Runtimelocal");
  expect(container.textContent).toContain("Statestopped");
  expect(container.textContent).not.toContain("Public URL");
  act(() => root.unmount());
});
