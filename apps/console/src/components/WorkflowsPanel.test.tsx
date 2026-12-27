import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowItem } from "../api";
import { WorkflowsPanel } from "./WorkflowsPanel";

const workflow: WorkflowItem = {
  id: "w1",
  name: "Investigate Sentry issues",
  enabled: false,
  trigger: { provider: "sentry", topic: "issue" },
  filters: {},
  agentProfile: "alert-responder",
  memoryScope: "project",
  policy: {
    version: 1,
    approvalMode: "approval_required",
    allowedCapabilities: ["read"],
    allowedRepositories: [],
    allowedPaths: [],
    allowedDomains: [],
    allowedProviders: ["sentry"],
  },
};

let container: HTMLDivElement;
let root: Root;
const onSetEnabled = vi.fn<(item: WorkflowItem, enabled: boolean) => Promise<void>>();

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  onSetEnabled.mockReset().mockResolvedValue(undefined);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

const show = (item: WorkflowItem) =>
  act(() =>
    root.render(
      <WorkflowsPanel resource={{ data: [item], loading: false }} onSetEnabled={onSetEnabled} />,
    ),
  );

const click = (label: string) =>
  act(async () => {
    Array.from(container.querySelectorAll("button"))
      .find((item) => item.textContent === label)!
      .click();
  });

describe("workflows panel", () => {
  it("shows each workflow's policy", () => {
    show(workflow);
    expect(container.textContent).toContain("sentry:issue · approval required");
    expect(container.textContent).toContain("None");
    expect(container.querySelector("input, select")).toBeNull();
  });

  it("says what enabling does before it enables", async () => {
    show(workflow);
    await click("Enable workflow");
    expect(onSetEnabled).not.toHaveBeenCalled();
    expect(container.textContent).toContain("hourly agent-run quota");
    expect(container.textContent).toContain("It can only read.");
    await click("Confirm enable");
    expect(onSetEnabled).toHaveBeenCalledWith(workflow, true);
  });

  it("disables at once and shows a refusal beside the workflow", async () => {
    onSetEnabled.mockRejectedValue(new Error("Owner role required."));
    show({ ...workflow, enabled: true });
    await click("Disable workflow");
    expect(onSetEnabled).toHaveBeenCalledWith({ ...workflow, enabled: true }, false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Owner role required.");
  });
});
