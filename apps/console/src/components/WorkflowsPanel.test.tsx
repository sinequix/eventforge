import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { WorkflowsPanel } from "./WorkflowsPanel";

const workflow = {
  id: "w1",
  name: "CI investigator",
  enabled: true,
  trigger: { provider: "github", topic: "check_run" },
  filters: {},
  agentProfile: "ci-investigator",
  memoryScope: "project",
  policy: {
    version: 2,
    approvalMode: "approval_required",
    allowedCapabilities: ["read", "write_files"],
    allowedRepositories: [],
    allowedPaths: [],
    allowedDomains: [],
    allowedProviders: ["github"],
  },
};

it("shows each workflow's policy without any control to change it", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<WorkflowsPanel resource={{ data: [workflow], loading: false }} />));
  expect(container.textContent).toContain("github:check_run · approval required");
  expect(container.textContent).toContain("read, write files");
  expect(container.textContent).toContain("None");
  expect(container.querySelector("button, input, select")).toBeNull();
  act(() => root.unmount());
});
