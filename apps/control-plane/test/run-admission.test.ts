import { createHmac, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventForgeStore, normalizeEvent, type AgentRun } from "@eventforge/core";
import { createApp } from "../src/app.js";
import { resolveRuntimeConfig } from "../src/runtime.js";

const failure = {
  check_run: { conclusion: "failure" },
  repository: { full_name: "eventforge/demo-service" },
};

async function heldApp(store = new EventForgeStore()) {
  const release: Array<(threadId?: string) => void> = [];
  const fail: Array<(error: Error) => void> = [];
  const threads: Array<string | undefined> = [];
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", "admission-secret");
  const app = await createApp({
    store,
    persistAudit: false,
    runner: {
      investigate: ({ threadId }) =>
        new Promise((resolve, reject) => {
          threads.push(threadId);
          release.push((id) => resolve({ summary: "investigated", threadId: id }));
          fail.push(reject);
        }),
    },
  });
  let sequence = 0;
  const webhook = (topic: string, body: Record<string, unknown>) => {
    // Each call is a new delivery: an identical body would be treated as a replay.
    const payload = JSON.stringify({ ...body, sequence: (sequence += 1) });
    return app.inject({
      method: "POST",
      url: "/webhooks/github",
      payload,
      headers: {
        "content-type": "application/json",
        "x-github-delivery": randomUUID(),
        "x-github-event": topic,
        "x-hub-signature-256": `sha256=${createHmac("sha256", "admission-secret").update(payload).digest("hex")}`,
      },
    });
  };
  // Calling then() sends the request now; the response waits for runs that started at once.
  const emit = () =>
    app
      .inject({
        method: "POST",
        url: "/events",
        payload: { provider: "github", topic: "check_run", payload: failure },
      })
      .then((response) => response);
  const statuses = () =>
    store
      .runs()
      .map((run) => run.status)
      .reverse();
  return { app, store, release, fail, threads, emit, webhook, statuses };
}

afterEach(() => vi.unstubAllEnvs());

describe("automatic agent-run admission", () => {
  it("queues runs over the concurrency cap and starts them later", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_CONCURRENCY", "1");
    const { app, store, release, emit, statuses } = await heldApp();
    const first = emit();
    await vi.waitFor(() => expect(release).toHaveLength(1));
    const second = await emit();
    expect(second.statusCode).toBe(202);
    expect(second.json().runs).toMatchObject([
      { status: "queued", summary: "Waiting for a free agent slot." },
    ]);
    expect(statuses()).toEqual(["running", "queued"]);
    release[0]!();
    await first;
    await vi.waitFor(() => expect(release).toHaveLength(2));
    expect(statuses()).toEqual(["completed", "running"]);
    release[1]!();
    await vi.waitFor(() =>
      expect(store.runs().every((run) => run.status !== "running")).toBe(true),
    );
    await app.close();
  });

  it("stores the event and shows the reason when the hourly quota is used up", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_RUNS_PER_HOUR", "1");
    const { app, store, release, emit, statuses } = await heldApp();
    const first = emit();
    await vi.waitFor(() => expect(release).toHaveLength(1));
    const second = await emit();
    expect(second.statusCode).toBe(202);
    expect(second.json().runs[0]).toMatchObject({
      status: "failed",
      summary: expect.stringContaining("hourly agent-run quota"),
    });
    expect(store.events()).toHaveLength(2);
    expect(store.auditEntries().some((entry) => entry.message.includes("quota"))).toBe(true);
    expect(statuses()).toEqual(["running", "failed"]);
    expect(release).toHaveLength(1);
    release[0]!();
    await first;
    await app.close();
  });

  it("bounds the queue for automatic and manual runs", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_CONCURRENCY", "1");
    vi.stubEnv("EVENTFORGE_AGENT_QUEUE_LIMIT", "1");
    const { app, store, release, emit, statuses } = await heldApp();
    const first = emit();
    await vi.waitFor(() => expect(release).toHaveLength(1));
    await emit();
    const third = await emit();
    expect(third.json().runs[0]).toMatchObject({
      status: "failed",
      summary: expect.stringContaining("queue is full"),
    });
    const manual = await app.inject({
      method: "POST",
      url: "/agent-runs",
      payload: { workflowId: store.runs()[0]!.workflowId, eventId: store.runs()[0]!.eventId },
    });
    expect(manual.statusCode).toBe(429);
    expect(statuses()).toEqual(["running", "queued", "failed"]);
    release[0]!();
    await first;
    await app.close();
  });

  it("starts runs that were stored as queued before a restart", async () => {
    const store = new EventForgeStore();
    const setup = await createApp({ store, persistAudit: false });
    const workflow = store.workflows().find((item) => item.trigger.topic === "check_run")!;
    await setup.close();
    const event = normalizeEvent({
      provider: "github",
      workspaceId: workflow.workspaceId,
      projectId: workflow.projectId,
      payload: failure,
      signatureStatus: "verified",
      deliveryId: "before-restart",
    });
    store.appendEvent(event);
    const run: AgentRun = {
      id: randomUUID(),
      workflowId: workflow.id,
      eventId: event.id,
      status: "queued",
      memoryIds: [],
      startedAt: new Date().toISOString(),
    };
    store.addRun(run);
    const { app, release } = await heldApp(store);
    expect(release).toHaveLength(1);
    release[0]!();
    await vi.waitFor(() => expect(store.runs()[0]?.status).toBe("completed"));
    await app.close();
  });

  it("applies the quota to signed webhooks and still accepts them", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_RUNS_PER_HOUR", "1");
    const { app, store, release, webhook, statuses } = await heldApp();
    expect((await webhook("check_run", failure)).statusCode).toBe(202);
    expect((await webhook("check_run", failure)).statusCode).toBe(202);
    expect(store.events()).toHaveLength(2);
    expect(statuses()).toEqual(["running", "failed"]);
    expect(store.runs()[0]?.summary).toContain("hourly agent-run quota");
    release[0]!();
    await app.close();
  });

  it("counts webhook runs apart from operator runs", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_RUNS_PER_HOUR", "1");
    const { app, release, emit, webhook, statuses } = await heldApp();
    await webhook("check_run", failure);
    await webhook("check_run", failure);
    const manual = emit();
    await vi.waitFor(() => expect(release).toHaveLength(2));
    expect(statuses()).toEqual(["running", "failed", "running"]);
    release[0]!();
    release[1]!();
    await manual;
    await app.close();
  });

  it("fails a run that exceeds its time limit and frees the slot", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_CONCURRENCY", "1");
    vi.stubEnv("EVENTFORGE_AGENT_RUN_TIMEOUT_SECONDS", "1");
    const { app, store, release, webhook } = await heldApp();
    await webhook("check_run", failure);
    await webhook("check_run", failure);
    await vi.waitFor(() => expect(release).toHaveLength(2), { timeout: 3_000 });
    expect(store.runs()[1]).toMatchObject({
      status: "failed",
      summary: "Agent run timed out after 1 second(s).",
    });
    release[1]!();
    await app.close();
  });

  it("closes a run the previous process left running", async () => {
    const store = new EventForgeStore();
    const run: AgentRun = {
      id: randomUUID(),
      workflowId: randomUUID(),
      eventId: randomUUID(),
      status: "running",
      memoryIds: [],
      startedAt: new Date().toISOString(),
    };
    store.addRun(run);
    const { app, release } = await heldApp(store);
    expect(store.runs()[0]).toMatchObject({
      status: "failed",
      summary: "Interrupted by a control plane restart.",
    });
    expect(release).toHaveLength(0);
    await app.close();
  });

  it("does not execute a workflow disabled while its run waited", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_CONCURRENCY", "1");
    const { app, store, release, webhook, statuses } = await heldApp();
    await webhook("check_run", failure);
    await webhook("check_run", failure);
    const workflow = store.workflowById(store.runs()[0]!.workflowId)!;
    store.addWorkflow({ ...workflow, enabled: false });
    release[0]!();
    // The run that had already started still ends in a proposal for review.
    await vi.waitFor(() => expect(statuses()).toEqual(["waiting_for_approval", "failed"]));
    expect(release).toHaveLength(1);
    await app.close();
  });

  it("answers a manual run at once and returns it again on a repeat", async () => {
    const { app, store, release, webhook } = await heldApp();
    await webhook("check_run", failure);
    release[0]!();
    await vi.waitFor(() => expect(store.runs()[0]?.finishedAt).toBeDefined());
    const { workflowId, eventId } = store.runs()[0]!;
    const request = () =>
      app.inject({ method: "POST", url: "/agent-runs", payload: { workflowId, eventId } });
    const first = await request();
    expect(first.statusCode).toBe(202);
    expect(first.json()).toMatchObject({ status: "running" });
    expect((await request()).json().id).toBe(first.json().id);
    expect(release).toHaveLength(2);
    release[1]!();
    await app.close();
  });

  it("reports a relay that is still starting instead of holding the request", async () => {
    const app = await createApp({
      persistAudit: false,
      relayWaitMs: 10,
      relayController: {
        ensure: () => new Promise(() => undefined),
        status: () => ({ state: "starting", provider: "github" }),
        close: async () => undefined,
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/relay/ensure",
      payload: { provider: "github" },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ state: "starting" });
    await app.close();
  });

  it("keeps one pending proposal for the failures of a commit", async () => {
    const { app, store, release, webhook } = await heldApp();
    const sha = "a".repeat(40);
    const { repository } = failure;
    await webhook("check_run", {
      check_run: { conclusion: "failure", head_sha: sha },
      repository,
    });
    await webhook("workflow_run", {
      action: "completed",
      workflow_run: { conclusion: "failure", head_sha: sha },
      repository,
    });
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release[0]!();
    release[1]!();
    await vi.waitFor(() => expect(store.runs().every((run) => run.finishedAt)).toBe(true));
    expect(store.actions("demo-workspace")).toHaveLength(1);
    expect(
      store
        .runs()
        .map((run) => run.status)
        .sort(),
    ).toEqual(["completed", "waiting_for_approval"]);
    await app.close();
  });

  it("expires an undecided proposal without waiting for a decision", async () => {
    const { app, store, release, webhook } = await heldApp();
    await webhook("check_run", failure);
    release[0]!();
    await vi.waitFor(() => expect(store.runs()[0]?.finishedAt).toBeDefined());
    const action = store.actions()[0]!;
    action.expiresAt = new Date(Date.now() - 1_000).toISOString();
    const listed = await app.inject({ method: "GET", url: "/actions" });
    expect(listed.json()[0]).toMatchObject({ status: "expired", version: 2 });
    expect(store.runs()[0]).toMatchObject({
      status: "completed",
      summary: expect.stringContaining("Proposal expired"),
    });
    expect(
      store.auditEntries().filter((entry) => entry.message.startsWith("Approval window expired")),
    ).toHaveLength(1);
    await app.close();
  });

  const pullRequest = {
    action: "opened",
    number: 5,
    pull_request: { number: 5 },
    repository: failure.repository,
  };

  it("resumes the last started run of a pull request, not one still queued", async () => {
    vi.stubEnv("EVENTFORGE_AGENT_CONCURRENCY", "1");
    const { app, release, threads, webhook } = await heldApp();
    for (let index = 0; index < 3; index += 1) await webhook("pull_request", pullRequest);
    release[0]!("thread-1");
    await vi.waitFor(() => expect(release).toHaveLength(2));
    expect(threads).toEqual([undefined, "thread-1"]);
    release[1]!("thread-2");
    await vi.waitFor(() => expect(release).toHaveLength(3));
    release[2]!("thread-3");
    await app.close();
  });

  it("starts a fresh thread after a run that failed", async () => {
    const { app, release, fail, threads, store, webhook } = await heldApp();
    const settled = () =>
      vi.waitFor(() => expect(store.runs().every((run) => run.finishedAt)).toBe(true));
    await webhook("pull_request", pullRequest);
    release[0]!("thread-1");
    await settled();
    await webhook("pull_request", pullRequest);
    fail[1]!(new Error("resume failed"));
    await settled();
    await webhook("pull_request", pullRequest);
    expect(threads).toEqual([undefined, "thread-1", undefined]);
    release[2]!("thread-3");
    await app.close();
  });

  it.each([
    "EVENTFORGE_AGENT_CONCURRENCY",
    "EVENTFORGE_AGENT_QUEUE_LIMIT",
    "EVENTFORGE_AGENT_RUN_TIMEOUT_SECONDS",
    "EVENTFORGE_WEBHOOK_RUNS_PER_HOUR",
  ])("rejects a %s that is not a positive integer", (name) => {
    for (const value of ["0", "-1", "1.5", "many", ""])
      expect(() => resolveRuntimeConfig({ [name]: value })).toThrow(name);
    expect(() => resolveRuntimeConfig({ [name]: "3" })).not.toThrow();
  });
});
