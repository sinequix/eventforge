import { isLoopbackHost, removeAhrefsTag } from "../scripts/analytics-rules.mjs";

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

EventForge provides a local, credential-free MCP server for development and a hosted API for authenticated production operations. The local launcher is installed with:

codex mcp add eventforge -- npx -y --package github:sinequix/eventforge eventforge-mcp

The hosted console and remote MCP transport are intentionally sign-in gated. Public pages and discovery metadata contain no customer payloads or secrets.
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

const oauthAuthorizationServer = JSON.stringify({
  issuer: "https://eventforge.dev",
  authorization_endpoint: "https://api.eventforge.dev/oauth/authorize",
  token_endpoint: "https://api.eventforge.dev/oauth/token",
  jwks_uri: "https://api.eventforge.dev/.well-known/jwks.json",
  grant_types_supported: ["authorization_code", "refresh_token"],
  response_types_supported: ["code"],
  code_challenge_methods_supported: ["S256"],
  scopes_supported: ["eventforge:read", "eventforge:operate", "eventforge:approve"],
  agent_auth: {
    skill: "https://eventforge.dev/auth.md",
    register_uri: "https://api.eventforge.dev/oauth/register",
    identity_types_supported: ["user", "service", "anonymous"],
    credential_types_supported: ["oauth2-bearer", "api-key"],
    claims_supported: ["sub", "workspace_id", "scopes"],
    claim_uri: "https://api.eventforge.dev/oauth/claims",
    revocation_uri: "https://api.eventforge.dev/oauth/revoke",
    anonymous: {
      credential_types_supported: ["api-key"],
      claim_uri: "https://api.eventforge.dev/oauth/claims",
    },
    registration_methods: [
      {
        type: "oauth2-authorization-code",
        register_uri: "https://api.eventforge.dev/oauth/register",
        identity_type: "service",
        credential_type: "oauth2-bearer",
        token_endpoint: "https://api.eventforge.dev/oauth/token",
      },
      {
        type: "api-key",
        register_uri: "https://api.eventforge.dev/oauth/register",
        identity_type: "service",
        credential_type: "api-key",
      },
    ],
  },
});

const homepageLinks = [
  '<https://eventforge.dev/sitemap.xml>; rel="sitemap"',
  '<https://eventforge.dev/.well-known/api-catalog>; rel="service-desc"; type="application/linkset+json"',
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

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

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
    // Pass the original request: `not_found_handling: single-page-application`
    // serves index.html for /console. Fetching /index.html directly would be
    // redirected to / by the assets binding.
    const response = await env.ASSETS.fetch(request);
    const headers = withHsts(new Headers(response.headers));
    headers.append("content-security-policy", consoleScriptPolicy);
    headers.set("referrer-policy", "strict-origin");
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
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    return new Response(oauthAuthorizationServer, {
      headers: {
        ...securityHeaders,
        "cache-control": "public, max-age=300",
        "content-type": "application/json; charset=utf-8",
      },
    });
  }

  if (url.pathname === "/" && request.headers.get("accept")?.includes("text/markdown")) {
    return markdownResponse();
  }

  const response = await env.ASSETS.fetch(request);
  if (
    url.pathname !== "/" &&
    url.pathname !== "/.well-known/api-catalog" &&
    url.pathname !== "/.well-known/openid-configuration" &&
    url.pathname !== "/.well-known/oauth-authorization-server" &&
    url.pathname !== "/.well-known/oauth-protected-resource" &&
    url.pathname !== "/waitlist"
  ) {
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: withHsts(new Headers(response.headers)),
    });
  }

  const headers = withHsts(new Headers(response.headers));
  if (url.pathname === "/") headers.set("link", homepageLinks);
  if (url.pathname === "/.well-known/api-catalog") {
    headers.set("content-type", "application/linkset+json; charset=utf-8");
  }
  if (url.pathname === "/.well-known/oauth-protected-resource") {
    headers.set("content-type", "application/json; charset=utf-8");
  }
  if (url.pathname === "/.well-known/openid-configuration") {
    headers.set("content-type", "application/json; charset=utf-8");
  }
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    headers.set("content-type", "application/json; charset=utf-8");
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
