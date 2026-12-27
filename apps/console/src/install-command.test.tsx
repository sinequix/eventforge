import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CODEX_INSTALL_COMMAND } from "../scripts/install-command.mjs";
import AiInfoPage from "./AiInfoPage";
import LandingPage, { CopyButton } from "./LandingPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function render(element: ReactElement) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  act(() => createRoot(container).render(element));
  return container;
}

const read = (path: string) => readFileSync(resolve(path), "utf8");

describe("install command", () => {
  it("is one line that works as pasted", () => {
    expect(CODEX_INSTALL_COMMAND).not.toContain("\n");
    expect(CODEX_INSTALL_COMMAND.startsWith("codex mcp add eventforge --env ")).toBe(true);
    expect(CODEX_INSTALL_COMMAND).toContain(" -- npx -y --package ");
  });

  it("is the same in the static files", () => {
    for (const file of ["public/llms.txt", "public/auth.md"])
      expect(read(file), file).toContain(CODEX_INSTALL_COMMAND);
    const card = JSON.parse(read("public/.well-known/mcp/server-card.json")) as {
      localInstall: string;
    };
    expect(card.localInstall).toBe(CODEX_INSTALL_COMMAND);
  });

  it.each([
    ["the landing page", <LandingPage key="landing" />],
    ["the AI Info page", <AiInfoPage key="ai-info" />],
  ])("is shown with a copy button on %s", async (_page, element) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const container = render(element);
    const commands = [...container.querySelectorAll("pre code")].map((node) => node.textContent);
    expect(commands).toContain(CODEX_INSTALL_COMMAND);

    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy the Codex install command"]',
    )!;
    await act(async () => button.click());

    expect(writeText).toHaveBeenCalledWith(CODEX_INSTALL_COMMAND);
    expect(button.parentElement?.textContent).toContain("Copied");
  });

  it("says so when the clipboard is not available", async () => {
    vi.stubGlobal("navigator", {});
    const container = render(<CopyButton text="x" label="Copy x" />);

    await act(async () => container.querySelector("button")!.click());

    expect(container.textContent).toContain("Select the text instead.");
  });
});
