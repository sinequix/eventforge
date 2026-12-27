// The public pages: what the build writes a head for and what crawlers are told.
export const SITE_ORIGIN = "https://eventforge.dev";

// "/" keeps the head in index.html, and /ai-info has its own prerender.
export const routeHeads = {
  features: {
    title: "EventForge features and their status",
    description:
      "What EventForge does today and what is still a foundation: every capability carries its status.",
    canonical: `${SITE_ORIGIN}/features`,
  },
  waitlist: {
    title: "Join the EventForge waitlist",
    description:
      "Sign-in is live for invited workspaces and new accounts are closed. Leave a work email to hear when there is a seat.",
    canonical: `${SITE_ORIGIN}/waitlist`,
  },
};

export const sitemapPaths = ["/", "/features", "/waitlist", "/ai-info"];
