#!/usr/bin/env node
// Fails when the code names an EVENTFORGE_* setting that the configuration guide does not.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GUIDE = "workfiles/CONFIGURATION.md";
const SOURCES = [
  "apps",
  "packages",
  "plugins",
  "scripts",
  "deploy",
  ".github",
  "docker-compose.yml",
  ".env.example",
  "package.json",
];
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "coverage",
  "release",
  ".wrangler",
  "__pycache__",
  "test",
  "tests",
]);
const SOURCE_FILE = /(\.(tsx?|mts|[cm]?js|py|jsonc?|ya?ml|sh|toml)|\.env\.example)$/;
const TEST_OR_GENERATED = /(\.test\.[^/]+|\.d\.[cm]?ts|(^|\/)test_[^/]+\.py)$/;
// Built from the sources of the plugins, which are scanned.
const BUNDLES = "plugins/eventforge/server";
const NAME = /(?<![A-Z0-9_])(?:VITE_)?EVENTFORGE_[A-Z0-9_]*[A-Z0-9](?![A-Z0-9_])/g;
// Constants in the code that look like settings and are not.
const NOT_SETTINGS = new Set(["EVENTFORGE_TOOL_NAMES"]);

/** Returns `[name, "file:line"]` for each undocumented name, at its first use, sorted by name. */
export function undocumentedNames(files, guide) {
  const documented = new Set(guide.match(NAME) ?? []);
  const found = new Map();
  for (const { path, text } of files) {
    text.split("\n").forEach((line, index) => {
      for (const name of line.match(NAME) ?? [])
        if (!documented.has(name) && !NOT_SETTINGS.has(name) && !found.has(name))
          found.set(name, `${path}:${index + 1}`);
    });
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b));
}

function sourceFiles(root, path) {
  const name = relative(root, path).replaceAll("\\", "/");
  const stats = statSync(path, { throwIfNoEntry: false });
  if (!stats || name === BUNDLES) return [];
  if (stats.isDirectory())
    return readdirSync(path)
      .sort()
      .filter((entry) => !SKIPPED_DIRECTORIES.has(entry))
      .flatMap((entry) => sourceFiles(root, join(path, entry)));
  if (!SOURCE_FILE.test(name) || TEST_OR_GENERATED.test(name)) return [];
  return [{ path: name, text: readFileSync(path, "utf8") }];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = SOURCES.flatMap((source) => sourceFiles(ROOT, join(ROOT, source)));
  const missing = undocumentedNames(files, readFileSync(join(ROOT, GUIDE), "utf8"));
  if (missing.length) {
    console.error(`${missing.length} setting(s) missing from ${GUIDE}:`);
    for (const [name, location] of missing) console.error(`  ${name}  (${location})`);
    process.exitCode = 1;
  } else console.log(`Every EVENTFORGE_* setting is documented in ${GUIDE}.`);
}
