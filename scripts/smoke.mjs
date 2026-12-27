#!/usr/bin/env node
// End to end over HTTP against the built control plane: demo event, proposal, rejection,
// audit. Run `pnpm build` first. Stops the server it starts, also when a step fails.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const ENTRY = fileURLToPath(new URL("../apps/control-plane/dist/index.js", import.meta.url));

/** Ends a child process, forcing it when it ignores SIGTERM. */
export async function stop(child, graceMs = 5_000) {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), graceMs);
  try {
    await exited;
  } finally {
    clearTimeout(force);
  }
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

/**
 * The control plane loads the repository `.env`, which never replaces a variable that is
 * already set. So everything the flow depends on is set here.
 */
function environment(port) {
  return {
    ...process.env,
    PORT: String(port),
    NODE_ENV: "development",
    EVENTFORGE_RUNTIME_MODE: "local",
    EVENTFORGE_HOST: "127.0.0.1",
    EVENTFORGE_DEMO_MODE: "true",
    EVENTFORGE_RUNNER: "demo",
    EVENTFORGE_STORE: "memory",
    EVENTFORGE_ALLOWED_REPOS: "eventforge/demo-service",
    EVENTFORGE_ALLOWED_ORIGINS: "http://localhost:5173",
    EVENTFORGE_API_TOKEN: "",
    EVENTFORGE_GITHUB_LOCAL_WEBHOOK: "false",
    EVENTFORGE_GITHUB_APP_ENABLED: "false",
    EVENTFORGE_BODY_LIMIT: "1048576",
    EVENTFORGE_RATE_LIMIT_PER_MINUTE: "600",
    EVENTFORGE_AGENT_RUNS_PER_HOUR: "20",
    EVENTFORGE_AGENT_CONCURRENCY: "2",
    EVENTFORGE_AGENT_QUEUE_LIMIT: "50",
    EVENTFORGE_NOTIFY_URL: "",
    EVENTFORGE_NOTIFY_SECRET: "",
    EVENTFORGE_TUNNEL_NAMING_KEY: "",
    EVENTFORGE_TUNNEL_BASE_DOMAIN: "",
    DATABASE_URL: "",
  };
}

async function until(description, probe, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe().catch(() => undefined);
    if (value) return value;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function smoke(base, child) {
  const request = async (path, body) => {
    const response = await fetch(new URL(path, base), {
      signal: AbortSignal.timeout(10_000),
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    assert.ok(response.ok, `${path} answered ${response.status}`);
    return response.json();
  };

  await until("the control plane", async () => {
    assert.equal(child.exitCode, null);
    return (await request("/health")).ok;
  });
  const { event } = await request("/events/demo", { provider: "github" });
  const proposal = await until("a pending proposal", async () =>
    (await request("/actions")).find(
      (action) => action.eventId === event.id && action.status === "pending",
    ),
  );
  const decided = await request(`/actions/${proposal.id}/decision`, {
    approved: false,
    version: proposal.version,
    reason: "Smoke test",
  });
  assert.equal(decided.status, "rejected");
  const audit = await request("/audit");
  assert.ok(
    audit.some((entry) => entry.kind === "approval" && entry.subjectId === proposal.id),
    "the rejection is not in the audit trail",
  );
}

async function main() {
  const port = await freePort();
  const child = spawn(process.execPath, [ENTRY], {
    env: environment(port),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output = `${output}${chunk}`.slice(-8_000);
    });
  // Last resort for an exit that skips the finally block.
  process.on("exit", () => child.kill("SIGKILL"));
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => void stop(child).finally(() => process.exit(1)));
  try {
    await smoke(`http://127.0.0.1:${port}`, child);
    console.log("Smoke passed: demo event, proposal, rejection and audit entry.");
  } catch (error) {
    console.error(output);
    throw error;
  } finally {
    await stop(child);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
