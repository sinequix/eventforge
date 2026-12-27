import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const mockAccount = vi.hoisted(() => ({ signOut: vi.fn() }));

vi.mock("./account-api", () => ({ accountApi: mockAccount }));

import { HostedConsole } from "./HostedConsole";

const container = document.createElement("div");
let root = createRoot(container);

afterEach(() => {
  act(() => root.unmount());
  root = createRoot(container);
  vi.unstubAllGlobals();
});

function click(label: string): void {
  const found = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === label,
  );
  if (!found) throw new Error(`Button not found: ${label}`);
  found.click();
}

it("says the hosted data is gated and requests none of it", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  act(() => root.render(<HostedConsole onSignedOut={vi.fn()} />));
  expect(container.textContent).toContain("Hosted data is not available yet");
  expect(container.textContent).toContain("pnpm dev:console");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("signs out, and keeps the page with a reason when that fails", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const onSignedOut = vi.fn();
  mockAccount.signOut.mockRejectedValueOnce(new Error("The account service could not be reached."));
  act(() => root.render(<HostedConsole onSignedOut={onSignedOut} />));
  await act(async () => click("Sign out"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be reached");
  expect(onSignedOut).not.toHaveBeenCalled();

  mockAccount.signOut.mockResolvedValueOnce(undefined);
  await act(async () => click("Sign out"));
  expect(onSignedOut).toHaveBeenCalledOnce();
});
