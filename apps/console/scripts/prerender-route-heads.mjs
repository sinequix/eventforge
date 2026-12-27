// Writes dist/<route>.html, which the assets binding serves at /<route>. The
// body stays empty: the client renders the page.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyDocumentHead } from "./route-heads.mjs";
import { routeHeads } from "./site-routes.mjs";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const index = readFileSync(resolve(dist, "index.html"), "utf8");

for (const [route, head] of Object.entries(routeHeads)) {
  writeFileSync(resolve(dist, `${route}.html`), applyDocumentHead(index, head));
  console.log(`wrote dist/${route}.html`);
}
