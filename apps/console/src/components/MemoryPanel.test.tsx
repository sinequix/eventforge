import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mockApi = vi.hoisted(() => ({ memory: vi.fn() }));

vi.mock("../api", () => ({ api: mockApi }));

import { MemoryPanel } from "./MemoryPanel";

it("searches what was typed and marks records whose origin is not verified", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  mockApi.memory.mockResolvedValue([
    { id: "m1", text: "Flaky build", tags: ["ci"], createdAt: "2026-07-18T00:00:00.000Z" },
  ]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<MemoryPanel />));
  expect(mockApi.memory).not.toHaveBeenCalled();

  const input = container.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(input, "flaky build");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => container.querySelector("form")!.requestSubmit());

  expect(mockApi.memory).toHaveBeenCalledWith("flaky build", expect.any(AbortSignal));
  expect(container.textContent).toContain("Flaky build");
  expect(container.textContent).toContain("Unverified origin");
  act(() => root.unmount());
  container.remove();
});
