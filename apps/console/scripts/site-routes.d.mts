import type { DocumentHead } from "./route-heads.mjs";

export const SITE_ORIGIN: string;
export const routeHeads: Record<"features" | "walkthrough" | "waitlist", DocumentHead>;
export const sitemapPaths: readonly string[];
export function sitemapXml(): string;
export function robotsTxt(): string;
