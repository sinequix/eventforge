import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("./App", () => ({ default: () => <p>local</p> }));
vi.mock("./components/HostedConsole", () => ({
  HostedConsole: ({ onSignedOut }: { onSignedOut: (reason?: string) => void }) => (
    <button onClick={() => onSignedOut("Your session ended.")}>hosted</button>
  ),
}));
vi.mock("./SignInPage", () => ({
  default: ({ onSignedIn, notice }: { onSignedIn: (session: object) => void; notice?: string }) => (
    <button onClick={() => onSignedIn({})}>{notice ?? "Sign in"}</button>
  ),
}));

import ConsoleGate, { isLocalDevOrigin } from "./ConsoleGate";

declare const jsdom: { reconfigure: (options: { url: string }) => void };

it.each([
  ["http://localhost:5173/", "local"],
  ["https://eventforge.dev/console", "hosted"],
])("shows the gated page only after a hosted sign-in: %s", (url, expected) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  jsdom.reconfigure({ url });
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ConsoleGate />));
  act(() => container.querySelector("button")?.click());
  expect(container.textContent).toBe(expected);
  act(() => root.unmount());
});

it("returns to the sign-in page with the reason when the session is lost", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  jsdom.reconfigure({ url: "https://eventforge.dev/console" });
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ConsoleGate />));
  act(() => container.querySelector("button")?.click());
  act(() => container.querySelector("button")?.click());
  expect(container.textContent).toBe("Your session ended.");
  act(() => root.unmount());
});

// Regression: adding hosted sign-in gated the local dev console behind a session
// it could never obtain, because /api/auth/* is served by the deployed Worker and
// not by the Vite dev server. `pnpm dev` showed a login form with no way through.
it("treats only loopback origins as local development", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"])
    expect(isLocalDevOrigin(host), `${host} must bypass hosted sign-in`).toBe(true);
});

it("never bypasses sign-in for a hosted origin", () => {
  for (const host of [
    "beta.eventforge.dev",
    "eventforge.dev",
    "localhost.evil.com",
    "127.0.0.1.evil.com",
    "notlocalhost",
    "",
  ])
    expect(isLocalDevOrigin(host), `${host} must still require sign-in`).toBe(false);
});
