import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));
// Each test loads the whole page again, which is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  // The shared request lives in the module, so each test loads it afresh.
  vi.resetModules();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function render() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { default: LandingPage } = await import("./LandingPage");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <StrictMode>
        <LandingPage />
      </StrictMode>,
    ),
  );
  return container;
}

const answer = () => Response.json({ stargazers_count: 7, forks_count: 2 });

it("makes one request for every GitHub link on the page", async () => {
  const fetchMock = vi.fn().mockImplementation(async () => answer());
  vi.stubGlobal("fetch", fetchMock);

  const container = await render();

  await vi.waitFor(() => expect(container.textContent).toContain("2 forks"));
  expect(container.querySelectorAll(".ef-github-link").length).toBeGreaterThan(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  ["a successful", answer],
  ["a refused", () => new Response("rate limited", { status: 403 })],
])("does not ask again after %s answer in the same tab", async (_name, response) => {
  const fetchMock = vi.fn().mockImplementation(async () => response());
  vi.stubGlobal("fetch", fetchMock);
  await render();
  await vi.waitFor(() => expect(sessionStorage.length).toBe(1));

  vi.resetModules();
  await render();

  expect(fetchMock).toHaveBeenCalledTimes(1);
});
