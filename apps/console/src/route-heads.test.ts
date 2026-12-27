// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { applyDocumentHead } from "../scripts/route-heads.mjs";
import { routeHeads, sitemapPaths } from "../scripts/site-routes.mjs";

const source = readFileSync(resolve("index.html"), "utf8");

it.each(Object.entries(routeHeads))("writes the head of /%s", (route, head) => {
  const html = applyDocumentHead(source, head);
  expect(html).toContain(`<title>${head.title}</title>`);
  expect(html).toContain(`<link rel="canonical" href="https://eventforge.dev/${route}" />`);
  expect(html).toContain(`<meta property="og:url" content="${head.canonical}" />`);
  for (const key of ["description", "og:title", "og:description", "twitter:title"]) {
    const value = key.endsWith("title") ? head.title : head.description;
    expect(html).toMatch(new RegExp(`="${key}" content="${value}"`));
  }
  // The client renders the body, and the analytics tag stays in the head.
  expect(html).toContain('<div id="root"></div>');
  expect(html).toContain("https://analytics.ahrefs.com/analytics.js");
  expect(sitemapPaths).toContain(`/${route}`);
});

it("fails when a tag it rewrites is missing", () => {
  expect(() => applyDocumentHead("<title>x</title>", routeHeads.features)).toThrow("canonical");
});
