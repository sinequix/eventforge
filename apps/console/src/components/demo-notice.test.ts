import { describe, expect, it } from "vitest";
import { demoNotice } from "./demo-notice";

const run = (status: string, summary?: string) => ({
  id: "run-1",
  status,
  summary,
  startedAt: "2026-07-18T00:00:00.000Z",
});

describe("demo notice", () => {
  it.each([
    [[run("waiting_for_approval")], "Review the pending proposal."],
    [[run("queued")], "queued and has not started"],
    [[run("failed", "Not started: the agent-run queue is full.")], "queue is full"],
    [[run("failed", "boom")], "the investigation failed"],
    [[run("completed")], "No proposal was created."],
    [[], "No workflow matched it."],
  ])("describes what happened: %#", (runs, expected) => {
    const notice = demoNotice("linear", { duplicate: false, runs });
    expect(notice).toContain("Linear event");
    expect(notice).toContain(expected);
    if (runs[0]?.status !== "waiting_for_approval") expect(notice).not.toContain("Review the");
  });

  it("says a duplicate ran nothing", () => {
    expect(demoNotice("github", { duplicate: true, runs: [] })).toContain("Nothing new ran.");
  });
});
