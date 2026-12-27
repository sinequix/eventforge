#!/usr/bin/env node
// Read-only report of what a local EventForge setup has and lacks: `pnpm run doctor`.
// It sends GET requests only, starts no service, and never prints a secret: every line is
// built from fixed text, allowlisted words, numbers and the control-plane origin.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import * as util from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const MINIMUM_NODE = [22, 17];
const DEFAULT_URL = "http://127.0.0.1:4310";

function ok(name, detail) {
  return { level: "ok", name, detail };
}
function warn(name, detail) {
  return { level: "warn", name, detail };
}
function fail(name, detail) {
  return { level: "fail", name, detail };
}

function checkNode(version) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [wantMajor, wantMinor] = MINIMUM_NODE;
  return major > wantMajor || (major === wantMajor && minor >= wantMinor)
    ? ok("Node.js", `${major}.${minor}`)
    : fail("Node.js", `${major}.${minor}; ${wantMajor}.${wantMinor} or newer is required`);
}

/** The control plane loads the repository `.env`; the process environment wins over it. */
function settings(env, readText, root) {
  const text = readText(join(root, ".env"));
  return { ...(text && util.parseEnv ? util.parseEnv(text) : {}), ...env };
}

function planeUrl(value) {
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password)
      return url;
  } catch {
    // Reported by the caller without echoing the value.
  }
  return undefined;
}

function isLoopback(hostname) {
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname);
}

async function get(send, url, headers = {}) {
  try {
    return await send(url, { headers, redirect: "manual", signal: AbortSignal.timeout(3_000) });
  } catch {
    return undefined;
  }
}

async function json(response) {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** A plane may tell callers without a token less, so a missing detail is not an error. */
const oneOf = (value, allowed) => {
  if (value === undefined) return "not reported";
  return allowed.includes(value) ? value : "unrecognized";
};

/** The port the control plane listens on, or undefined when `PORT` is unset or unusable. */
function listenPort(value) {
  const port = Number(value);
  return /^\d+$/.test(value ?? "") && port > 0 && port < 65_536 ? port : undefined;
}

/**
 * `PORT` moves the control plane but not the clients, which read `EVENTFORGE_API_URL`.
 * Only a loopback URL is compared: another host's port says nothing about this setting.
 */
function checkPort(config, url) {
  if (!config.PORT) return [];
  const port = listenPort(config.PORT);
  if (!port) return [warn("Port", "PORT is not a port number")];
  const used = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  return config.EVENTFORGE_API_URL && isLoopback(url.hostname) && used !== port
    ? [
        warn(
          "Port",
          `PORT is ${port}, and EVENTFORGE_API_URL points at ${used}: clients miss the plane`,
        ),
      ]
    : [];
}

async function checkPlane(config, send) {
  const fallback = listenPort(config.PORT);
  const url = planeUrl(
    config.EVENTFORGE_API_URL || (fallback ? `http://127.0.0.1:${fallback}` : DEFAULT_URL),
  );
  if (!url) return [fail("Control plane", "EVENTFORGE_API_URL is not a usable http(s) URL")];
  const port = checkPort(config, url);

  const health = await get(send, new URL("/health", url));
  const body = health?.ok ? await json(health) : undefined;
  if (body?.service !== "eventforge-control-plane")
    return [...port, fail("Control plane", `no healthy EventForge control plane at ${url.origin}`)];

  const results = [
    ...port,
    ok(
      "Control plane",
      `healthy at ${url.origin}, ${oneOf(body.runtime, ["local", "remote", "test"])} mode`,
    ),
    ok("Runner", oneOf(body.runner, ["demo", "codex"])),
  ];

  const token = config.EVENTFORGE_API_TOKEN?.trim();
  const protectedUrl = new URL("/workflows", url);
  const anonymous = await get(send, protectedUrl);
  await anonymous?.body?.cancel();
  if (anonymous?.status === 200)
    results.push(ok("API token", "the control plane does not require one"));
  else if (anonymous?.status !== 401) results.push(warn("API token", "could not be checked"));
  else if (!token) results.push(fail("API token", "required, and EVENTFORGE_API_TOKEN is not set"));
  else if (url.protocol === "http:" && !isLoopback(url.hostname))
    results.push(fail("API token", "not sent: plain http is only used for a loopback host"));
  else {
    const authorized = await get(send, protectedUrl, { authorization: `Bearer ${token}` });
    await authorized?.body?.cancel();
    results.push(
      authorized?.status === 200
        ? ok("API token", "set and accepted")
        : fail("API token", "set and not accepted"),
    );
  }

  const headers =
    token && (url.protocol === "https:" || isLoopback(url.hostname))
      ? { authorization: `Bearer ${token}` }
      : {};
  const relay = await get(send, new URL("/relay", url), headers);
  const status = relay?.ok ? await json(relay) : undefined;
  results.push(checkRelay(status, config.EVENTFORGE_GITHUB_LOCAL_WEBHOOK === "true"));
  return results;
}

/** `expected` is true when the control plane was asked to start the relay with itself. */
function checkRelay(status, expected) {
  switch (status?.state) {
    case undefined:
      return warn("Relay", "status is not available");
    case "ready":
      return ok("Relay", "ready");
    case "starting":
      return warn("Relay", "starting; run this again in a few seconds");
    case "failed":
      return fail("Relay", "failed; see the control plane log, then restart the relay");
    case "stopped":
      return expected
        ? fail("Relay", "stopped, although EVENTFORGE_GITHUB_LOCAL_WEBHOOK is true")
        : warn("Relay", "stopped; no provider delivery reaches this machine");
    default:
      return warn("Relay", "unrecognized state");
  }
}

async function checkWebhook(config, readText, root, run, githubReady) {
  const results = [
    config.GITHUB_WEBHOOK_SECRET
      ? ok("Webhook secret", "GITHUB_WEBHOOK_SECRET is set")
      : warn("Webhook secret", "GITHUB_WEBHOOK_SECRET is not set"),
  ];
  let stored;
  try {
    stored = JSON.parse(readText(join(root, ".eventforge", "github-local-webhook.json")) || "null");
  } catch {
    return [...results, warn("GitHub webhook", "the local webhook record is unreadable")];
  }
  const valid =
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(stored?.repository) &&
    Number.isInteger(stored?.hookId);
  if (!valid) return [...results, warn("GitHub webhook", "none registered from this checkout yet")];
  if (!githubReady)
    return [...results, warn("GitHub webhook", "registered; gh is needed to check it")];
  const reply = await run("gh", [
    "api",
    "--method",
    "GET",
    `repos/${stored.repository}/hooks/${stored.hookId}`,
    "--jq",
    "[.active, .last_response.code] | @json",
  ]);
  let state;
  try {
    state = reply.ok ? JSON.parse(reply.stdout) : undefined;
  } catch {
    state = undefined;
  }
  if (!Array.isArray(state))
    return [...results, warn("GitHub webhook", "registered, but GitHub did not return it")];
  const [active, code] = state;
  const delivery = Number.isInteger(code) ? `last delivery ${code}` : "no delivery yet";
  const healthy = active === true && (code === null || (code >= 200 && code < 300));
  return [
    ...results,
    (healthy ? ok : warn)("GitHub webhook", `${active ? "active" : "inactive"}, ${delivery}`),
  ];
}

const BUILD_OUTPUT = [
  ["core", ["packages", "core", "dist", "index.js"]],
  ["control plane", ["apps", "control-plane", "dist", "index.js"]],
  ["console", ["apps", "console", "dist", "index.html"]],
];

function checkBuild(readText, root) {
  const missing = BUILD_OUTPUT.filter(([, path]) => !readText(join(root, ...path))).map(
    ([name]) => name,
  );
  return missing.length
    ? warn("Build output", `missing for ${missing.join(", ")}; run pnpm build`)
    : ok("Build output", "present");
}

/** Says whether the key is there, never what it is. */
function checkKey(config, results) {
  if (config.OPENAI_API_KEY) return ok("OpenAI key", "OPENAI_API_KEY is set");
  const codex =
    config.EVENTFORGE_RUNNER === "codex" ||
    results.some((result) => result.name === "Runner" && result.detail === "codex");
  return codex
    ? warn("OpenAI key", "OPENAI_API_KEY is not set; the Codex runner then needs a Codex login")
    : ok("OpenAI key", "OPENAI_API_KEY is not set; only the Codex runner uses it");
}

/** The desktop app serves its local memory on a fixed loopback port. */
async function checkDaemonPort(listening, send) {
  if (!(await listening(4311))) return ok("Port 4311", "free for the desktop memory service");
  const response = await get(send, "http://127.0.0.1:4311/health");
  const body = response?.ok ? await json(response) : undefined;
  return body?.storage === "sqlite"
    ? ok("Port 4311", "in use by the desktop app's memory service")
    : warn("Port 4311", "taken by another program; the desktop app runs without local memory");
}

export async function diagnose({
  env,
  send,
  run,
  readText,
  root,
  nodeVersion,
  listening = async () => false,
}) {
  const config = settings(env, readText, root);
  const installed = (await run("gh", ["--version"])).ok;
  const signedIn = installed && (await run("gh", ["auth", "status"])).ok;
  const cloudflared = (await run(config.EVENTFORGE_CLOUDFLARED_BIN || "cloudflared", ["--version"]))
    .ok;
  const codex = (await run("codex", ["--version"])).ok;
  const plane = await checkPlane(config, send);
  return [
    checkNode(nodeVersion),
    codex
      ? ok("Codex CLI", "installed")
      : warn("Codex CLI", "not found; needed to register the MCP server and to sign in to Codex"),
    signedIn
      ? ok("GitHub CLI", "installed and signed in")
      : warn("GitHub CLI", installed ? "installed, not signed in" : "not installed"),
    cloudflared
      ? ok("cloudflared", "installed")
      : warn("cloudflared", "not found; the GitHub relay needs it"),
    checkKey(config, plane),
    checkBuild(readText, root),
    await checkDaemonPort(listening, send),
    ...plane,
    ...(await checkWebhook(config, readText, root, run, signedIn)),
  ];
}

function listening(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000 }, (error, stdout) =>
      resolve({ ok: !error, stdout: String(stdout) }),
    );
  });
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Lines for a person, or with `--json` one JSON document and nothing else. */
export function format(results, asJson) {
  if (asJson)
    return JSON.stringify(
      { ok: !results.some((result) => result.level === "fail"), results },
      null,
      2,
    );
  return results
    .map(({ level, name, detail }) => `${level.toUpperCase().padEnd(4)}  ${name}: ${detail}`)
    .join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const results = await diagnose({
    listening,
    env: process.env,
    send: fetch,
    run,
    readText,
    root: fileURLToPath(new URL("..", import.meta.url)),
    nodeVersion: process.versions.node,
  });
  console.log(format(results, process.argv.includes("--json")));
  process.exitCode = results.some((result) => result.level === "fail") ? 1 : 0;
}
