// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, expect, it } from "vitest";

const outDir = resolve("node_modules/.cache/eventforge-desktop-build-test");

afterAll(() => rmSync(outDir, { recursive: true, force: true }));

// Runs the command apps/desktop uses, so the flag has to reach Vite through pnpm.
it("builds a desktop document that loads from file://", { timeout: 180_000 }, () => {
  const env = { ...process.env };
  delete env.NODE_ENV;
  execFileSync("pnpm", ["run", "build", "--mode", "desktop", "--outDir", outDir], {
    env,
    stdio: "pipe",
  });

  const html = readFileSync(resolve(outDir, "index.html"), "utf8");
  const addresses = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)]
    .map(([, address]) => address!)
    .filter((address) => !address.startsWith("https://"));

  expect(addresses.some((address) => address.endsWith(".js"))).toBe(true);
  expect(addresses.some((address) => address.endsWith(".css"))).toBe(true);
  for (const address of addresses) {
    expect(address).toMatch(/^\.\//);
    expect(existsSync(resolve(outDir, address))).toBe(true);
  }
  expect(html).not.toContain("analytics.ahrefs.com/analytics.js");
});
