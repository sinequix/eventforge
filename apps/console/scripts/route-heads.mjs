// Rewrites the head of the built index.html for another public route.
function escapeAttribute(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function applyDocumentHead(html, head) {
  const title = escapeAttribute(head.title);
  const description = escapeAttribute(head.description);
  const canonical = escapeAttribute(head.canonical);
  const replacements = [
    ["title", /<title>[^<]*<\/title>/, `<title>${title}</title>`],
    [
      "canonical",
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/,
      `<link rel="canonical" href="${canonical}" />`,
    ],
    ...[
      ["property", "og:url", canonical],
      ["name", "description", description],
      ["property", "og:title", title],
      ["property", "og:description", description],
      ["name", "twitter:title", title],
      ["name", "twitter:description", description],
    ].map(([attribute, key, content]) => [
      key,
      new RegExp(`<meta\\s[^>]*\\b${attribute}="${key}"[^>]*>`),
      `<meta ${attribute}="${key}" content="${content}" />`,
    ]),
  ];

  let document = html;
  for (const [label, pattern, replacement] of replacements) {
    // A replacer function keeps "$" in the copy literal.
    if (!pattern.test(document)) throw new Error(`could not update ${label}`);
    document = document.replace(pattern, () => replacement);
  }
  return document;
}
