import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import FeaturesPage from "./FeaturesPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

const PREFIX = "https://github.com/sinequix/eventforge/blob/master/";

it("links every status to a file that exists in the repository", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<FeaturesPage />));

  const cards = [...container.querySelectorAll(".ef-feature")];
  expect(cards.length).toBeGreaterThan(0);
  for (const card of cards) {
    const name = card.querySelector("h3")?.textContent;
    const href = card.querySelector("a.ef-feature-status")?.getAttribute("href") ?? "";
    expect(href.startsWith(PREFIX), `${name} needs a link`).toBe(true);
    // Tests run from apps/console.
    const path = resolve("../..", href.slice(PREFIX.length));
    expect(existsSync(path), `${name} links to a missing file`).toBe(true);
  }
  act(() => root.unmount());
  container.remove();
});
