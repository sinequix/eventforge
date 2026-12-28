// Fills the public documents with their content, so they read without JavaScript.
// Runs after prerender-route-heads.mjs, which needs the built index.html empty.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { applyPrerenderedBody } from "./route-heads.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
const ssrOutDir = resolve(root, "node_modules/.cache/eventforge-prerender");

// Each route, the file it is written to, and text the result must contain.
const bodies = [
  ["/features", "features.html", ["Signed webhook ingress", "What an agent can call"]],
  ["/walkthrough", "walkthrough.html", ["From the first verified event to an approval"]],
  ["/privacy", "privacy.html", ["Privacy notice", "Deleting your account"]],
  ["/terms", "terms.html", ["Terms of use", "Approvals and AI output"]],
  // Last: every other document is built from the empty one.
  ["/", "index.html", ["Let your agent react to"]],
];

function write(file, html, required) {
  for (const snippet of required) {
    if (!html.includes(snippet)) throw new Error(`prerendered ${file} is missing: ${snippet}`);
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
    throw new Error(`prerendered ${file} must not include inline scripts`);
  }
  const path = resolve(dist, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, html);
  console.log(`prerendered ${path}`);
}

try {
  mkdirSync(ssrOutDir, { recursive: true });
  await build({
    configFile: resolve(root, "vite.config.ts"),
    ssr: { noExternal: true },
    build: {
      ssr: resolve(root, "src/prerender-entry.tsx"),
      outDir: ssrOutDir,
      emptyOutDir: true,
      copyPublicDir: false,
      cssCodeSplit: false,
    },
    logLevel: "error",
  });

  const entry = readdirSync(ssrOutDir).find((name) => name.endsWith(".js"));
  if (!entry) throw new Error("prerender did not emit an SSR entry");
  const { applyAiInfoDocument, renderPage } = await import(
    pathToFileURL(resolve(ssrOutDir, entry)).href
  );

  const shell = readFileSync(resolve(dist, "index.html"), "utf8");
  // The console keeps an empty document, so no public page shows while it loads.
  writeFileSync(resolve(dist, "console.html"), shell);
  write("ai-info/index.html", applyAiInfoDocument(shell, renderPage("/ai-info")), [
    "EventForge, explained for AI assistants and the people who ask them",
    "https://eventforge.dev/ai-info",
    "The software is free and open source",
    "codex mcp add eventforge --env EVENTFORGE_CODEX_WORKDIR=",
  ]);
  for (const [route, file, required] of bodies) {
    const html = readFileSync(resolve(dist, file), "utf8");
    write(file, applyPrerenderedBody(html, route, renderPage(route)), required);
  }
} finally {
  rmSync(ssrOutDir, { recursive: true, force: true });
}
