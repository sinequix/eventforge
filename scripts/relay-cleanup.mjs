#!/usr/bin/env node
// Removes the GitHub webhook that local development registered, and its local record:
// `pnpm relay:cleanup`. It touches only a recorded hook that still points at the recorded
// URL, shows what it will remove, and asks first. `.env` is left alone.
import { execFile } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// The control plane writes the first one, and still reads the second, older one.
const RECORDS = [
  [".eventforge", "github-local-webhook.json"],
  ["apps", "control-plane", ".eventforge", "github-local-webhook.json"],
];
const SEGMENT = /^(?!\.+$)[A-Za-z0-9_.-]+$/;

/** Text from a file or from GitHub goes to a terminal: no control characters. */
const printable = (value) => String(value).replace(/[\p{Cc}\p{Cf}]/gu, "?");

function parseRecord(text) {
  try {
    const { repository, hookId, publicUrl } = JSON.parse(text);
    const parts = typeof repository === "string" ? repository.split("/") : [];
    if (parts.length !== 2 || !parts.every((part) => SEGMENT.test(part))) return undefined;
    if (!Number.isSafeInteger(hookId) || hookId <= 0) return undefined;
    return { repository, hookId, publicUrl: typeof publicUrl === "string" ? publicUrl : undefined };
  } catch {
    return undefined;
  }
}

/** Records grouped by hook: both files usually name the same one. */
function readHooks(root, readText, log) {
  const hooks = new Map();
  for (const parts of RECORDS) {
    const path = join(root, ...parts);
    const text = readText(path);
    if (!text) continue;
    const record = parseRecord(text);
    if (!record) {
      log(`Left alone, not a usable webhook record: ${path}`);
      continue;
    }
    const key = `${record.repository}#${record.hookId}`;
    const hook = hooks.get(key) ?? {
      repository: record.repository,
      hookId: record.hookId,
      urls: new Set(),
      files: [],
    };
    if (record.publicUrl) hook.urls.add(record.publicUrl);
    hook.files.push(path);
    hooks.set(key, hook);
  }
  return [...hooks.values()];
}

const endpoint = (hook) => `repos/${hook.repository}/hooks/${hook.hookId}`;
const notFound = (reply) => !reply.ok && /\bHTTP 404\b/.test(reply.stderr);

/** What can be done with one recorded hook, from what GitHub says about it now. */
async function inspect(hook, run) {
  const reply = await run("gh", ["api", "--method", "GET", endpoint(hook), "--jq", ".config.url"]);
  if (notFound(reply)) return { ...hook, action: "forget" };
  if (!reply.ok) return { ...hook, action: "keep", reason: "GitHub could not be asked about it" };
  const url = reply.stdout.trim();
  if (!hook.urls.has(url))
    return {
      ...hook,
      action: "keep",
      reason: `it now delivers to ${printable(url)}, which is not the recorded URL`,
    };
  return { ...hook, action: "delete", url };
}

/** Returns the process exit code. */
export async function cleanup({ root, run, readText, remove, ask, interactive, log }) {
  const hooks = [];
  for (const hook of readHooks(root, readText, log)) hooks.push(await inspect(hook, run));
  if (!hooks.length) {
    log("No recorded local webhook in this checkout. Nothing to remove.");
    return 0;
  }

  for (const hook of hooks) {
    const name = `webhook ${hook.hookId} of ${hook.repository}`;
    if (hook.action === "keep") log(`KEEP    ${name}: ${hook.reason}`);
    else if (hook.action === "delete")
      log(`DELETE  ${name} on GitHub, delivering to ${printable(hook.url)}`);
    else
      log(
        `FORGET  ${name}: GitHub does not show it to this gh account (deleted, or no admin ` +
          "access). Only the local record is removed.",
      );
    if (hook.action !== "keep") for (const file of hook.files) log(`DELETE  file ${file}`);
  }

  const kept = hooks.some((hook) => hook.action === "keep");
  const actionable = hooks.filter((hook) => hook.action !== "keep");
  if (!actionable.length) return 1;
  if (!interactive) {
    log("Nothing was removed: run this in a terminal, so that it can ask you first.");
    return 1;
  }
  log("Stop the control plane first: a running relay registers the webhook again.");
  if ((await ask('Type "yes" to remove the items marked above: ')).trim() !== "yes") {
    log("Nothing was removed.");
    return 1;
  }

  let failed = false;
  for (const hook of actionable) {
    if (hook.action === "delete") {
      const reply = await run("gh", ["api", "--method", "DELETE", endpoint(hook)]);
      if (!reply.ok && !notFound(reply)) {
        failed = true;
        log(`GitHub did not delete webhook ${hook.hookId}; its local record is kept.`);
        continue;
      }
    }
    for (const file of hook.files) remove(file);
    log(`Removed webhook ${hook.hookId} of ${hook.repository}.`);
  }
  log("GITHUB_WEBHOOK_SECRET in .env was left as it is.");
  return failed || kept ? 1 : 0;
}

function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 30_000 }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function ask(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await cleanup({
    root: fileURLToPath(new URL("..", import.meta.url)),
    run,
    readText,
    remove: unlinkSync,
    ask,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    log: (line) => console.log(line),
  });
}
