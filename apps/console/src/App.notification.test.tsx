import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const actions = vi.hoisted(() =>
  ["pending", "approved"].map((status, index) => ({
    id: `action-${index + 1}`,
    title: `Proposal ${index + 1}`,
    type: "create_pr",
    risk: "low",
    status,
    requiredCapabilities: ["write_files"],
  })),
);
const mockApi = vi.hoisted(() => ({
  events: vi.fn(async () => []),
  actions: vi.fn(async () => actions),
  runs: vi.fn(async () => []),
  audit: vi.fn(async () => []),
  workflows: vi.fn(async () => []),
  health: vi.fn(async () => undefined),
  relay: vi.fn(async () => undefined),
  connectors: vi.fn(async () => []),
  forges: vi.fn(async () => []),
  decideAction: vi.fn(),
}));

vi.mock("./api", async () => ({
  ...(await vi.importActual<typeof import("./api")>("./api")),
  api: mockApi,
}));

import App from "./App";

it("opens a notified proposal to be read, and says when it was already decided", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let open: (id: string) => void = () => {};
  const remove = vi.fn();
  window.eventforgeDesktop = {
    localDaemonUrl: "",
    controlPlaneUrl: "http://127.0.0.1:4310",
    platform: "darwin",
    request: vi.fn(async () => ({ ok: false, status: 404, body: "" })),
    onOpenProposal: (listener) => {
      open = listener;
      return remove;
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const flush = () =>
    act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

  act(() => root.render(<App />));
  await flush();
  act(() => open("action-2"));
  await flush();
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).toContain("already approved");

  act(() => open("action-1"));
  await flush();
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Proposal 1");
  expect(document.activeElement?.textContent).not.toContain("Approve");
  expect(mockApi.decideAction).not.toHaveBeenCalled();

  act(() => root.unmount());
  expect(remove).toHaveBeenCalled();
  container.remove();
  delete window.eventforgeDesktop;
});
