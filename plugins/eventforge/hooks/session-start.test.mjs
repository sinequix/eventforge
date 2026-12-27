// Run with: node --test plugins/eventforge/hooks/session-start.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("./session-start.mjs", import.meta.url));
const TOKEN = "test-token-value";

function run(env) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [HOOK],
      { env: { ...process.env, ...env } },
      (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })),
    );
  });
}

async function plane(t, routes) {
  const seen = [];
  const server = createServer((request, response) => {
    seen.push({ method: request.method, url: request.url, auth: request.headers.authorization });
    const [status, body] = routes[request.url] ?? [404, {}];
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const HEALTH = [200, { ok: true, service: "eventforge-control-plane" }];

function oneLine({ stdout, stderr }) {
  assert.equal(stdout.trim().split("\n").length, 1);
  assert.ok(!`${stdout}${stderr}`.includes(TOKEN));
  return stdout;
}

test("counts what waits, sends only GET, and prints no provider text or token", async (t) => {
  const { url, seen } = await plane(t, {
    "/health": HEALTH,
    "/actions": [200, [{ status: "pending", title: "secret title" }, { status: "approved" }]],
    "/forge": [200, [{ status: "validated" }]],
  });
  const line = oneLine(await run({ EVENTFORGE_API_URL: url, EVENTFORGE_API_TOKEN: TOKEN }));
  assert.match(line, /1 action\(s\), 1 connector draft\(s\)/);
  assert.ok(!line.includes("secret title"));
  assert.ok(seen.every((request) => request.method === "GET"));
  assert.equal(seen.find((request) => request.url === "/health").auth, undefined);
});

test("says so when the token is refused", async (t) => {
  const { url } = await plane(t, { "/health": HEALTH, "/actions": [401, {}] });
  const line = oneLine(await run({ EVENTFORGE_API_URL: url, EVENTFORGE_API_TOKEN: TOKEN }));
  assert.match(line, /check EVENTFORGE_API_TOKEN/);
});

test("says how to start a plane that does not answer", async () => {
  const line = oneLine(await run({ EVENTFORGE_API_URL: "http://127.0.0.1:1" }));
  assert.match(line, /not answering/);
  assert.match(line, /eventforge-standalone\.cjs/);
});

test("does not send the token over plain http to another host", async () => {
  const line = oneLine(
    await run({ EVENTFORGE_API_URL: "http://plane.example", EVENTFORGE_API_TOKEN: TOKEN }),
  );
  assert.match(line, /not checked/);
});
