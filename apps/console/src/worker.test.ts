import { describe, expect, it, vi } from "vitest";
import worker, { isConsolePath, isPreProductionHost } from "./worker.js";

describe("hosted console route boundary", () => {
  it("protects the console document and every nested console route", () => {
    expect(isConsolePath("/console")).toBe(true);
    expect(isConsolePath("/console/settings")).toBe(true);
    expect(isConsolePath("/console-public")).toBe(false);
    expect(isConsolePath("/")).toBe(false);
  });

  it("negotiates Markdown and publishes discovery links on the public homepage", async () => {
    const assets = { fetch: async () => new Response("<html>homepage</html>") };
    const markdown = await worker.fetch(
      new Request("https://eventforge.dev/", { headers: { accept: "text/markdown" } }),
      { ASSETS: assets },
    );
    expect(markdown.headers.get("content-type")).toContain("text/markdown");
    expect(await markdown.text()).toContain("# EventForge");

    const homepage = await worker.fetch(new Request("https://eventforge.dev/"), { ASSETS: assets });
    expect(homepage.headers.get("link")).toContain('rel="sitemap"');
  });
});

it("serves a blanked analytics config on any non-production host", async () => {
  // Structural backstop: the static asset in dist/ carries the production keys.
  // The hostname check means no build or deploy path can leak it to a
  // non-production host.
  expect(isPreProductionHost("localhost")).toBe(true);
  expect(isPreProductionHost("eventforge-console.workers.dev")).toBe(true);
  expect(isPreProductionHost("eventforge.dev")).toBe(false);
  expect(isPreProductionHost("www.eventforge.dev")).toBe(false);

  const response = await worker.fetch(
    new Request("https://localhost/analytics-config.json"),
    {} as never,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    posthogKey: "",
    posthogHost: "",
    gaMeasurementId: "",
  });
});

it("serves the console SPA on production instead of a sign-in gate", async () => {
  const assets = { fetch: async () => new Response("<html>console</html>") };
  const response = await worker.fetch(new Request("https://eventforge.dev/console"), {
    ASSETS: assets,
    API_ORIGIN: "https://api.eventforge.dev",
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("console");
});

it("adds a script policy without analytics hosts to console documents only", async () => {
  const assets = {
    fetch: async () =>
      new Response("<html></html>", {
        headers: { "content-security-policy": "default-src 'self'" },
      }),
  };
  const get = (path: string) =>
    worker.fetch(new Request(`https://eventforge.dev${path}`), { ASSETS: assets });

  for (const path of ["/console", "/console/settings"]) {
    const response = await get(path);
    // A second policy only narrows the first: browsers enforce both.
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'self', script-src 'self' https://challenges.cloudflare.com",
    );
    expect(response.headers.get("referrer-policy")).toBe("strict-origin");
  }
  const landing = await get("/");
  expect(landing.headers.get("content-security-policy")).toBe("default-src 'self'");
});

it("proxies /api on production so the session cookie can stay SameSite=Strict", async () => {
  const originalFetch = globalThis.fetch;
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ captchaRequired: true }), {
        headers: { "content-type": "application/json" },
      }),
  );
  globalThis.fetch = fetchMock as typeof fetch;
  try {
    const response = await worker.fetch(new Request("https://eventforge.dev/api/auth/config"), {
      ASSETS: { fetch: async () => new Response("assets") },
      API_ORIGIN: "https://api.eventforge.dev",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const upstream = fetchMock.mock.calls[0]?.[0];
    expect(upstream).toBeInstanceOf(Request);
    expect(new URL((upstream as Request).url).href).toBe(
      "https://api.eventforge.dev/api/auth/config",
    );
    expect(await response.json()).toEqual({ captchaRequired: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("lists the AI Info page in the public sitemap", async () => {
  const response = await worker.fetch(new Request("https://eventforge.dev/sitemap.xml"), {
    ASSETS: { fetch: async () => new Response("assets") },
  });
  expect(response.headers.get("content-type")).toContain("application/xml");
  const xml = await response.text();
  expect(xml).toContain("<loc>https://eventforge.dev/ai-info</loc>");
  expect(xml).toContain("<loc>https://eventforge.dev/</loc>");
});

it("serves the prerendered AI Info document at the canonical /ai-info path", async () => {
  const assets = {
    fetch: async (input: Request) => {
      expect(new URL(input.url).pathname).toBe("/ai-info/");
      return new Response("<h1>EventForge, explained for AI assistants</h1>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  };
  const response = await worker.fetch(new Request("https://eventforge.dev/ai-info"), {
    ASSETS: assets,
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("EventForge, explained for AI assistants");
});
