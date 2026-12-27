import type { ActionProposal } from "@eventforge/core";
import type { AgentResult } from "./runner.js";

const MAX_ITEMS = 20;
const MAX_ITEM_LENGTH = 500;

const DEFAULT_PLAN =
  "# Proposed remediation\n\n1. Reproduce the failure.\n2. Add a focused regression test.\n3. Prepare a branch and pull request after approval.";

/** Model output derives from event data: one bounded line per item, with no control characters. */
function lines(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item): item is string => typeof item === "string")
    .map((item) =>
      item
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
        .trim()
        .slice(0, MAX_ITEM_LENGTH),
    )
    .filter(Boolean)
    .slice(0, MAX_ITEMS);
}

function section(title: string, items: unknown): string | undefined {
  const entries = lines(items);
  return entries.length
    ? [`## ${title}`, ...entries.map((entry) => `- ${entry}`)].join("\n")
    : undefined;
}

/** The reviewable body and risk of a proposal. Titles stay fixed, outside model control. */
export function proposalContent(
  structured: AgentResult["structured"],
): Pick<ActionProposal, "risk" | "diff"> {
  const sections = structured
    ? [
        section("Findings", structured.findings),
        section("Requested actions", structured.requestedActions),
        section("Validation", structured.validation),
      ].filter(Boolean)
    : [];
  const risk = structured?.risk;
  return {
    risk: risk === "low" || risk === "high" ? risk : "medium",
    diff: sections.length ? ["# Proposed remediation", ...sections].join("\n\n") : DEFAULT_PLAN,
  };
}
