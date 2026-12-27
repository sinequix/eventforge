// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import worker from "./worker.js";

const publicDir = resolve("public");
const pages = new Set(["/", "/features", "/waitlist", "/ai-info", "/ai-info/", "/console"]);
// What the hosted API really answers, checked against apps/cloudflare/src/index.ts.
const apiPaths = new Set(["/health", "/mcp"]);
const retired = [
  "/.well-known/openid-configuration",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/openapi.json",
];

// Stands for the assets binding: files from public/ and the app pages.
const assets = {
  fetch: async (request: Request) => {
    const { pathname } = new URL(request.url);
    const file = join(publicDir, pathname);
    if (existsSync(file) && statSync(file).isFile()) return new Response(readFileSync(file));
    // Like the single-page fallback: anything else comes back as the shell.
    return new Response("<html></html>", { headers: { "content-type": "text/html" } });
  },
};

const get = (url: string, headers?: Record<string, string>) =>
  worker.fetch(new Request(url, { headers }), { ASSETS: assets });

function publicFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? publicFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

async function advertisedUrls(): Promise<string[]> {
  const home = await get("https://eventforge.dev/");
  const texts = [
    ...publicFiles(publicDir).map((file) => readFileSync(file, "utf8")),
    home.headers.get("link") ?? "",
    await (await get("https://eventforge.dev/", { accept: "text/markdown" })).text(),
    await (await get("https://eventforge.dev/robots.txt")).text(),
    await (await get("https://eventforge.dev/sitemap.xml")).text(),
  ];
  const found = texts.join("\n").match(/https:\/\/(?:api\.)?eventforge\.dev[^\s"'<>()`|;,\]]*/g);
  return [...new Set((found ?? []).map((url) => url.replace(/[.:]+$/, "")))];
}

describe("advertised URLs", () => {
  it("are all served", async () => {
    const urls = await advertisedUrls();
    expect(urls.length).toBeGreaterThan(5);
    for (const value of urls) {
      const { host, pathname } = new URL(value);
      if (host === "api.eventforge.dev") {
        expect(apiPaths.has(pathname) || pathname === "/", value).toBe(true);
        continue;
      }
      const response = await get(value);
      expect(response.status, value).toBe(200);
      const isShell = (await response.text()) === "<html></html>";
      expect(isShell && !pages.has(pathname), `${value} has no file behind it`).toBe(false);
    }
  });

  it("answers 404 for metadata that nothing provides", async () => {
    for (const path of retired) {
      expect((await get(`https://eventforge.dev${path}`)).status, path).toBe(404);
    }
    const urls = (await advertisedUrls()).join("\n");
    for (const path of retired) expect(urls).not.toContain(path);
  });

  it("publishes the digest of the advertised skill", () => {
    const skills = join(publicDir, ".well-known/agent-skills");
    const index = JSON.parse(readFileSync(join(skills, "index.json"), "utf8")) as {
      skills: Array<{ name: string; digest: string }>;
    };
    for (const { name, digest } of index.skills) {
      const content = readFileSync(join(skills, name, "SKILL.md"));
      expect(digest).toBe(`sha256:${createHash("sha256").update(content).digest("hex")}`);
    }
  });
});
