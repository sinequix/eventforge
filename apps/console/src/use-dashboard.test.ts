import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockApi = vi.hoisted(() => ({
  events: vi.fn(),
  actions: vi.fn(),
  runs: vi.fn(),
  audit: vi.fn(),
  workflows: vi.fn(),
  health: vi.fn(),
  relay: vi.fn(),
  connectors: vi.fn(),
  forges: vi.fn(),
}));

vi.mock("./api", () => ({ api: mockApi }));

import { getConnectionStatus, useDashboard } from "./use-dashboard";

describe("dashboard polling", () => {
  let root: Root;
  let dashboard: ReturnType<typeof useDashboard>;
  let visibility: DocumentVisibilityState;

  function Probe() {
    dashboard = useDashboard(1_000);
    return null;
  }

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  async function show(state: DocumentVisibilityState) {
    visibility = state;
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(0);
  }

  async function mount() {
    act(() => root.render(createElement(Probe)));
    await advance(0);
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    for (const mock of Object.values(mockApi)) mock.mockReset().mockResolvedValue([]);
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("goes offline when everything fails and recovers on its own", async () => {
    await mount();
    for (const mock of Object.values(mockApi)) mock.mockRejectedValue(new Error("down"));
    await advance(1_000);
    expect(dashboard.status).toBe("offline");

    for (const mock of Object.values(mockApi)) mock.mockResolvedValue([]);
    await advance(1_000);
    expect(dashboard.status).toBe("online");
  });

  it("polls workflows and status less often than activity", async () => {
    await mount();
    await advance(5_000);
    expect(mockApi.events).toHaveBeenCalledTimes(6);
    expect(mockApi.health).toHaveBeenCalledTimes(1);
    await advance(25_000);
    expect(mockApi.health).toHaveBeenCalledTimes(2);
  });

  it("does not poll a hidden tab and refreshes when it returns", async () => {
    await mount();
    await show("hidden");
    await advance(5_000);
    expect(mockApi.events).toHaveBeenCalledTimes(1);

    await show("visible");
    expect(mockApi.events).toHaveBeenCalledTimes(2);
    await advance(1_000);
    expect(mockApi.events).toHaveBeenCalledTimes(3);
  });

  it("starts a new fetch after a mutation and ignores the older response", async () => {
    let answerOld: (value: unknown[]) => void = () => {};
    mockApi.forges.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)));
    await mount();
    mockApi.forges.mockResolvedValue([{ id: "new" }]);

    await act(() => dashboard.refresh());
    expect(dashboard.resources.forges.data).toEqual([{ id: "new" }]);

    answerOld([{ id: "old" }]);
    await advance(0);
    expect(dashboard.resources.forges.data).toEqual([{ id: "new" }]);
  });

  it("does not pile up polls behind a slow response", async () => {
    mockApi.events.mockReturnValue(new Promise(() => {}));
    await mount();
    await advance(3_000);
    expect(mockApi.events).toHaveBeenCalledTimes(1);
  });
});

describe("dashboard connection status", () => {
  it("does not claim the control plane is online before a response arrives", () => {
    expect(getConnectionStatus([{}, {}])).toBe("connecting");
  });

  it("reports offline when every resource fails", () => {
    expect(getConnectionStatus([{ error: "offline" }, { error: "offline" }])).toBe("offline");
  });

  it("reports degraded while retaining successfully loaded resources", () => {
    expect(getConnectionStatus([{ updatedAt: 1 }, { error: "audit unavailable" }])).toBe(
      "degraded",
    );
  });

  it("reports online only when every resource is healthy", () => {
    expect(getConnectionStatus([{ updatedAt: 1 }, { updatedAt: 2 }])).toBe("online");
  });
});
