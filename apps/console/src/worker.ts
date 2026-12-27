import { isLoopbackHost, removeAhrefsTag } from "../scripts/analytics-rules.mjs";
import { CODEX_INSTALL_COMMAND } from "../scripts/install-command.mjs";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetsBinding;
  // When set, /api/* is proxied here so the browser sees a same-origin request
  // and the session cookie can stay SameSite=Strict.
  API_ORIGIN?: string;
}

const HSTS_HEADER = "max-age=31536000; includeSubDomains";

const securityHeaders = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  "permissions-policy": "camera=(), geolocation=(), microphone=()",
  "referrer-policy": "no-referrer",
  "strict-transport-security": HSTS_HEADER,
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

// Added next to the policy from _headers, and browsers enforce both, so this can
// only narrow it: no analytics script may run on the console, including one the
// edge injects into the HTML.
const consoleScriptPolicy = "script-src 'self' https://challenges.cloudflare.com";

function withHsts(headers: Headers): Headers {
  if (!headers.has("strict-transport-security")) {
    headers.set("strict-transport-security", HSTS_HEADER);
  }
  return headers;
}

export function isConsolePath(pathname: string): boolean {
  return pathname === "/console" || pathname.startsWith("/console/");
}

const agentMarkdown = `# EventForge

EventForge is the operational control plane for every hook, from receipt to verified outcome.

## Public resources

- Product overview: https://eventforge.dev/
- Configuration guide: https://github.com/sinequix/eventforge/blob/master/workfiles/CONFIGURATION.md
- Source repository: https://github.com/sinequix/eventforge
- API catalog: https://eventforge.dev/.well-known/api-catalog
- MCP server card: https://eventforge.dev/.well-known/mcp/server-card.json
- Agent client manifest: https://eventforge.dev/.well-known/agent-client.json
- Agent Skills index: https://eventforge.dev/.well-known/agent-skills/index.json

## Operating surfaces

EventForge provides a local, credential-free MCP server. The hosted MCP endpoint is a read-only demo with sample data, and hosted customer operations are gated. The local launcher is installed with:

${CODEX_INSTALL_COMMAND}

The hosted console is sign-in gated. Public pages and discovery metadata contain no customer payloads or secrets.
`;

const robotsTxt = `User-agent: *
Allow: /
Disallow: /console
Disallow: /api

User-agent: GPTBot
Allow: /
Disallow: /console
Disallow: /api

User-agent: OAI-SearchBot
Allow: /
Disallow: /console
Disallow: /api

User-agent: Claude-Web
Allow: /
Disallow: /console
Disallow: /api

User-agent: Google-Extended
Allow: /
Disallow: /console
Disallow: /api

Content-Signal: ai-train=no, search=yes, ai-input=yes
Sitemap: https://eventforge.dev/sitemap.xml
`;

const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://eventforge.dev/</loc>
    <changefreq>weekly</changefreq>
  </url>
  <url>
    <loc>https://eventforge.dev/features</loc>
    <changefreq>weekly</changefreq>
  </url>
  <url>
    <loc>https://eventforge.dev/waitlist</loc>
    <changefreq>weekly</changefreq>
  </url>
  <url>
    <loc>https://eventforge.dev/ai-info</loc>
    <changefreq>weekly</changefreq>
  </url>
</urlset>
`;

const homepageLinks = [
  '<https://eventforge.dev/sitemap.xml>; rel="sitemap"',
  '<https://eventforge.dev/.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
  '<https://github.com/sinequix/eventforge/blob/master/workfiles/CONFIGURATION.md>; rel="service-doc"; type="text/markdown"',
  '<https://api.eventforge.dev/health>; rel="status"',
].join(", ");

function markdownResponse(): Response {
  return new Response(agentMarkdown, {
    headers: {
      ...securityHeaders,
      "cache-control": "public, max-age=300",
      "content-type": "text/markdown; charset=utf-8",
      link: homepageLinks,
      vary: "Accept",
    },
  });
}

// Analytics config is a static asset, so a build that forgot to blank it would
// ship the production PostHog key and GA4 id to a non-production host. The
// hostname check means no build step can bypass it.
export function isPreProductionHost(hostname: string): boolean {
  return hostname !== "eventforge.dev" && hostname !== "www.eventforge.dev";
}

const disabledAnalyticsConfig = JSON.stringify({
  posthogKey: "",
  posthogHost: "",
  gaMeasurementId: "",
});

const UPSTREAM_TIMEOUT_MS = 15_000;

function badGateway(): Response {
  return new Response(
    JSON.stringify({
      type: "about:blank",
      title: "Bad Gateway",
      status: 502,
      code: "UPSTREAM_UNAVAILABLE",
      detail: "The service is temporarily unavailable. Try again shortly.",
    }),
    {
      status: 502,
      headers: { ...securityHeaders, "content-type": "application/problem+json; charset=utf-8" },
    },
  );
}

// One attempt only: most of these requests are not safe to repeat.
async function fetchUpstream(request: Request): Promise<Response> {
  const abort = new AbortController();
  // Covers the wait for a response, not the time to stream its body.
  const timer = setTimeout(() => abort.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: abort.signal });
    // 520 to 530 are the edge's own error pages for an unreachable origin.
    return response.status >= 520 && response.status <= 530 ? badGateway() : response;
  } catch {
    return badGateway();
  } finally {
    clearTimeout(timer);
  }
}

// The static HTML carries the Ahrefs tag for its crawler. The console and
// loopback hosts get the document without it.
async function withoutAnalyticsTag(request: Request, env: Env): Promise<Response> {
  // The asset validators describe the HTML with the tag. Ignore the browser's and
  // send none, so a copy that still has the tag is never revalidated into use.
  const requestHeaders = new Headers(request.headers);
  for (const name of ["if-none-match", "if-modified-since", "range"]) requestHeaders.delete(name);
  const response = await route(new Request(request, { headers: requestHeaders }), env);
  if (!response.headers.get("content-type")?.includes("text/html")) return response;

  const headers = new Headers(response.headers);
  for (const name of ["etag", "last-modified", "content-length"]) headers.delete(name);
  const body = request.method === "HEAD" ? null : removeAhrefsTag(await response.text());
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// The build names everything under /assets/ by its content, so it never changes.
// HTML is never cached this way.
function isHashedAsset(pathname: string, response: Response): boolean {
  return (
    pathname.startsWith("/assets/") &&
    (response.status === 200 || response.status === 304) &&
    !response.headers.get("content-type")?.includes("text/html")
  );
}

// Ask for "/", because the assets binding redirects /index.html there.
function appShell(url: URL, request: Request): Request {
  return new Request(new URL("/", url), request);
}

const notFoundDocument = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Page not found · EventForge</title>
<style>body{margin:0;min-height:100vh;display:grid;place-content:center;gap:12px;padding:24px;background:#10151a;color:#f4efe4;font:16px/1.5 system-ui,sans-serif;text-align:center}a{color:#b9f7d0}</style></head>
<body><h1>Page not found</h1><p>There is nothing at this address.</p><p><a href="/">Go to the EventForge home page</a></p></body>
</html>
`;

function notFound(request: Request): Response {
  return new Response(request.method === "HEAD" ? null : notFoundDocument, {
    status: 404,
    headers: { ...securityHeaders, "content-type": "text/html; charset=utf-8" },
  });
}

// The console and the API keep their paths as written.
function trailingSlashRedirect(request: Request, url: URL): Response | undefined {
  const { pathname } = url;
  if (pathname === "/" || !pathname.endsWith("/")) return;
  if (request.method !== "GET" && request.method !== "HEAD") return;
  if (pathname.startsWith("/console/") || pathname.startsWith("/api/")) return;
  // Setting the path on the full URL keeps the host, so "//host/" stays local.
  const target = new URL(url);
  target.pathname = pathname.replace(/\/+$/, "") || "/";
  return new Response(null, {
    status: 301,
    headers: { ...securityHeaders, location: target.href },
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const redirect = trailingSlashRedirect(request, url);
  if (redirect) return redirect;

  // Same-origin proxy for the auth/API surface. Keeping this on the console
  // origin is what lets the session cookie be SameSite=Strict instead of a
  // cross-site None cookie.
  if (url.pathname.startsWith("/api/") && env.API_ORIGIN) {
    const upstream = new URL(url.pathname + url.search, env.API_ORIGIN);
    const proxied = new Request(upstream, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      redirect: "manual",
    });
    proxied.headers.set("x-forwarded-host", url.hostname);
    return fetchUpstream(proxied);
  }

  if (isConsolePath(url.pathname)) {
    // Every console route is the same document, rendered on the client. The
    // address bar keeps the deep link.
    const response = await env.ASSETS.fetch(appShell(url, request));
    const headers = withHsts(new Headers(response.headers));
    headers.append("content-security-policy", consoleScriptPolicy);
    headers.set("referrer-policy", "strict-origin");
    headers.set("x-robots-tag", "noindex, nofollow");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  // Serve the prerendered document at the canonical path. The assets binding
  // would otherwise 307 /ai-info to /ai-info/.
  if (url.pathname === "/ai-info") {
    return env.ASSETS.fetch(new Request(new URL("/ai-info/", url), { method: "GET" }));
  }

  if (url.pathname === "/analytics-config.json" && isPreProductionHost(url.hostname)) {
    return new Response(disabledAnalyticsConfig, {
      headers: {
        ...securityHeaders,
        "cache-control": "no-store",
        "content-type": "application/json; charset=utf-8",
      },
    });
  }

  if (url.pathname === "/robots.txt") {
    return new Response(robotsTxt, {
      headers: {
        ...securityHeaders,
        "cache-control": "public, max-age=300",
        "content-type": "text/plain; charset=utf-8",
      },
    });
  }
  if (["/sitemap.xml", "/sitemap-index.xml", "/sitemap_index.xml"].includes(url.pathname)) {
    return new Response(sitemapXml, {
      headers: {
        ...securityHeaders,
        "cache-control": "public, max-age=300",
        "content-type": "application/xml; charset=utf-8",
      },
    });
  }
  if (url.pathname === "/" && request.headers.get("accept")?.includes("text/markdown")) {
    return markdownResponse();
  }

  const response = await env.ASSETS.fetch(request);
  if (response.status === 404) return notFound(request);
  const headers = withHsts(new Headers(response.headers));
  if (url.pathname === "/") {
    headers.set("link", homepageLinks);
    // The same address also answers in Markdown.
    headers.append("vary", "Accept");
  }
  if (isHashedAsset(url.pathname, response)) {
    headers.set("cache-control", "public, max-age=31536000, immutable");
  }
  if (url.pathname === "/.well-known/api-catalog") {
    headers.set("content-type", "application/linkset+json; charset=utf-8");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { hostname, pathname } = new URL(request.url);
    const analyticsFree =
      !pathname.startsWith("/api/") && (isConsolePath(pathname) || isLoopbackHost(hostname));
    return analyticsFree ? withoutAnalyticsTag(request, env) : route(request, env);
  },
};
