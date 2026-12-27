import { describe, expect, it, vi } from "vitest";
import { cleanTitle, createApprovalWatcher } from "../src/approvals.js";

const action = (id: string, status = "pending", title = `Title ${id}`) => ({ id, status, title });

function setup(...answers: Array<unknown[] | Error>) {
  const setBadge = vi.fn();
  const notify = vi.fn();
  const request = vi.fn(async (_path: unknown, _init: unknown) => {
    const answer = answers.shift() ?? [];
    if (answer instanceof Error) throw answer;
    return { ok: true, status: 200, body: JSON.stringify(answer) };
  });
  return { poll: createApprovalWatcher({ request, setBadge, notify }), request, setBadge, notify };
}

describe("approval watcher", () => {
  it("badges what is pending and stays quiet about what was already there", async () => {
    const { poll, request, setBadge, notify } = setup([action("a"), action("b", "rejected")]);
    await poll();
    expect(request).toHaveBeenCalledWith("/actions", {});
    expect(setBadge).toHaveBeenCalledWith(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it("notifies once per poll and once per approval", async () => {
    const all = [action("a"), action("b"), action("c")];
    const { poll, setBadge, notify } = setup([], all, new Error("down"), all);
    for (let index = 0; index < 4; index += 1) await poll();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      proposalId: "a",
      title: "Title a",
      body: "3 new actions are waiting for your approval in EventForge.",
    });
    expect(setBadge.mock.calls).toEqual([[0], [3], [3]]);
  });

  it("cleans and bounds the title", () => {
    expect(cleanTitle("Fix\n\u202eevil\u0007\t title ")).toBe("Fix evil title");
    expect(Array.from(cleanTitle("é".repeat(200)))).toHaveLength(80);
    expect(cleanTitle("\u200b\n")).toBe("Approval pending");
    expect(cleanTitle(undefined)).toBe("Approval pending");
  });
});
