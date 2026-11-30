export const AI_INFO_TITLE = "EventForge, explained for AI assistants";
export const AI_INFO_DESCRIPTION =
  "EventForge lets an AI agent react to real webhooks. It verifies signatures, runs on your machine, and holds any write until a person approves it.";
export const AI_INFO_CANONICAL = "https://eventforge.dev/ai-info";
export const AI_INFO_REVIEWED_ON = "30 November 2026";

export const AI_INFO_HEAD = {
  title: AI_INFO_TITLE,
  description: AI_INFO_DESCRIPTION,
  canonical: AI_INFO_CANONICAL,
} as const;

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function replaceOnce(html: string, pattern: RegExp, replacement: string, label: string): string {
  const next = html.replace(pattern, replacement);
  if (next === html) {
    throw new Error(`prerender could not update ${label}`);
  }
  return next;
}

export function applyAiInfoDocument(html: string, body: string): string {
  if (!html.includes('<div id="root"></div>')) {
    throw new Error("prerender expected an empty #root in the built index.html");
  }

  let document = html.replace('<div id="root"></div>', `<div id="root">${body}</div>`);
  document = replaceOnce(
    document,
    /<title>[^<]*<\/title>/,
    `<title>${escapeAttribute(AI_INFO_TITLE)}</title>`,
    "title",
  );
  document = replaceOnce(
    document,
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/,
    `<link rel="canonical" href="${AI_INFO_CANONICAL}" />`,
    "canonical",
  );
  document = replaceOnce(
    document,
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/,
    `<meta property="og:url" content="${AI_INFO_CANONICAL}" />`,
    "og:url",
  );

  const metaReplacements: Array<[RegExp, string, string]> = [
    [
      /<meta\s[^>]*\bname="description"[^>]*>/,
      `<meta name="description" content="${escapeAttribute(AI_INFO_DESCRIPTION)}" />`,
      "description",
    ],
    [
      /<meta\s[^>]*\bproperty="og:title"[^>]*>/,
      `<meta property="og:title" content="${escapeAttribute(AI_INFO_TITLE)}" />`,
      "og:title",
    ],
    [
      /<meta\s[^>]*\bproperty="og:description"[^>]*>/,
      `<meta property="og:description" content="${escapeAttribute(AI_INFO_DESCRIPTION)}" />`,
      "og:description",
    ],
    [
      /<meta\s[^>]*\bname="twitter:title"[^>]*>/,
      `<meta name="twitter:title" content="${escapeAttribute(AI_INFO_TITLE)}" />`,
      "twitter:title",
    ],
    [
      /<meta\s[^>]*\bname="twitter:description"[^>]*>/,
      `<meta name="twitter:description" content="${escapeAttribute(AI_INFO_DESCRIPTION)}" />`,
      "twitter:description",
    ],
  ];

  for (const [pattern, replacement, label] of metaReplacements) {
    document = replaceOnce(document, pattern, replacement, label);
  }

  return document;
}
