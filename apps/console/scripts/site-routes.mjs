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
    title: "EventForge product updates",
    description:
      "Anyone can create a hosted EventForge account. Leave a work email if you want product updates.",
    canonical: `${SITE_ORIGIN}/waitlist`,
  },
  privacy: {
    title: "EventForge privacy notice",
    description:
      "What the EventForge website and hosted service store, why, for how long, and how to delete your account.",
    canonical: `${SITE_ORIGIN}/privacy`,
  },
  terms: {
    title: "EventForge terms of use",
    description:
      "Terms for the hosted EventForge service: provided as is, acceptable use, limits, approvals and AI output.",
    canonical: `${SITE_ORIGIN}/terms`,
  },
};

export const sitemapPaths = [
  "/",
  "/features",
  "/walkthrough",
  "/waitlist",
  "/ai-info",
  "/privacy",
  "/terms",
];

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
