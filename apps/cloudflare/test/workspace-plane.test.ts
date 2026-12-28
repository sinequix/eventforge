import type { ActionProposal, AgentRun, EventEnvelope, WorkflowDefinition } from "@eventforge/core";
import { describe, expect, it } from "vitest";
import {
  MAX_STORED_BYTES,
  NEW_WORKSPACE_RUNS,
  limitOf,
  type WorkspacePlane,
} from "../src/workspace-plane.js";
import { MODEL_ANSWER, WORKSPACE, call, failedCheck, planeHarness } from "./plane-storage.js";

const list = async <T>(plane: WorkspacePlane, path: string) =>
  (await call(plane, `GET ${path}`)).body as T[];
const runs = (plane: WorkspacePlane) => list<AgentRun>(plane, "/runs");

/** The bundled demo, investigated: the one flow that ends in a proposal. */
async function proposalReady(harness = planeHarness()) {
  const plane = await harness.open();
  await call(plane, "POST /events/demo", {});
  await plane.alarm();
  const [action] = await list<ActionProposal>(plane, "/actions");
  return { ...harness, plane, action: action! };
}

describe("deliveries", () => {
  it("stores an event, investigates it in the alarm and stays read-only", async () => {
    const { open, state } = planeHarness();
    const plane = await open();
    const intake = await plane.deliver(WORKSPACE, failedCheck());
    expect(intake).toMatchObject({ outcome: "stored", runs: 1 });
    expect((await runs(plane))[0]?.status).toBe("queued");
    expect(state.calls).toHaveLength(0);
    expect(state.alarm).not.toBeNull();

    await plane.alarm();
    expect((await runs(plane))[0]).toMatchObject({
      status: "completed",
      summary: "The unit tests fail.",
    });
    expect(await list(plane, "/actions")).toEqual([]);
  });

  it("stores a repeated delivery once", async () => {
    const plane = await planeHarness().open();
    await plane.deliver(WORKSPACE, failedCheck(undefined, "d-1"));
    expect(await plane.deliver(WORKSPACE, failedCheck(undefined, "d-1"))).toMatchObject({
      outcome: "duplicate",
    });
    expect(await runs(plane)).toHaveLength(1);
  });

  it("asks the model once for a commit with several failed checks", async () => {
    const { open, state } = planeHarness();
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck());
    await plane.deliver(WORKSPACE, failedCheck());
    await plane.alarm();
    expect(state.calls).toHaveLength(1);
    expect(await runs(plane)).toHaveLength(2);
  });

  it("assesses issue text without a model", async () => {
    const { open, state } = planeHarness();
    const plane = await open();
    await plane.deliver(WORKSPACE, {
      provider: "github",
      topic: "issues",
      deliveryId: "i-1",
      payload: {
        action: "opened",
        issue: {
          number: 1,
          title: "Crash",
          body: "It crashes on start.",
          html_url: "https://github.com/acme/app/issues/1",
        },
        repository: { full_name: "acme/app" },
      },
    });
    await plane.alarm();
    expect(state.calls).toHaveLength(0);
    expect((await runs(plane))[0]?.finishedAt).toBeDefined();
  });

  it("refuses events over the daily limit and keeps no trace of them", async () => {
    const { open } = planeHarness({ WORKSPACE_EVENT_LIMIT: "1" });
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck(undefined, "d-1"));
    const audit = (await list(plane, "/audit")).length;
    for (let i = 0; i < 2; i += 1)
      expect(await plane.deliver(WORKSPACE, failedCheck(undefined, "d-2"))).toMatchObject({
        outcome: "limit",
      });
    expect(await list(plane, "/events")).toHaveLength(1);
    expect(await list(plane, "/audit")).toHaveLength(audit);
  });

  it("refuses a second workspace on the same object", async () => {
    const plane = await planeHarness().open();
    await plane.deliver(WORKSPACE, failedCheck());
    await expect(plane.deliver("ws-two", failedCheck())).rejects.toThrow("another workspace");
  });
});

describe("storage", () => {
  it("keeps everything across an eviction, in the same order", async () => {
    const { open } = planeHarness();
    const first = await open();
    await first.deliver(WORKSPACE, failedCheck("a".repeat(40)));
    await first.deliver(WORKSPACE, failedCheck("b".repeat(40)));
    await first.alarm();
    const second = await open();
    for (const path of ["/events", "/runs", "/workflows", "/audit"])
      expect(await list(second, path)).toEqual(await list(first, path));
  });

  it("rolls back memory when a write fails", async () => {
    const { open, state } = planeHarness();
    const plane = await open();
    await call(plane, "GET /events");
    state.failWrites = true;
    await expect(plane.deliver(WORKSPACE, failedCheck(undefined, "d-1"))).rejects.toThrow(
      "disk full",
    );
    state.failWrites = false;
    expect(await list(plane, "/events")).toEqual([]);
    expect(await plane.deliver(WORKSPACE, failedCheck(undefined, "d-1"))).toMatchObject({
      outcome: "stored",
    });
  });

  it("closes a run that an eviction interrupted, and it can be tried again", async () => {
    const { open } = planeHarness({ ai: () => new Promise(() => {}) });
    const first = await open();
    await first.deliver(WORKSPACE, failedCheck());
    void first.alarm();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await runs(first))[0]?.status).toBe("running");
    const second = await open();
    const [run] = await runs(second);
    expect(run).toMatchObject({
      status: "failed",
      summary: expect.stringContaining("Interrupted"),
    });
    const retry = await call(second, "POST /agent-runs", {
      workflowId: run!.workflowId,
      eventId: run!.eventId,
    });
    expect(retry.status).toBe(202);
    expect((retry.body as AgentRun).id).not.toBe(run!.id);
  });

  it("removes records after 30 days and keeps the workflows", async () => {
    const { open, sqlite } = planeHarness();
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck());
    await plane.alarm();
    sqlite.exec("update records set created_at = '2020-01-01T00:00:00.000Z'");
    await plane.alarm();
    expect(await list(plane, "/events")).toEqual([]);
    expect(await list(plane, "/workflows")).toHaveLength(7);
  });

  it("drops the oldest records when too much is stored, on any change and on start", async () => {
    const { open, sqlite } = planeHarness();
    const plane = await open();
    const fill = () =>
      sqlite.prepare("update records set bytes = ? where collection = 'audit'").run(10 ** 7);
    const stored = () =>
      Number(sqlite.prepare("select sum(bytes) as bytes from records").get()!.bytes);
    await plane.deliver(WORKSPACE, failedCheck());
    fill();
    const restarted = await open();
    expect(stored()).toBeLessThan(MAX_STORED_BYTES);

    for (let i = 0; i < 3; i += 1) await restarted.note(WORKSPACE, "c", "x");
    fill();
    const again = await open();
    expect(stored()).toBeLessThan(MAX_STORED_BYTES);
    await again.note(WORKSPACE, "c", "y".repeat(MAX_STORED_BYTES));
    expect(stored()).toBeLessThan(MAX_STORED_BYTES);
    expect(await list(again, "/workflows")).toHaveLength(7);
  });

  it("plans its cleanup even when no event ever arrives", async () => {
    const { open, state } = planeHarness();
    await call(await open(), "POST /forge", { prompt: "Read releases from GitHub" });
    await open();
    expect(state.alarm).not.toBeNull();
  });

  it("deletes everything and accepts nothing afterwards", async () => {
    const { open, sqlite, state } = planeHarness();
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck());
    await plane.destroy();
    expect(state.alarm).toBeNull();
    expect(
      sqlite.prepare("select name from sqlite_master where name = 'records'").all(),
    ).toHaveLength(0);
    await expect(plane.deliver(WORKSPACE, failedCheck())).rejects.toThrow("deleted");
  });
});

describe("investigations", () => {
  it("treats an unreadable limit as zero", () => {
    expect([undefined, "", "-1", "1e3", "abc", "20"].map(limitOf)).toEqual([0, 0, 0, 0, 0, 20]);
  });

  it("stops at the workspace limit", async () => {
    const { open, state } = planeHarness({ AI_WORKSPACE_RUN_LIMIT: "1" });
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck("a".repeat(40)));
    await plane.deliver(WORKSPACE, failedCheck("b".repeat(40)));
    await plane.alarm();
    expect(state.calls).toHaveLength(1);
    expect((await runs(plane))[0]).toMatchObject({
      status: "failed",
      summary: expect.stringContaining("limit of 1"),
    });
  });

  it("stops at the limit all workspaces share", async () => {
    const { open, state, d1 } = planeHarness({ AI_DAILY_RUN_LIMIT: "1" });
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck("a".repeat(40)));
    await plane.deliver(WORKSPACE, failedCheck("b".repeat(40)));
    await plane.alarm();
    expect(state.calls).toHaveLength(1);
    expect(
      d1.sqlite.prepare("select name, used from daily_usage order by name").all(),
    ).toMatchObject([
      { name: "runs", used: 1 },
      { name: "runs:new", used: 1 },
    ]);
  });

  it("lets new workspaces use only half of the shared limit", async () => {
    const { open, state, d1 } = planeHarness({ AI_DAILY_RUN_LIMIT: "2" });
    const plane = await open();
    for (const sha of ["a", "b"]) await plane.deliver(WORKSPACE, failedCheck(sha.repeat(40)));
    await plane.alarm();
    expect(state.calls).toHaveLength(1);

    d1.sqlite
      .prepare("insert into workspaces (id, name, created_at) values (?, 'w', '2020-01-01')")
      .run(WORKSPACE);
    const older = await open();
    await older.deliver(WORKSPACE, failedCheck("c".repeat(40)));
    await older.alarm();
    expect(state.calls).toHaveLength(2);
  });

  it("gives a workspace the full daily limit after its first week", async () => {
    const { open, d1 } = planeHarness();
    const limit = async () =>
      ((await call(await open(), "GET /usage")).body as { runsPerDay: number }).runsPerDay;
    expect(await limit()).toBe(NEW_WORKSPACE_RUNS);
    d1.sqlite
      .prepare("insert into workspaces (id, name, created_at) values (?, 'w', '2020-01-01')")
      .run(WORKSPACE);
    expect(await limit()).toBe(20);
  });

  it("adds nothing when a run that needs no model is asked for again", async () => {
    const plane = await planeHarness().open();
    await plane.deliver(WORKSPACE, failedCheck());
    await plane.deliver(WORKSPACE, failedCheck());
    const [covered] = await runs(plane);
    const audit = (await list(plane, "/audit")).length;
    const again = await call(plane, "POST /agent-runs", {
      workflowId: covered!.workflowId,
      eventId: covered!.eventId,
    });
    expect([again.status, (again.body as AgentRun).id]).toEqual([202, covered!.id]);
    expect(await runs(plane)).toHaveLength(2);
    expect(await list(plane, "/audit")).toHaveLength(audit);
  });

  it("judges a real delivery without notes from earlier runs, however they are marked", async () => {
    const { open, state, sqlite } = planeHarness({
      ai: async () => ({ response: { ...MODEL_ANSWER.response, summary: "PLANTED test failure" } }),
    });
    const first = await open();
    await first.deliver(WORKSPACE, failedCheck("a".repeat(40)));
    await first.alarm();
    const { body } = await call(first, "GET /memory", undefined, { query: { q: "planted" } });
    expect(body).toMatchObject([{ text: "PLANTED test failure", origin: "unverified" }]);
    // As records written before this rule are.
    const marked = sqlite
      .prepare(
        "update records set body = json_set(body, '$.origin', 'verified') where collection like 'memor%'",
      )
      .run();
    expect(marked.changes).toBe(1);

    const second = await open();
    await second.deliver(WORKSPACE, failedCheck("b".repeat(40)));
    await second.alarm();
    expect(state.calls).toHaveLength(2);
    expect(JSON.stringify(state.calls[1])).not.toContain("PLANTED");
  });

  it("records a failure without the model's error text", async () => {
    const { open } = planeHarness({ ai: async () => Promise.reject(new Error("internal detail")) });
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck());
    await plane.alarm();
    const [run] = await runs(plane);
    expect(run?.status).toBe("failed");
    expect(run?.summary).not.toContain("internal detail");
  });

  it("keeps a cancelled run cancelled when the model answers later", async () => {
    let answer: (value: unknown) => void = () => {};
    const { open } = planeHarness({ ai: () => new Promise((resolve) => (answer = resolve)) });
    const plane = await open();
    await plane.deliver(WORKSPACE, failedCheck());
    const alarm = plane.alarm();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [run] = await runs(plane);
    expect((await call(plane, `POST /agent-runs/${run!.id}/cancel`, {})).status).toBe(200);
    answer(MODEL_ANSWER);
    await alarm;
    expect((await runs(plane))[0]).toMatchObject({
      status: "failed",
      cancelledBy: "ada@example.com",
    });
  });
});

describe("decisions", () => {
  it("proposes for the demo and records an approval without executing it", async () => {
    const { plane, action } = await proposalReady();
    expect(action.status).toBe("pending");
    const decided = await call(plane, `POST /actions/${action.id}/decision`, {
      approved: true,
      version: action.version,
    });
    expect(decided).toMatchObject({ status: 200, body: { status: "approved" } });
    expect((await runs(plane))[0]).toMatchObject({
      status: "completed",
      summary: expect.stringContaining("nothing was executed"),
    });
  });

  it("answers a repeated decision and refuses the opposite one", async () => {
    const { plane, action } = await proposalReady();
    const decide = (approved: boolean) =>
      call(plane, `POST /actions/${action.id}/decision`, { approved }, { idempotencyKey: "k-1" });
    expect((await decide(false)).status).toBe(200);
    expect((await decide(false)).status).toBe(200);
    expect((await decide(true)).status).toBe(409);
  });

  it("refuses to approve under a changed policy, but lets it be rejected", async () => {
    const { plane, action } = await proposalReady();
    const workflow = (await list<WorkflowDefinition>(plane, "/workflows")).find(
      ({ id }) => id === action.workflowId,
    )!;
    const changed = await call(plane, `PATCH /workflows/${workflow.id}/policy`, {
      ...workflow.policy,
      allowedRepositories: [],
    });
    expect((changed.body as WorkflowDefinition).policy.version).toBe(workflow.policy.version + 1);
    const decide = (approved: boolean) =>
      call(plane, `POST /actions/${action.id}/decision`, { approved });
    expect((await decide(true)).status).toBe(409);
    expect((await decide(false)).status).toBe(200);
  });

  it("requires every policy field", async () => {
    const plane = await planeHarness().open();
    const [workflow] = await list<WorkflowDefinition>(plane, "/workflows");
    expect(
      await call(plane, `PATCH /workflows/${workflow!.id}/policy`, { allowedPaths: [] }),
    ).toMatchObject({ status: 400 });
  });

  it("expires a proposal and closes its run", async () => {
    const { plane, action, sqlite, open } = await proposalReady();
    sqlite
      .prepare(
        "update records set body = json_set(body, '$.expiresAt', '2020-01-01T00:00:00.000Z') where id = ?",
      )
      .run(action.id);
    const later = await open();
    expect((await list<ActionProposal>(later, "/actions"))[0]?.status).toBe("expired");
    expect((await runs(later))[0]?.status).toBe("completed");
    void plane;
  });
});

describe("requests", () => {
  it("pages through a list", async () => {
    const plane = await planeHarness().open();
    const all = await list<{ id: string }>(plane, "/workflows");
    const first = await call(plane, "GET /workflows", undefined, { query: { limit: "3" } });
    const cursor = first.headers!["x-next-cursor"]!;
    const rest = await call(plane, "GET /workflows", undefined, { query: { cursor } });
    expect([...(first.body as object[]), ...(rest.body as object[])]).toEqual(all);
    for (const query of [{ limit: "0" }, { cursor: "nope" }] as Record<string, string>[])
      expect((await call(plane, "GET /workflows", undefined, { query })).status).toBe(400);
  });

  it("runs each provider's demo and matches a workflow", async () => {
    const plane = await planeHarness().open();
    for (const provider of ["github", "linear", "sentry"]) {
      const { status, body } = await call(plane, "POST /events/demo", { provider });
      const { event, runs: started } = body as { event: EventEnvelope; runs: AgentRun[] };
      expect([provider, status, event.signatureStatus, started.length]).toEqual([
        provider,
        202,
        "demo",
        1,
      ]);
    }
  });

  it("drafts a connector and names its files", async () => {
    const plane = await planeHarness().open();
    const draft = await call(plane, "POST /forge", { prompt: "Read releases from GitHub" });
    expect(draft.body).toMatchObject({ filesDigest: expect.any(String) });
    expect(await call(plane, "POST /forge", { prompt: "short" })).toMatchObject({ status: 400 });
  });

  it("answers unknown routes with 404", async () => {
    const plane = await planeHarness().open();
    for (const route of ["GET /nothing", "DELETE /events/x", "POST /runs"])
      expect((await call(plane, route)).status).toBe(404);
  });
});
