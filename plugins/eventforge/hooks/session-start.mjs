// Read-only by design: this trusted-optional hook prints one line. It only sends GET requests,
// never starts processes or changes configuration, and always exits 0.
// Codex adds the line to the session context, so it holds counts and fixed text, never
// text from an event, a proposal, an error, or the token.
import { fileURLToPath } from "node:url";

// One budget for every request. It has to fit the 2 second limit in hooks.json.
const BUDGET_MS = 1000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

async function statusLine() {
  let url;
  try {
    url = new URL(process.env.EVENTFORGE_API_URL || "http://127.0.0.1:4310");
  } catch {
    return "EventForge: not checked, EVENTFORGE_API_URL is not a valid URL.";
  }
  const safe =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!safe || url.username || url.password) {
    return "EventForge: not checked, EVENTFORGE_API_URL must be https or loopback http, without credentials.";
  }

  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  const signal = AbortSignal.timeout(BUDGET_MS);
  const token = process.env.EVENTFORGE_API_TOKEN;
  const get = async (path, headers) => {
    const response = await fetch(`${base}${path}`, { headers, signal, redirect: "error" });
    if (!response.ok) throw Object.assign(new Error("refused"), { status: response.status });
    return response.json();
  };

  try {
    const health = await get("/health");
    if (health?.ok !== true || health.service !== "eventforge-control-plane")
      throw new Error("other");
  } catch {
    const bundle = fileURLToPath(new URL("../server/eventforge-standalone.cjs", import.meta.url));
    return (
      `EventForge: not answering at ${url.origin}. The eventforge MCP server starts a local plane; ` +
      `to start it yourself, run in a terminal: node "${bundle}"`
    );
  }

  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const count = async (path, status) => {
    const items = await get(path, headers);
    if (!Array.isArray(items)) throw new Error("not a list");
    return items.filter((item) => item?.status === status).length;
  };
  const [actions, drafts] = await Promise.allSettled([
    count("/actions", "pending"),
    count("/forge", "validated"),
  ]);
  const up = `EventForge: running at ${url.origin}.`;
  if (actions.status === "rejected") {
    const refused = actions.reason?.status === 401 || actions.reason?.status === 403;
    return `${up} Pending approvals unavailable${refused ? "; check EVENTFORGE_API_TOKEN" : ""}.`;
  }
  const connectors =
    drafts.status === "fulfilled"
      ? `${drafts.value} connector draft(s)`
      : "connector drafts unknown";
  return `${up} Waiting for approval: ${actions.value} action(s), ${connectors}.`;
}

try {
  console.log(await statusLine());
} catch {
  // A status line must never block or fail a Codex session.
}
process.exitCode = 0;
