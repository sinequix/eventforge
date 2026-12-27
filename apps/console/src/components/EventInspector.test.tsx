import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { EventInspector } from "./EventInspector";

const event = {
  id: "event-1",
  provider: "github",
  topic: "issues",
  signatureStatus: "unverified",
  receivedAt: "2026-07-18T00:00:00.000Z",
  payload: { title: "<img src=x onerror=alert(1)>" },
};

it("marks an unverified event, renders its payload as text and lists only its records", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <EventInspector
        event={event}
        runs={[
          { id: "run-1", eventId: "event-1", status: "completed", summary: "Mine", startedAt: "" },
          { id: "run-2", eventId: "event-2", status: "completed", summary: "Other", startedAt: "" },
        ]}
        actions={[]}
        audit={[
          { id: "a1", kind: "agent_run", message: "Run done", createdAt: "", subjectId: "run-1" },
          { id: "a2", kind: "workflow_matched", message: "Matched event-1.", createdAt: "" },
          { id: "a3", kind: "approval", message: "Unrelated", createdAt: "", subjectId: "x" },
        ]}
        onClose={vi.fn()}
      />,
    ),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Unverified");
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("pre")?.textContent).toContain("<img src=x");
  expect(container.textContent).toContain("Mine");
  expect(container.textContent).toContain("Run done");
  expect(container.textContent).toContain("Matched event-1.");
  expect(container.textContent).not.toContain("Other");
  expect(container.textContent).not.toContain("Unrelated");
  act(() => root.unmount());
});
