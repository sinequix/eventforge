export interface ControlPlaneOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
}

export type ControlPlaneRequest = (
  path: unknown,
  init: unknown,
) => Promise<{ ok: boolean; status: number; body: string }>;

const INVALID_BASE_URL = "EVENTFORGE_API_URL must be an http or https URL without credentials.";

function parseBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(INVALID_BASE_URL);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
    throw new Error(INVALID_BASE_URL);
  return url;
}

// The parsed hostname is already canonical: lower case, IPv4 in dotted form, IPv6 bracketed.
function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname);
}

// URL parsing reads a backslash as "/" and drops tabs and newlines, so any of them can turn a
// path into a host. Resolving and comparing the origin is the final check.
function resolvePath(path: unknown, base: URL): URL {
  if (
    typeof path === "string" &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    // eslint-disable-next-line no-control-regex
    !/[\\\u0000-\u0020\u007f]/.test(path)
  ) {
    const url = new URL(path, base);
    if (url.origin === base.origin) return url;
  }
  throw new Error("Invalid EventForge API path.");
}

export function createControlPlaneRequest(options: ControlPlaneOptions): ControlPlaneRequest {
  const base = parseBaseUrl(options.baseUrl);
  const token = options.token?.trim();
  // Checked here because the Headers error for an invalid value quotes the value.
  if (token && !/^[\u0021-\u007e]+(?: [\u0021-\u007e]+)*$/.test(token))
    throw new Error("EVENTFORGE_API_TOKEN contains characters that are not allowed.");
  if (token && base.protocol === "http:" && !isLoopback(base.hostname))
    throw new Error(
      "EVENTFORGE_API_TOKEN is only sent over plain HTTP to a loopback host. Use https.",
    );
  const send = options.fetch ?? fetch;
  return async (path, init) => {
    const url = resolvePath(path, base);
    const options =
      init && typeof init === "object"
        ? (init as { method?: unknown; body?: unknown; headers?: unknown })
        : {};
    const method = options.method === undefined ? "GET" : String(options.method).toUpperCase();
    // PATCH only switches a workflow on or off. The path is matched as sent, so nothing that
    // URL parsing would rewrite into it is accepted.
    const patch =
      method === "PATCH" &&
      typeof path === "string" &&
      /^\/workflows\/[A-Za-z0-9_-]+\/enabled$/.test(path);
    if (method !== "GET" && method !== "POST" && !patch)
      throw new Error("Unsupported EventForge API method.");
    if (options.body !== undefined && typeof options.body !== "string")
      throw new Error("Invalid EventForge API body.");
    if (typeof options.body === "string" && Buffer.byteLength(options.body) > 1_048_576)
      throw new Error("EventForge API body exceeds the 1 MiB desktop limit.");
    const suppliedHeaders =
      options.headers && typeof options.headers === "object"
        ? (options.headers as Record<string, unknown>)
        : {};
    const headers: Record<string, string> = {};
    for (const name of ["content-type", "idempotency-key"]) {
      const value = suppliedHeaders[name];
      if (typeof value === "string") headers[name] = value;
    }
    if (token) headers.authorization = `Bearer ${token}`;
    try {
      // A redirect is returned as is: following it could leave the configured origin.
      const response = await send(url, {
        method,
        body: options.body as string | undefined,
        headers,
        redirect: "manual",
      });
      const text = await response.text();
      return {
        ok: response.ok,
        status: response.status,
        // A short token can occur in ordinary data, which replacing it would corrupt.
        body: token && token.length >= 16 ? text.replaceAll(token, "[redacted]") : text,
      };
    } catch {
      // The rejection crosses IPC, so nothing from the underlying error is passed on.
      throw new Error("Unable to reach the EventForge control plane.");
    }
  };
}
