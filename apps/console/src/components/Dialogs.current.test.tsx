import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionItem, ForgeItem } from "../api";
import { ApprovalDialog, ForgeReviewDialog } from "./Dialogs";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const action: ActionItem = {
  id: "action-1",
  title: "Patch CI",
  type: "open_pull_request",
  risk: "medium",
  status: "pending",
  version: 1,
  requiredCapabilities: ["write_files"],
};
const forge: ForgeItem = {
  id: "forge-1",
  prompt: "Build connector",
  status: "validated",
  requestedScopes: ["issues:read"],
  validation: { passed: true, findings: [] },
  generatedFiles: [{ path: "one.ts", content: "one" }],
};

const find = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(label),
  );

describe("dialogs on fresh data", () => {
  it("removes the decision buttons when the proposal is decided elsewhere and keeps focus", () => {
    const show = (current: ActionItem) =>
      act(() =>
        root.render(
          <ApprovalDialog
            action={current}
            seenVersion={1}
            busy={false}
            onClose={vi.fn()}
            onDecide={vi.fn()}
          />,
        ),
      );
    show(action);
    find("Approve action")!.focus();
    show({ ...action, status: "approved", version: 2 });

    expect(find("Approve action")).toBeUndefined();
    expect(find("Reject")).toBeUndefined();
    expect(container.textContent).toContain("already approved");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
  });

  it("shows why a Forge decision failed inside the dialog", () => {
    act(() =>
      root.render(
        <ForgeReviewDialog
          forge={forge}
          failure="The control plane is unreachable."
          busy={false}
          onSelectFile={vi.fn()}
          onClose={vi.fn()}
          onDecide={vi.fn()}
        />,
      ),
    );
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      "unreachable",
    );
    expect(find("Approve artifact")).toBeDefined();
  });
});
