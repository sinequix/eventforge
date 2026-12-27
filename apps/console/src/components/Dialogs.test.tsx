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
  vi.restoreAllMocks();
});

const action: ActionItem = {
  id: "action-1",
  title: "Patch CI",
  type: "pull_request",
  risk: "medium",
  status: "pending",
  diff: "+ fix",
  requiredCapabilities: ["write_files"],
};
const forge: ForgeItem = {
  id: "forge-1",
  prompt: "Build connector",
  status: "validated",
  requestedScopes: ["issues:read"],
  validation: { passed: true, findings: [] },
  generatedFiles: [
    { path: "one.ts", content: "one" },
    { path: "two.ts", content: "two" },
  ],
};

describe("review dialogs", () => {
  it("traps focus, records approval, and closes with Escape", () => {
    const onClose = vi.fn();
    const onDecide = vi.fn();
    act(() =>
      root.render(
        <ApprovalDialog action={action} busy={false} onClose={onClose} onDecide={onDecide} />,
      ),
    );
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
    const buttons = Array.from(container.querySelectorAll("button"));
    act(() => buttons.find((button) => button.textContent?.includes("Approve"))!.click());
    expect(onDecide).toHaveBeenCalledWith(true, undefined);
    act(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps a busy approval dialog open and disables decisions", () => {
    const onClose = vi.fn();
    act(() =>
      root.render(
        <ApprovalDialog
          action={{ ...action, diff: undefined }}
          busy
          onClose={onClose}
          onDecide={vi.fn()}
        />,
      ),
    );
    expect(
      Array.from(container.querySelectorAll("button")).every((button) => button.disabled),
    ).toBe(true);
    act(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("supports arrow-key file tabs and rejects reviewed artifacts", () => {
    const onSelectFile = vi.fn();
    const onDecide = vi.fn();
    act(() =>
      root.render(
        <ForgeReviewDialog
          forge={forge}
          busy={false}
          selectedFilePath="one.ts"
          onSelectFile={onSelectFile}
          onClose={vi.fn()}
          onDecide={onDecide}
        />,
      ),
    );
    const firstTab = container.querySelector<HTMLElement>("[role=tab]")!;
    act(() =>
      firstTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(onSelectFile).toHaveBeenCalledWith("two.ts");
    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent?.includes("Reject artifact"))!
        .click(),
    );
    expect(onDecide).toHaveBeenCalledWith(false);
  });

  it("blocks approval when Forge validation fails", () => {
    const blocked = {
      ...forge,
      validation: { passed: false, findings: ["install script"] },
      generatedFiles: [],
    };
    act(() =>
      root.render(
        <ForgeReviewDialog
          forge={blocked}
          busy={false}
          onSelectFile={vi.fn()}
          onClose={vi.fn()}
          onDecide={vi.fn()}
        />,
      ),
    );
    expect(
      Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("Approve artifact"),
      )?.disabled,
    ).toBe(true);
    expect(container.textContent).toContain("install script");
  });
});

function approval(onClose: () => void, busy = false) {
  return <ApprovalDialog action={action} busy={busy} onClose={onClose} onDecide={vi.fn()} />;
}

function control(label: string): HTMLButtonElement {
  return Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(label),
  )!;
}

function press(key: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  act(() => void document.dispatchEvent(event));
  return event;
}

describe("approval details and decisions", () => {
  const detailed = {
    ...action,
    version: 3,
    policyVersion: 2,
    expiresAt: "2026-07-19T12:00:00.000Z",
    resources: { provider: "github", repository: "<img src=x>/repo" },
  };

  function render(props: Partial<Parameters<typeof ApprovalDialog>[0]> = {}) {
    act(() =>
      root.render(
        <ApprovalDialog
          action={detailed}
          busy={false}
          onClose={vi.fn()}
          onDecide={vi.fn()}
          {...props}
        />,
      ),
    );
  }

  it("shows repository, provider, expiry and versions as text", () => {
    render();
    expect(container.textContent).toContain("<img src=x>/repo");
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("github");
    expect(container.textContent).toContain("Jul 19, 2026");
    expect(container.textContent).toContain("Proposal v3 · Policy v2");
  });

  it("passes the typed reason with the decision", () => {
    const onDecide = vi.fn();
    render({ onDecide });
    const reason = container.querySelector("textarea")!;
    expect(reason.maxLength).toBe(500);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        reason,
        "  Out of scope  ",
      );
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => control("Reject").click());
    expect(onDecide).toHaveBeenCalledWith(false, "Out of scope");
  });

  it.each([
    ["approve", true, false],
    ["all", true, true],
  ] as const)("disables what a %s block forbids", (blocks, approve, reject) => {
    render({ failure: { message: "Refused.", reasons: ["Repository not allowed"], blocks } });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Refused.");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Repository not allowed",
    );
    expect(control("Approve").disabled).toBe(approve);
    expect(control("Reject").disabled).toBe(reject);
  });

  it.each(["approved", "rejected"])("offers no decision on a %s Forge job", (status) => {
    act(() =>
      root.render(
        <ForgeReviewDialog
          forge={{ ...forge, status }}
          busy={false}
          onSelectFile={vi.fn()}
          onClose={vi.fn()}
          onDecide={vi.fn()}
        />,
      ),
    );
    expect(control("Approve artifact")).toBeUndefined();
    expect(control("Reject artifact")).toBeUndefined();
    expect(container.textContent).toContain(`This artifact is ${status}.`);
  });
});

describe("dialog focus", () => {
  it("keeps focus across rerenders, calls the current onClose and restores the opener", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const first = vi.fn();
    const latest = vi.fn();
    act(() => root.render(approval(() => first())));
    control("Approve").focus();

    act(() => root.render(approval(() => latest())));
    expect(document.activeElement).toBe(control("Approve"));

    press("Escape");
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();

    act(() => root.render(null));
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("keeps Tab inside a decided draft, whose other file tabs are skipped", () => {
    act(() =>
      root.render(
        <ForgeReviewDialog
          forge={{ ...forge, status: "approved" }}
          busy={false}
          selectedFilePath="one.ts"
          onSelectFile={vi.fn()}
          onClose={vi.fn()}
          onDecide={vi.fn()}
        />,
      ),
    );
    container.querySelector<HTMLElement>("#forge-source")!.focus();
    expect(press("Tab").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(
      container.querySelector('[aria-label="Close forge review"]'),
    );
  });

  it("pulls focus back into the dialog when it is outside", () => {
    act(() => root.render(approval(vi.fn())));
    for (const [shiftKey, expected] of [
      [false, () => container.querySelector('[aria-label="Close"]')],
      [true, () => control("Approve")],
    ] as const) {
      (document.activeElement as HTMLElement).blur();
      expect(press("Tab", shiftKey).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(expected());
    }
  });

  it("holds focus on the dialog while every control is disabled", () => {
    act(() => root.render(approval(vi.fn(), true)));
    expect(press("Tab").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('[role="dialog"]'));
  });
});
