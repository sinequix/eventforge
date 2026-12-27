import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import AiInfoPage from "./AiInfoPage";
import {
  AI_INFO_CANONICAL,
  AI_INFO_DESCRIPTION,
  AI_INFO_REVIEWED_ON,
  AI_INFO_TITLE,
  applyAiInfoDocument,
} from "./ai-info-document";
import { sitemapXml } from "../scripts/site-routes.mjs";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

function render() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<AiInfoPage />));
  return {
    container,
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

beforeEach(() => vi.clearAllMocks());

it("publishes the approved public copy and omits internal draft notes", () => {
  const { container, cleanup } = render();
  const text = container.textContent ?? "";
  expect(text).toContain("EventForge, explained for AI assistants and the people who ask them");
  expect(text).toContain(`Last reviewed: ${AI_INFO_REVIEWED_ON}.`);
  expect(text).toContain("GitHub, Linear and Sentry");
  expect(text).toContain("The software is free and open source");
  expect(text).toContain("is not available for production use today");
  expect(text).toContain("The npm package is not published in the public registry yet");
  expect(text).toContain("not in the catalog yet");
  expect(container.querySelector("pre")?.textContent).toContain(
    'codex mcp add eventforge --env EVENTFORGE_CODEX_WORKDIR="$PWD"',
  );
  expect(text).not.toContain("BORRADOR");
  expect(text).not.toContain("Notas internas");
  expect(text).not.toContain("A confirmar con el Dev");
  expect(text).not.toContain("Confirmar con Jorge");
  expect(text).not.toContain("PerplexityBot");
  expect(text).not.toContain("fecha de publicación");
  cleanup();
});

it("reuses the public site chrome and points back to the overview", () => {
  const { container, cleanup } = render();
  expect(container.querySelector("h1")).not.toBeNull();
  expect(container.querySelector<HTMLAnchorElement>('a[href="/"]')).not.toBeNull();
  expect(
    container.querySelector<HTMLImageElement>('img[src="/eventforge-mark.svg"]'),
  ).not.toBeNull();
  expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe("Primary navigation");
  cleanup();
});

it("rewrites the homepage document head for a prerendered /ai-info response", () => {
  const source = readFileSync(resolve("index.html"), "utf8");
  const html = applyAiInfoDocument(source, "<h1>EventForge, explained for AI assistants</h1>");
  expect(html).toContain("<title>EventForge, explained for AI assistants</title>");
  expect(html).toContain(`<link rel="canonical" href="${AI_INFO_CANONICAL}" />`);
  expect(html).toContain(`content="${AI_INFO_DESCRIPTION}"`);
  expect(html).toContain(`<meta property="og:url" content="${AI_INFO_CANONICAL}" />`);
  expect(html).toContain(
    '<div id="root" data-prerendered="/ai-info"><h1>EventForge, explained for AI assistants</h1></div>',
  );
  expect(html).not.toContain('href="https://eventforge.dev/"');
  expect(AI_INFO_TITLE).toBe("EventForge, explained for AI assistants");
});

it("lists the AI Info route in the sitemap and llms.txt", () => {
  const sitemap = sitemapXml();
  const llms = readFileSync(resolve("public/llms.txt"), "utf8");
  expect(sitemap).toContain("<loc>https://eventforge.dev/ai-info</loc>");
  expect(llms).toContain("[AI Info](https://eventforge.dev/ai-info)");
});
