import assert from "node:assert/strict";
import { join } from "node:path";
import { diagnose, format } from "./doctor.mjs";

const TOKEN = "sentinel-api-token-0123456789";
const SECRET = "sentinel-webhook-secret";

function setup({ env = {}, requireToken = false, run, files = {}, relay = "ready" } = {}) {
  const requests = [];
  const send = async (url, init) => {
    requests.push({ url: String(url), init });
    const path = new URL(url).pathname;
    if (path === "/health")
      return Response.json({
        service: "eventforge-control-plane",
        runtime: "local",
        runner: TOKEN,
      });
    if (requireToken && init.headers.authorization !== `Bearer ${TOKEN}`)
      return new Response(SECRET, { status: 401 });
    return Response.json({ state: relay, endpoint: SECRET });
  };
  return {
    requests,
    results: diagnose({
      env,
      send,
      run: run ?? (async () => ({ ok: true, stdout: "[true,202]" })),
      readText: (path) => files[path] ?? "",
      root: "/repo",
      nodeVersion: "24.1.0",
    }),
  };
}

const level = (results, name) => results.find((result) => result.name === name)?.level;

// A healthy setup: reads .env, only sends GET, and prints no secret.
{
  const files = {
    [join("/repo", ".env")]: `EVENTFORGE_API_TOKEN=${TOKEN}\nGITHUB_WEBHOOK_SECRET=${SECRET}\n`,
    [join("/repo", ".eventforge", "github-local-webhook.json")]: JSON.stringify({
      repository: "owner/name",
      hookId: 7,
      publicUrl: SECRET,
    }),
    [join("/repo", "packages", "core", "dist", "index.js")]: "built",
    [join("/repo", "apps", "control-plane", "dist", "index.js")]: "built",
    [join("/repo", "apps", "console", "dist", "index.html")]: "built",
  };
  const { results, requests } = setup({ requireToken: true, files });
  const report = await results;
  assert.ok(
    report.every((result) => result.level === "ok"),
    JSON.stringify(report),
  );
  assert.doesNotMatch(JSON.stringify(report), /sentinel/);
  assert.ok(requests.every(({ init }) => init.method === undefined && init.redirect === "manual"));
}

// The key is never printed, missing details are tolerated, and --json is only JSON.
{
  const results = await setup({ env: { OPENAI_API_KEY: SECRET, EVENTFORGE_RUNNER: "codex" } })
    .results;
  assert.equal(level(results, "OpenAI key"), "ok");
  assert.equal(level(results, "Build output"), "warn");
  assert.doesNotMatch(format(results, false) + format(results, true), /sentinel/);
  assert.deepEqual(JSON.parse(format(results, true)).results, results);
  assert.equal(
    level(await setup({ env: { EVENTFORGE_RUNNER: "codex" } }).results, "OpenAI key"),
    "warn",
  );

  const quiet = await diagnose({
    env: {},
    send: async (url) =>
      Response.json(new URL(url).port === "4311" ? {} : { service: "eventforge-control-plane" }),
    run: async () => ({ ok: false, stdout: "" }),
    readText: () => "",
    root: "/repo",
    nodeVersion: "24.1.0",
    listening: async () => true,
  });
  assert.equal(quiet.find((result) => result.name === "Runner")?.detail, "not reported");
  assert.equal(level(quiet, "Port 4311"), "warn");
  assert.equal(level(quiet, "Codex CLI"), "warn");
}

// A broken or stopped relay is not reported as fine.
{
  const relayLevel = async (relay, env) => level(await setup({ relay, env }).results, "Relay");
  assert.equal(await relayLevel("ready"), "ok");
  assert.equal(await relayLevel("starting"), "warn");
  assert.equal(await relayLevel("stopped"), "warn");
  assert.equal(await relayLevel("failed"), "fail");
  assert.equal(await relayLevel("stopped", { EVENTFORGE_GITHUB_LOCAL_WEBHOOK: "true" }), "fail");
  assert.equal(await relayLevel(SECRET), "warn");
}

// PORT is honoured, and a loopback URL that disagrees with it is called out.
{
  const moved = setup({ env: { PORT: "5000" } });
  assert.equal(level(await moved.results, "Port"), undefined);
  assert.ok(moved.requests[0].url.startsWith("http://127.0.0.1:5000/"));

  const env = { PORT: "5000", EVENTFORGE_API_URL: "http://127.0.0.1:4310" };
  assert.equal(level(await setup({ env }).results, "Port"), "warn");
  env.EVENTFORGE_API_URL = "https://plane.example";
  assert.equal(level(await setup({ env }).results, "Port"), undefined);
  assert.equal(level(await setup({ env: { PORT: SECRET } }).results, "Port"), "warn");
}

// The token never leaves over plain http to another host.
{
  const env = { EVENTFORGE_API_URL: "http://plane.example", EVENTFORGE_API_TOKEN: TOKEN };
  const { results, requests } = setup({ env, requireToken: true });
  assert.equal(level(await results, "API token"), "fail");
  assert.ok(requests.every(({ init }) => init.headers.authorization === undefined));
}

// Missing tools and token are reported, and a bad URL is not echoed.
{
  const run = async () => ({ ok: false, stdout: SECRET });
  const report = await setup({ run, requireToken: true }).results;
  assert.equal(level(report, "GitHub CLI"), "warn");
  assert.equal(level(report, "cloudflared"), "warn");
  assert.equal(level(report, "API token"), "fail");
  assert.doesNotMatch(JSON.stringify(report), /sentinel/);

  const bad = await setup({ env: { EVENTFORGE_API_URL: `http://user:${TOKEN}@x` } }).results;
  assert.equal(level(bad, "Control plane"), "fail");
  assert.doesNotMatch(JSON.stringify(bad), /sentinel/);
}
