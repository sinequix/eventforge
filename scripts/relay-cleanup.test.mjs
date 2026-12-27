import assert from "node:assert/strict";
import { join } from "node:path";
import { cleanup } from "./relay-cleanup.mjs";

const URL_ = "https://a.trycloudflare.com/webhooks/github";
const primary = join("/repo", ".eventforge", "github-local-webhook.json");
const legacy = join("/repo", "apps", "control-plane", ".eventforge", "github-local-webhook.json");
const record = (extra = {}) =>
  JSON.stringify({ repository: "owner/name", hookId: 7, publicUrl: URL_, ...extra });

async function scenario({
  files = { [primary]: record() },
  get = { ok: true, stdout: `${URL_}\n`, stderr: "" },
  del = { ok: true, stdout: "", stderr: "" },
  answer = "yes",
  interactive = true,
} = {}) {
  const calls = [];
  const removed = [];
  const lines = [];
  const code = await cleanup({
    root: "/repo",
    run: async (_command, args) => {
      calls.push(`${args[2]} ${args[3]}`);
      return args[2] === "GET" ? get : del;
    },
    readText: (path) => files[path] ?? "",
    remove: (path) => removed.push(path),
    ask: async () => answer,
    interactive,
    log: (line) => lines.push(line),
  });
  return { code, calls, removed, output: lines.join("\n") };
}

const read = "GET repos/owner/name/hooks/7";
const destroy = "DELETE repos/owner/name/hooks/7";
const gone = { ok: false, stdout: "", stderr: "gh: Not Found (HTTP 404)" };

// The recorded hook and both of its records go, after it was shown.
{
  const result = await scenario({ files: { [primary]: record(), [legacy]: record() } });
  assert.equal(result.code, 0);
  assert.deepEqual(result.calls, [read, destroy]);
  assert.deepEqual(result.removed, [primary, legacy]);
  assert.match(result.output, /DELETE {2}webhook 7 of owner\/name/);
}

// Without a yes, or without a terminal, nothing changes.
for (const options of [{ answer: "y" }, { interactive: false }]) {
  const result = await scenario(options);
  assert.equal(result.code, 1);
  assert.deepEqual(result.calls, [read]);
  assert.deepEqual(result.removed, []);
}

// A hook that points elsewhere is someone else's by now.
{
  const result = await scenario({ get: { ok: true, stdout: "https://other.example", stderr: "" } });
  assert.deepEqual(result.calls, [read]);
  assert.deepEqual(result.removed, []);
  assert.match(result.output, /KEEP/);
}

// A missing hook only forgets the record; other failures keep it.
{
  const forgotten = await scenario({ get: gone });
  assert.deepEqual(forgotten.calls, [read]);
  assert.deepEqual(forgotten.removed, [primary]);

  const offline = await scenario({ get: { ok: false, stdout: "", stderr: "dial tcp" } });
  assert.deepEqual(offline.removed, []);

  const refused = await scenario({ del: { ok: false, stdout: "", stderr: "HTTP 403" } });
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.removed, []);
}

// A record that could address another API path is never sent to gh.
for (const bad of [record({ repository: "../.." }), record({ hookId: "7/../8" }), "nonsense"]) {
  const result = await scenario({ files: { [primary]: bad } });
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.removed, []);
}
