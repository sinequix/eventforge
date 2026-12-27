import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const pending = vi.hoisted(() => () => new Promise<never>(() => undefined));
vi.mock("./api", () => ({
  api: {
    events: pending,
    actions: pending,
    runs: pending,
    audit: pending,
    workflows: pending,
    health: pending,
    relay: pending,
    connectors: pending,
    forges: pending,
  },
}));

import { useDashboard } from "./use-dashboard";

describe("refresh button state", () => {
  it("is busy only for a refresh the user asked for", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    let dashboard!: ReturnType<typeof useDashboard>;
    function Probe() {
      dashboard = useDashboard();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    act(() => void dashboard.refresh());
    expect(dashboard.refreshing).toBe(false);
    act(() => void dashboard.refreshOnRequest());
    expect(dashboard.refreshing).toBe(true);
    act(() => root.unmount());
  });
});
