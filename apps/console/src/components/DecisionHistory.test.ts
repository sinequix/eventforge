import { describe, expect, it } from "vitest";
import type { ActionItem } from "../api";
import { decided, decisionSummary } from "./DecisionHistory";

const action = (id: string, extra: Partial<ActionItem>): ActionItem => ({
  id,
  title: id,
  type: "custom",
  risk: "medium",
  status: "pending",
  requiredCapabilities: [],
  ...extra,
});

describe("decision history", () => {
  it("lists decided and expired proposals, newest first, with reviewer and time", () => {
    const rejected = action("a", {
      status: "rejected",
      reviewer: "local-owner",
      decidedAt: "2026-07-18T10:00:00.000Z",
    });
    const expired = action("b", { status: "expired", expiresAt: "2026-07-19T10:00:00.000Z" });
    expect(decided([action("c", {}), rejected, expired])).toEqual([expired, rejected]);
    expect(decisionSummary(rejected)).toContain("rejected · by local-owner · Jul 18, 2026");
    expect(decisionSummary(expired)).toContain("expired · Jul 19, 2026");
  });
});
