import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ApprovalDialog } from "./Dialogs";
import { findHidden, revealHidden } from "./hidden-text";

describe("hidden characters", () => {
  it("locates and reveals bidirectional and zero-width characters", () => {
    const text = "ok\nif (a\u202E) \u200Bb";
    expect(findHidden(text)).toEqual([
      { line: 2, column: 6, code: "U+202E" },
      { line: 2, column: 9, code: "U+200B" },
    ]);
    expect(revealHidden(text)).toBe("ok\nif (a⟨U+202E⟩) ⟨U+200B⟩b");
    expect(findHidden("plain\ttext")).toEqual([]);
  });

  it("warns in the approval dialog before a decision", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
      root.render(
        <ApprovalDialog
          action={{
            id: "action-1",
            title: "Patch\u200B CI",
            type: "custom",
            risk: "low",
            status: "pending",
            diff: "+ fix",
            requiredCapabilities: [],
          }}
          busy={false}
          onClose={vi.fn()}
          onDecide={vi.fn()}
        />,
      ),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Title, line 1, character 6: U+200B",
    );
    expect(container.querySelector("h2")?.textContent).toBe("Patch⟨U+200B⟩ CI");
    act(() => root.unmount());
  });
});
