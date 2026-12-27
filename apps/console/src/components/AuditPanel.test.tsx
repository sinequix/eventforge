import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { AuditPanel, filterAudit } from "./AuditPanel";

const entries = Array.from({ length: 7 }, (_item, index) => ({
  id: `a${index}`,
  kind: index === 6 ? "approval" : "event_received",
  message: `Entry number ${index}`,
  createdAt: "2026-07-18T00:00:00.000Z",
}));

it("filters by text and kind", () => {
  expect(filterAudit(entries, "NUMBER 3", "")).toHaveLength(1);
  expect(filterAudit(entries, "", "approval").map((entry) => entry.id)).toEqual(["a6"]);
  expect(filterAudit(entries, "number 3", "approval")).toEqual([]);
});

it("shows five entries until asked for all of them", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<AuditPanel resource={{ data: entries, loading: false }} />));
  expect(container.querySelectorAll(".audit-row")).toHaveLength(5);
  const viewAll = Array.from(container.querySelectorAll("button")).find((item) =>
    item.textContent?.startsWith("View all"),
  );
  act(() => viewAll?.click());
  expect(container.querySelectorAll(".audit-row")).toHaveLength(7);
  act(() => root.unmount());
});
