import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, StrictMode, type ReactElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyPrerenderedBody } from "../scripts/route-heads.mjs";
import AiInfoPage from "./AiInfoPage";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";
import { PrivacyPage, TermsPage } from "./LegalPages";
import WalkthroughPage from "./WalkthroughPage";
import worker from "./worker.js";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it.each<[string, () => ReactElement]>([
  ["/", () => <LandingPage />],
  ["/features", () => <FeaturesPage />],
  ["/walkthrough", () => <WalkthroughPage />],
  ["/ai-info", () => <AiInfoPage />],
  ["/privacy", () => <PrivacyPage />],
  ["/terms", () => <TermsPage />],
])("hydrates %s without a mismatch", async (_route, page) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  container.innerHTML = renderToString(page());
  document.body.append(container);
  expect(container.querySelector("h1")).not.toBeNull();
  const errors = vi.spyOn(console, "error");
  const recovered = vi.fn();

  await act(async () => {
    hydrateRoot(container, <StrictMode>{page()}</StrictMode>, { onRecoverableError: recovered });
  });

  expect(recovered).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
});

it("keeps the prerendered waitlist form from submitting before scripting runs", () => {
  const html = new DOMParser().parseFromString(renderToString(<LandingPage />), "text/html");
  const button = html.querySelector<HTMLButtonElement>(".ef-waitlist-form button")!;
  expect(button.disabled).toBe(true);
});

it("marks the markup with its route and refuses a filled document", () => {
  const html = applyPrerenderedBody('<div id="root"></div>', "/", "<p>$&</p>");
  expect(html).toBe('<div id="root" data-prerendered="/"><p>$&</p></div>');
  expect(() => applyPrerenderedBody(html, "/", "x")).toThrow("empty");
});

it("serves console routes from the empty document, never from the home page", async () => {
  const requested: string[] = [];
  const assets = {
    fetch: async (request: Request) => {
      requested.push(new URL(request.url).pathname);
      return new Response("<html></html>", { headers: { "content-type": "text/html" } });
    },
  };
  for (const path of ["/console", "/console/runs/42"]) {
    await worker.fetch(new Request(`https://eventforge.dev${path}`), { ASSETS: assets });
  }
  expect(requested).toEqual(["/console", "/console"]);
  expect(readFileSync(resolve("scripts/prerender-pages.mjs"), "utf8")).toContain("console.html");
});
