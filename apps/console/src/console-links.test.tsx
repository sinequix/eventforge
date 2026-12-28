import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import LandingPage from "./LandingPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

it("says the hosted console takes new accounts and keeps the local run first", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<LandingPage />));

  const links = [...container.querySelectorAll('a[href="/console"]')].map((link) =>
    link.textContent?.trim(),
  );
  expect(links).toEqual(["Sign in", "create a hosted account", "hosted console"]);
  expect(container.querySelector(".ef-close-link")?.getAttribute("href")).toBe("#install");
  expect(container.textContent).toContain("approving executes nothing");
  expect(container.textContent).not.toMatch(/invited|accounts stay closed/i);
  act(() => root.unmount());
  container.remove();
});
