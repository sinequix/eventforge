import { applyDocumentHead } from "../scripts/route-heads.mjs";

export const AI_INFO_TITLE = "EventForge, explained for AI assistants";
export const AI_INFO_DESCRIPTION =
  "EventForge lets an AI agent react to real webhooks. It verifies signatures, runs on your machine, and holds any write until a person approves it.";
export const AI_INFO_CANONICAL = "https://eventforge.dev/ai-info";
export const AI_INFO_REVIEWED_ON = "27 December 2026";

export const AI_INFO_HEAD = {
  title: AI_INFO_TITLE,
  description: AI_INFO_DESCRIPTION,
  canonical: AI_INFO_CANONICAL,
} as const;

export function applyAiInfoDocument(html: string, body: string): string {
  if (!html.includes('<div id="root"></div>')) {
    throw new Error("prerender expected an empty #root in the built index.html");
  }
  // The head first, so nothing in the body can be mistaken for a head tag.
  return applyDocumentHead(html, AI_INFO_HEAD).replace(
    '<div id="root"></div>',
    () => `<div id="root">${body}</div>`,
  );
}
