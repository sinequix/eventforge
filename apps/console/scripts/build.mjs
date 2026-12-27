// One entry point, so that flags appended by `pnpm build --mode desktop` reach
// Vite and not just the last command of a shell chain.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: { mode: { type: "string" }, outDir: { type: "string" } },
});

if (values.outDir && values.mode !== "desktop") {
  // The prerender step below always writes into dist.
  throw new Error("--outDir is only supported with --mode desktop");
}

await build({
  root,
  configFile: resolve(root, "vite.config.ts"),
  mode: values.mode,
  build: values.outDir ? { outDir: values.outDir } : {},
});

// The desktop shell loads only index.html, so it has no use for the other documents.
if (values.mode !== "desktop") {
  // In this order: the heads are written while index.html is still empty.
  await import("./prerender-route-heads.mjs");
  await import("./prerender-pages.mjs");
}
