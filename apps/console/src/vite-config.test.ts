// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { expect, it } from "vitest";
import viteConfig from "../vite.config";

const indexHtml = readFileSync(resolve("index.html"), "utf8");

function builtHtml(command: "build" | "serve", mode: string): string {
  const config = viteConfig({ command, mode });
  const plugin = (config.plugins?.flat() as Plugin[]).find(
    (candidate) => candidate.name === "eventforge-no-ahrefs",
  );
  const transform = plugin?.transformIndexHtml as ((html: string) => string) | undefined;
  return transform ? transform(indexHtml) : indexHtml;
}

it("keeps the Ahrefs tag in the hosted build only", () => {
  expect(builtHtml("build", "production")).toContain("analytics.ahrefs.com/analytics.js");
  expect(builtHtml("serve", "development")).not.toContain("analytics.ahrefs.com/analytics.js");
  expect(builtHtml("build", "desktop")).not.toContain("analytics.ahrefs.com/analytics.js");
});
