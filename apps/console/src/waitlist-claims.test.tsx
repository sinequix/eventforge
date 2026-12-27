import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import WaitlistPage from "./WaitlistPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

// Nothing can unsubscribe an address yet, so the page must not offer it.
it("promises only what the waitlist does", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<WaitlistPage />));
  expect(container.textContent).not.toMatch(/unsubscribe/i);
  expect(container.textContent).toContain("We store your email address, when you consented");
  act(() => root.unmount());
  container.remove();
});
