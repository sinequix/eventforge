import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { sitemapXml } from "../scripts/site-routes.mjs";
import WalkthroughPage, { DEMO_VIDEO } from "./WalkthroughPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

const read = (path: string) => readFileSync(resolve(path), "utf8");

it("links to the video without embedding it", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<WalkthroughPage />));

  expect(container.querySelector(`a[href="${DEMO_VIDEO}"]`)).not.toBeNull();
  expect(container.querySelector("iframe, video, embed, script")).toBeNull();
  expect(container.textContent).toContain("marked as a demo, not as verified");
  expect(container.textContent).toContain("execution is not implemented");
  act(() => root.unmount());
  container.remove();
});

// The page repeats commands and names from the repository.
it("uses the commands, button and workflow that exist", () => {
  const scripts = (JSON.parse(read("../../package.json")) as { scripts: Record<string, string> })
    .scripts;
  for (const name of ["dev", "dev:github", "dev:console", "relay:cleanup"])
    expect(scripts).toHaveProperty([name]);
  expect(read("src/App.tsx")).toContain("Run GitHub CI demo");
  const dialogs = read("src/components/Dialogs.tsx");
  for (const label of ["Approve action", "Reject"]) expect(dialogs).toContain(label);
  expect(read("../../.github/workflows/eventforge-ci-failure-demo.yml")).toContain(
    "name: EventForge CI failure demo",
  );
  expect(sitemapXml()).toContain("<loc>https://eventforge.dev/walkthrough</loc>");
});
