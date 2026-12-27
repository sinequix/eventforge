import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { ActionItem } from "../api";
import { useTitleCount } from "../use-title-count";
import { byUrgency } from "./ApprovalQueue";

const action = (id: string, risk: string, expiresAt?: string): ActionItem => ({
  id,
  title: id,
  type: "custom",
  risk,
  status: "pending",
  requiredCapabilities: [],
  expiresAt,
});

describe("approval triage", () => {
  it("orders by expiry, then risk, with no expiry last", () => {
    const soon = action("soon", "low", "2026-07-18T01:00:00.000Z");
    const high = action("high", "high", "2026-07-19T01:00:00.000Z");
    const low = action("low", "low", "2026-07-19T01:00:00.000Z");
    const never = action("never", "high");
    expect([never, low, high, soon].sort(byUrgency)).toEqual([soon, high, low, never]);
  });

  it("puts the pending count in the tab title and takes it out again", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    document.title = "EventForge";
    function Probe({ count }: { count: number }) {
      useTitleCount(count);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe, { count: 2 })));
    expect(document.title).toBe("(2) EventForge");
    act(() => root.render(createElement(Probe, { count: 0 })));
    expect(document.title).toBe("EventForge");
    act(() => root.unmount());
  });
});
