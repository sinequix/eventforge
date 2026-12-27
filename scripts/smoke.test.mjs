import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { stop } from "./smoke.mjs";

// A server that ignores SIGTERM must still be gone when stop() returns.
const child = spawn(
  process.execPath,
  ["-e", 'process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000)'],
  { stdio: ["ignore", "pipe", "inherit"] },
);
await once(child.stdout, "data");
await stop(child, 100);
assert.ok(child.exitCode !== null || child.signalCode !== null);
await stop(child);
