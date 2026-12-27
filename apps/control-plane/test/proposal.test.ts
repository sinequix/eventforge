import { describe, expect, it } from "vitest";
import { proposalContent } from "../src/proposal.js";

describe("proposal content", () => {
  it("is built from the investigation", () => {
    const content = proposalContent({
      summary: "s",
      findings: ["Null check\nmissing\u200b"],
      risk: "high",
      requestedActions: ["Patch the handler"],
      validation: ["Run the unit tests"],
      memoryUpdates: [],
    });
    expect(content.risk).toBe("high");
    expect(content.diff).toBe(
      "# Proposed remediation\n\n## Findings\n- Null check missing\n\n## Requested actions\n- Patch the handler\n\n## Validation\n- Run the unit tests",
    );
  });

  it("falls back to the generic plan and medium risk", () => {
    expect(proposalContent(undefined)).toMatchObject({
      risk: "medium",
      diff: expect.stringContaining("Reproduce the failure."),
    });
  });

  it("bounds what the model can put in a proposal", () => {
    const diff = proposalContent({
      summary: "s",
      findings: Array.from({ length: 50 }, () => "x".repeat(5_000)),
      risk: "low",
      requestedActions: [],
      validation: [],
      memoryUpdates: [],
    }).diff!;
    expect(diff.split("\n- ")).toHaveLength(21);
    expect(diff.length).toBeLessThan(11_000);
  });
});
