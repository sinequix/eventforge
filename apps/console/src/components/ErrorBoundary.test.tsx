import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

function Broken(): never {
  throw new Error("boom");
}

it("shows a way to reload instead of a blank page", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const silence = vi.spyOn(console, "error").mockImplementation(() => {});
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    ),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Reload");
  act(() => root.unmount());
  silence.mockRestore();
});
