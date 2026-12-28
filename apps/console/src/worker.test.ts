import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  }
  const landing = await get("/");
  expect(landing.headers.has("x-robots-tag")).toBe(false);
  expect(landing.headers.get("content-security-policy")).toBe("default-src 'self'");
});

describe("/api proxy failures", () => {
  const env = { ASSETS: { fetch: async () => new Response() }, API_ORIGIN: "https://api.test" };
  // No body: Node, unlike Workers, will not forward a streamed one without `duplex`.
  const login = () =>
    worker.fetch(new Request("https://eventforge.dev/api/auth/login", { method: "POST" }), env);

  async function expectBadGateway(response: Response) {
    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ status: 502, code: "UPSTREAM_UNAVAILABLE" });
    expect(body).not.toContain("api.test");
    expect(body).not.toContain("internal");
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("answers 502 without internal detail and does not retry", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("internal: connect api.test refused"));
    vi.stubGlobal("fetch", fetchMock);

    await expectBadGateway(await login());

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 502 when upstream does not respond in time", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("internal: aborted")));
          }),
      ),
    );

    const pending = login();
    await vi.advanceTimersByTimeAsync(20_000);

    await expectBadGateway(await pending);
  });

  it("replaces an edge error page and passes API errors through", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("internal edge page", { status: 522 })),
    );
    await expectBadGateway(await login());

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ code: "AUTH_GATED" }, { status: 503 })),
    );
    expect((await login()).status).toBe(503);
  });
});

describe("analytics tag", () => {
  const tag = '<script src="https://analytics.ahrefs.com/analytics.js" async></script>';
  const document = `<html><head>\n    ${tag}\n</head><body></body></html>`;

  function assets() {
    return {
      fetch: vi.fn(async (request: Request) => {
        const headers = {
          "content-type": "text/html; charset=utf-8",
          "content-length": String(document.length),
          etag: '"with-tag"',
        };
        if (request.headers.get("if-none-match") === '"with-tag"')
          return new Response(null, { status: 304, headers });
        return new Response(request.method === "HEAD" ? null : document, { headers });
      }),
    };
  }

  it("is removed from console documents and loopback hosts only", async () => {
    const get = async (url: string) =>
      (await worker.fetch(new Request(url), { ASSETS: assets() })).text();

    for (const url of [
      "https://eventforge.dev/console",
      "https://eventforge.dev/console/settings",
      "http://localhost:8787/",
      "http://127.0.0.1:8787/waitlist",
    ])
      expect(await get(url)).toBe("<html><head>\n</head><body></body></html>");
    for (const path of ["/", "/waitlist", "/features"])
      expect(await get(`https://eventforge.dev${path}`)).toBe(document);
  });

  it("does not let a cached copy with the tag be revalidated", async () => {
    const response = await worker.fetch(
      new Request("https://eventforge.dev/console", {
        headers: { "if-none-match": '"with-tag"' },
      }),
      { ASSETS: assets() },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("ahrefs");
    expect(response.headers.has("etag")).toBe(false);
    expect(response.headers.has("content-length")).toBe(false);
  });

  it("answers HEAD without a body or a validator for the unmodified asset", async () => {
    const response = await worker.fetch(
      new Request("https://eventforge.dev/console", { method: "HEAD" }),
      { ASSETS: assets() },
    );

    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.has("etag")).toBe(false);
    expect(response.headers.has("content-length")).toBe(false);
  });

  it("keeps validators on public pages", async () => {
    const response = await worker.fetch(
      new Request("https://eventforge.dev/", { headers: { "if-none-match": '"with-tag"' } }),
      { ASSETS: assets() },
    );

    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('"with-tag"');
  });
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

describe("unknown paths and trailing slashes", () => {
  // Like the binding with no fallback: only the built documents exist.
  const assets = {
    fetch: async (request: Request) =>
      ["/", "/console", "/features", "/walkthrough", "/waitlist"].includes(
        new URL(request.url).pathname,
      )
        ? new Response("<html>shell</html>", { headers: { "content-type": "text/html" } })
        : new Response(null, { status: 404 }),
  };
  const get = (path: string) =>
    worker.fetch(new Request(`https://eventforge.dev${path}`), { ASSETS: assets });

  it("answers a real 404 for unknown paths and missing assets", async () => {
    for (const path of ["/nope", "/assets/index-missing.js", "/favicon.ico", "/consolex"]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).toContain("Page not found");
    }
  });

  it("serves the shell for app pages and console deep links", async () => {
    for (const path of [
      "/features",
      "/walkthrough",
      "/waitlist",
      "/console",
      "/console/runs/42?view=all",
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toContain("shell");
    }
  });

  it("redirects a trailing slash and keeps the query", async () => {
    for (const [from, to] of [
      ["/features/", "/features"],
      ["/waitlist//?ref=a", "/waitlist?ref=a"],
      ["/ai-info/", "/ai-info"],
    ]) {
      const response = await get(from!);
      expect(response.status, from).toBe(301);
      expect(response.headers.get("location"), from).toBe(`https://eventforge.dev${to}`);
    }
    // A protocol-relative path must not send the browser to another host.
    const location = (await get("//other.example/")).headers.get("location")!;
    expect(new URL(location).host).toBe("eventforge.dev");
    expect((await get("/console/")).status).toBe(200);
  });
});

describe("caching and negotiation", () => {
  const assets = {
    fetch: async (request: Request) => {
      const script = new URL(request.url).pathname.endsWith(".js");
      return new Response("x", {
        headers: {
          "content-type": script ? "text/javascript" : "text/html; charset=utf-8",
          "cache-control": "public, max-age=0, must-revalidate",
        },
      });
    },
  };
  const get = (path: string, accept = "text/html") =>
    worker.fetch(new Request(`https://eventforge.dev${path}`, { headers: { accept } }), {
      ASSETS: assets,
    });

  it("marks hashed assets immutable and never HTML", async () => {
    expect((await get("/assets/index-abc123.js")).headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    for (const path of ["/", "/features", "/console", "/assets/page.html", "/llms.txt"]) {
      expect((await get(path)).headers.get("cache-control"), path).not.toContain("immutable");
    }
  });

  it("varies the home page on Accept in both forms", async () => {
    for (const accept of ["text/html", "text/markdown"]) {
      expect((await get("/", accept)).headers.get("vary"), accept).toBe("Accept");
    }
    expect((await get("/features")).headers.has("vary")).toBe(false);
  });
});

it("serves robots and sitemap from one generated source", async () => {
  const get = async (path: string) =>
    (
      await worker.fetch(new Request(`https://eventforge.dev${path}`), {
        ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
      })
    ).text();

  const sitemap = await get("/sitemap.xml");
  expect([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url)).toEqual(
    ["/", "/features", "/walkthrough", "/waitlist", "/ai-info", "/privacy", "/terms"].map(
      (path) => `https://eventforge.dev${path}`,
    ),
  );
  const robots = await get("/robots.txt");
  expect(robots).toContain("Sitemap: https://eventforge.dev/sitemap.xml");
  expect(robots.match(/Disallow: \/console/g)).toHaveLength(5);
  for (const file of ["public/robots.txt", "public/sitemap.xml"])
    expect(existsSync(resolve(file)), file).toBe(false);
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
