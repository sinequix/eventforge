import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const failed = vi.hoisted(() => ({
  id: "run-1",
  status: "failed",
  summary: "Runner crashed",
  startedAt: "2026-07-18T00:00:00.000Z",
  workflowId: "workflow-1",
  eventId: "event-1",
}));
const mockApi = vi.hoisted(() => ({
  events: vi.fn(async () => []),
  actions: vi.fn(async () => []),
  runs: vi.fn(async () => [failed]),
  audit: vi.fn(async () => []),
  workflows: vi.fn(async () => []),
  health: vi.fn(async () => undefined),
  relay: vi.fn(async () => undefined),
  connectors: vi.fn(async () => []),
  forges: vi.fn(async () => []),
  retryRun: vi.fn(),
}));

vi.mock("./api", async () => ({
  ...(await vi.importActual<typeof import("./api")>("./api")),
  api: mockApi,
}));

import { ApiError } from "./api";
import App from "./App";

describe("retrying a failed investigation", () => {
  it("shows a refusal in the dialog, then a queued answer", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    mockApi.retryRun
      .mockRejectedValueOnce(new ApiError("Agent-run quota exceeded. Try again later.", 429))
      .mockResolvedValueOnce({ ...failed, id: "run-2", status: "queued", summary: undefined });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const flush = () =>
      act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });
    const click = (label: string) =>
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.textContent?.includes(label))!
          .click(),
      );

    act(() => root.render(<App />));
    await flush();
    click("Runner crashed");
    click("Retry investigation");
    await flush();
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      "quota exceeded",
    );

    click("Retry investigation");
    await flush();
    expect(mockApi.retryRun).toHaveBeenLastCalledWith("workflow-1", "event-1");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("has not started");

    act(() => root.unmount());
    container.remove();
  });
});
