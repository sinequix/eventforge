// The public pages: what the build writes a head for and what crawlers are told.
export const SITE_ORIGIN = "https://eventforge.dev";

// "/" keeps the head in index.html, and ai-info-document.ts has /ai-info's.
export const routeHeads = {
  features: {
    title: "EventForge features and their status",
    description:
      "What EventForge does today and what is still a foundation: every capability carries its status.",
    canonical: `${SITE_ORIGIN}/features`,
  },
  walkthrough: {
    title: "EventForge walkthrough: from a verified event to an approval",
    description:
      "Run EventForge on your machine, receive a signed GitHub event, read the agent's investigation and approve or reject its proposal.",
    canonical: `${SITE_ORIGIN}/walkthrough`,
  },
  waitlist: {
    title: "Join the EventForge waitlist",
    description:
      "Sign-in is live for invited workspaces and new accounts are closed. Leave a work email to hear when there is a seat.",
    canonical: `${SITE_ORIGIN}/waitlist`,
  },
};

export const sitemapPaths = ["/", "/features", "/walkthrough", "/waitlist", "/ai-info"];

export function sitemapXml() {
  const urls = sitemapPaths.map(
    (path) =>
      `  <url>\n    <loc>${SITE_ORIGIN}${path}</loc>\n    <changefreq>weekly</changefreq>\n  </url>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export function robotsTxt() {
  const agents = ["*", "GPTBot", "OAI-SearchBot", "Claude-Web", "Google-Extended"];
  const groups = agents.map(
    (agent) => `User-agent: ${agent}\nAllow: /\nDisallow: /console\nDisallow: /api\n`,
  );
  return `${groups.join("\n")}
Content-Signal: ai-train=no, search=yes, ai-input=yes
Sitemap: ${SITE_ORIGIN}/sitemap.xml
`;
}
