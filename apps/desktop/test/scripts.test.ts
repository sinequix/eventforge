import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { scripts } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { scripts: Record<string, string> };

describe("desktop scripts", () => {
  // The window loads ../console/dist: without the desktop build it is stale or missing.
  it.each(["dev", "package", "dist"])("%s builds the console in desktop mode first", (name) => {
    expect(scripts[name]).toMatch(/^pnpm --filter @eventforge\/console build --mode desktop && /);
  });
});
