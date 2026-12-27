import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { RunDialog } from "./RunDialog";

describe("run details", () => {
  it("shows the structured result as text and links to the event", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    const onOpenEvent = vi.fn();
    const event = {
      id: "event-1",
      provider: "github",
      topic: "check_run",
      signatureStatus: "verified",
      receivedAt: "2026-07-18T00:00:00.000Z",
      payload: {},
    };
    act(() =>
      root.render(
        <RunDialog
          run={{
            id: "run-1",
            status: "completed",
            startedAt: "2026-07-18T00:00:00.000Z",
            structuredResult: {
              findings: ["<b>flaky test</b>"],
              risk: "low",
              requestedActions: [],
              validation: ["rerun"],
            },
          }}
          event={event}
          onOpenEvent={onOpenEvent}
          onOpenAction={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain("<b>flaky test</b>");
    expect(container.textContent).toContain("low risk");
    expect(container.textContent).not.toContain("Open proposal");

    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Open event")!
        .click(),
    );
    expect(onOpenEvent).toHaveBeenCalledWith(event);
    act(() => root.unmount());
  });

  it("asks before cancelling and names a cancelled run as such", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onCancel = vi.fn();
    const run = { id: "run-1", status: "running", startedAt: "2026-07-18T00:00:00.000Z" };
    const props = { onOpenEvent: vi.fn(), onOpenAction: vi.fn(), onClose: vi.fn() };
    const click = (label: string) =>
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.textContent === label)!
          .click(),
      );

    act(() => root.render(<RunDialog {...props} run={run} onCancel={onCancel} />));
    click("Cancel run");
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    click("Keep running");
    expect(document.activeElement?.textContent).toBe("Cancel run");
    click("Cancel run");
    click("Confirm cancellation");
    expect(onCancel).toHaveBeenCalledWith(undefined);

    act(() =>
      root.render(
        <RunDialog
          {...props}
          run={{
            ...run,
            status: "failed",
            cancelledAt: "2026-07-18T00:01:00.000Z",
            cancelledBy: "operator-1",
          }}
        />,
      ),
    );
    expect(container.textContent).toContain("Agent run · cancelled");
    expect(container.textContent).toContain("by operator-1");
    expect(container.textContent).not.toContain("failed");
    act(() => root.unmount());
    container.remove();
  });
});
