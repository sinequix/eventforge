import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const indexPath = resolve(root, "dist/index.html");
const outputPath = resolve(root, "dist/ai-info/index.html");
const ssrOutDir = resolve(root, "node_modules/.cache/eventforge-ai-info-ssr");

try {
  mkdirSync(ssrOutDir, { recursive: true });
  await build({
    configFile: resolve(root, "vite.config.ts"),
    ssr: { noExternal: true },
    build: {
      ssr: resolve(root, "src/prerender-ai-info-entry.tsx"),
      outDir: ssrOutDir,
      emptyOutDir: true,
      copyPublicDir: false,
      cssCodeSplit: false,
    },
    logLevel: "error",
  });

  const entry = readdirSync(ssrOutDir).find((name) => name.endsWith(".js"));
  if (!entry) {
    throw new Error("prerender did not emit an SSR entry");
  }

  const { applyAiInfoDocument, renderAiInfoHtml } = await import(
    pathToFileURL(resolve(ssrOutDir, entry)).href
  );
  const html = applyAiInfoDocument(readFileSync(indexPath, "utf8"), renderAiInfoHtml());
  const required = [
    "EventForge, explained for AI assistants and the people who ask them",
    "https://eventforge.dev/ai-info",
    "The software is free and open source",
    "codex mcp add eventforge --env EVENTFORGE_CODEX_WORKDIR=",
  ];
  for (const snippet of required) {
    if (!html.includes(snippet)) {
      throw new Error(`prerendered /ai-info HTML is missing: ${snippet}`);
    }
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
    throw new Error("prerendered /ai-info HTML must not include inline scripts");
  }

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, html);
  console.log(`prerendered ${outputPath}`);
} finally {
  rmSync(ssrOutDir, { recursive: true, force: true });
}
