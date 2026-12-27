import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import LandingPage from "./LandingPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

// The hosted console has no event data yet, so no link may promise an inbox there.
it("says who the hosted console is for and points the inbox at a local run", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<LandingPage />));

  const links = [...container.querySelectorAll('a[href="/console"]')].map((link) =>
    link.textContent?.trim(),
  );
  expect(links).toEqual(["Invited sign-in", "hosted sign-in"]);
  expect(container.querySelector(".ef-close-link")?.getAttribute("href")).toBe("#install");
  expect(container.textContent).toContain("is for invited users");
  expect(container.textContent).not.toMatch(/Open console|Open your event inbox/);
  act(() => root.unmount());
  container.remove();
});
