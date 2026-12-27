import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { RunItem } from "../api";
import { RunLog } from "./RunLog";

const runs: RunItem[] = Array.from({ length: 6 }, (_, index) => ({
  id: `run-${index}`,
  status: "completed",
  summary: `Summary ${index}`,
  startedAt: "2026-07-18T00:00:00.000Z",
}));

describe("run log", () => {
  it("previews the newest runs and opens all of them", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    const onOpen = vi.fn();
    act(() => root.render(<RunLog resource={{ data: runs, loading: false }} onOpen={onOpen} />));
    expect(container.textContent).not.toContain("Summary 5");

    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "View all 6")!
        .click(),
    );
    expect(container.textContent).toContain("Summary 5");

    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent?.includes("Summary 5"))!
        .click(),
    );
    expect(onOpen).toHaveBeenCalledWith(runs[5]);
    act(() => root.unmount());
  });
});
