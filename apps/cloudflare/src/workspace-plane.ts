import { DurableObject } from "cloudflare:workers";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  EventForgeStore,
  ExecutionPolicySchema,
  STATE_COLLECTIONS,
  assessGitHubIssueEvent,
  createForgeDraft,
  demoEvents,
  evaluatePolicy,
  forgeFilesDigest,
  isGitHubCiFailure,
  isGitHubIssueEvent,
  matchesWorkflow,
  normalizeEvent,
  type ActionProposal,
  type AgentRun,
  type AuthContext,
  type EventEnvelope,
  type ForgeJob,
  type StateChange,
  type StateSnapshot,
  type WorkflowDefinition,
  type WorkspaceRole,
} from "@eventforge/core";
import { isNew, takeShared, utcDay } from "./daily-usage.js";
import {
  DEFAULT_PROJECT,
  DEMO_REPOSITORY,
  compactPayload,
  githubRepository,
  headSha,
  hostedWorkflows,
  type HostedProvider,
} from "./hosted-events.js";
import { investigate, proposalBody, type Findings, type ModelBinding } from "./investigate.js";

const DAY_MS = 24 * 60 * 60_000;
export const RETENTION_DAYS = 30;
/** Stored bytes per workspace. All of it is also held in memory. */
export const MAX_STORED_BYTES = 16 * 1024 * 1024;
const PAGE_LIMIT = 100;
const REQUESTS_PER_MINUTE = 600;
/** Investigations a day in a workspace's first seven days. */
export const NEW_WORKSPACE_RUNS = 5;
const RUN_TIMEOUT_MS = 90_000;
/** Runs one alarm carries out before it hands over to the next one. */
const RUNS_PER_ALARM = 5;
const PROPOSAL_TTL_MS = DAY_MS;
const MAX_PROMPT = 2_000;
const INTERRUPTED = "Interrupted before it finished. It can be tried again.";
const PENDING_NOTE = "A proposal is waiting for approval; no write has been performed.";

export type PlaneActor = { id: string; name: string; role: WorkspaceRole };
export type PlaneRequest = {
  method: string;
  /** Without the /api/v1 prefix. */
  path: string;
  query: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
  actor: PlaneActor;
};
export type PlaneResponse = { status: number; body: unknown; headers?: Record<string, string> };
export type PlaneDelivery = {
  provider: HostedProvider;
  payload: Record<string, unknown>;
  deliveryId?: string;
  topic?: string;
  occurredAt?: string;
};
export type PlaneIntake =
  | { outcome: "stored"; eventId: string; runs: number }
  | { outcome: "duplicate"; eventId: string }
  | { outcome: "limit"; error: string };

type PlaneEnv = {
  AI?: ModelBinding;
  AI_MODEL?: string;
  AI_WORKSPACE_RUN_LIMIT?: string;
  AI_DAILY_RUN_LIMIT?: string;
  WORKSPACE_EVENT_LIMIT?: string;
  CONTROL_DB: D1Database;
};

/** A missing or unreadable limit is zero, so a typing mistake stops spending instead of freeing it. */
export function limitOf(value: string | undefined): number {
  return value !== undefined && /^\d{1,9}$/.test(value) ? Number(value) : 0;
}

const reply = (status: number, body: unknown, headers?: Record<string, string>): PlaneResponse => ({
  status,
  body,
  ...(headers ? { headers } : {}),
});
const refuse = (status: number, error: string, extra: object = {}): PlaneResponse =>
  reply(status, { error, ...extra });

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function optionalReason(value: unknown): string | undefined | false {
  if (value === undefined) return undefined;
  return typeof value === "string" && value.length >= 1 && value.length <= 500 ? value : false;
}

const forgeView = (job: ForgeJob) => ({
  ...job,
  filesDigest: forgeFilesDigest(job.generatedFiles),
});

/**
 * One workspace: its events, runs, proposals and audit trail, kept in this object's own
 * SQLite and served from memory. The Worker has already checked who is asking, their
 * role and their recent code; this object never sees another workspace's data.
 */
export class WorkspacePlane extends DurableObject<Env> {
  #store = new EventForgeStore();
  #workspaceId: string | undefined;
  #createdAt: string | undefined;
  #bytes = 0;
  #writeError: unknown;
  #destroyed = false;
  #window = { start: 0, count: 0 };
  #cancel = new Map<string, () => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.#createTables();
      // Before loading, so that too much stored data can never keep this from starting.
      this.#trim();
      this.#load();
      await this.#recoverRuns();
    });
  }

  get #settings(): PlaneEnv {
    return this.env as unknown as PlaneEnv;
  }

  #sql(query: string, ...bindings: (string | number | null)[]) {
    return this.ctx.storage.sql.exec(query, ...bindings).toArray();
  }

  #createTables(): void {
    for (const statement of [
      "create table if not exists meta (key text primary key, value text not null)",
      // `seq` keeps the order of creation when a record is updated.
      "create table if not exists records (seq integer primary key autoincrement, collection text not null, id text not null, body text not null, bytes integer not null, created_at text not null, unique (collection, id))",
      "create index if not exists records_age on records (created_at)",
      "create table if not exists daily (day text not null, kind text not null, count integer not null, primary key (day, kind))",
      "create table if not exists decisions (key text primary key, approved integer not null, created_at text not null)",
    ])
      this.#sql(statement);
  }

  #load(): void {
    this.#workspaceId = this.#sql("select value from meta where key = 'workspace_id'")[0]?.value as
      string | undefined;
    const snapshot = Object.fromEntries(
      STATE_COLLECTIONS.map((name) => [name, [] as unknown[]]),
    ) as Record<string, unknown[]>;
    this.#bytes = 0;
    for (const row of this.#sql("select collection, body, bytes from records order by seq")) {
      snapshot[row.collection as string]?.push(JSON.parse(row.body as string));
      this.#bytes += Number(row.bytes);
    }
    this.#store = new EventForgeStore();
    this.#store.hydrate(snapshot as StateSnapshot);
    this.#store.subscribeChanges((change) => this.#persist(change));
  }

  /** The store ignores what a listener throws, so a failed write is kept for `#change`. */
  #persist({ collection, id, body }: StateChange): void {
    try {
      const text = JSON.stringify(body);
      const previous = this.#sql(
        "select bytes from records where collection = ? and id = ?",
        collection,
        id,
      )[0];
      this.#sql(
        "insert into records (collection, id, body, bytes, created_at) values (?, ?, ?, ?, ?) on conflict (collection, id) do update set body = excluded.body, bytes = excluded.bytes",
        collection,
        id,
        text,
        text.length,
        new Date().toISOString(),
      );
      this.#bytes += text.length - Number(previous?.bytes ?? 0);
    } catch (error) {
      this.#writeError ??= error;
    }
  }

  /** All of the change is stored, or none of it and the memory goes back to what is stored. */
  #change<T>(operation: () => T): T {
    if (this.#destroyed) throw new Error("This workspace was deleted.");
    this.#writeError = undefined;
    let result: T;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const value = operation();
        if (this.#writeError) throw this.#writeError;
        return value;
      });
    } catch (error) {
      this.#load();
      throw error;
    }
    // Here, and not in each caller, so that no kind of change can grow without end.
    if (this.#bytes > MAX_STORED_BYTES) this.#prune();
    return result;
  }

  /** A restart ends the runs that were under way, and nothing else would close them. */
  async #recoverRuns(): Promise<void> {
    const stuck = this.#store.runs().filter((run) => run.status === "running");
    if (stuck.length)
      this.#change(() => {
        for (const run of stuck) this.#finish(run.id, { status: "failed", summary: INTERRUPTED });
      });
    // The daily alarm is what removes old records, also in a workspace without events.
    if (this.#workspaceId) await this.#wake(this.#hasQueued() ? 0 : DAY_MS);
  }

  async #open(workspaceId: string): Promise<void> {
    if (this.#workspaceId !== undefined && this.#workspaceId !== workspaceId)
      throw new Error("This object belongs to another workspace.");
    this.#createdAt ??=
      (
        await this.#settings.CONTROL_DB.prepare("select created_at from workspaces where id = ?")
          .bind(workspaceId)
          .first<{ created_at: string }>()
      )?.created_at ?? new Date().toISOString();
    if (this.#destroyed) throw new Error("This workspace was deleted.");
    const missing = hostedWorkflows(workspaceId).filter(
      (workflow) => !this.#store.workflowById(workflow.id),
    );
    if (this.#workspaceId !== undefined && !missing.length) return;
    this.#change(() => {
      this.#sql(
        "insert into meta (key, value) values ('workspace_id', ?) on conflict (key) do nothing",
        workspaceId,
      );
      // Added last to first, because the store lists the newest first.
      for (const workflow of missing.reverse()) this.#store.addWorkflow(workflow);
    });
    this.#workspaceId = workspaceId;
  }

  #count(kind: string): number {
    return Number(
      this.#sql("select count from daily where day = ? and kind = ?", utcDay(), kind)[0]?.count ??
        0,
    );
  }

  /** Takes one from the day's allowance. False, counting nothing, when it is used up. */
  #take(kind: string, limit: number): boolean {
    if (this.#count(kind) >= limit) return false;
    this.#sql(
      "insert into daily (day, kind, count) values (?, ?, 1) on conflict (day, kind) do update set count = count + 1",
      utcDay(),
      kind,
    );
    return true;
  }

  async #wake(delay: number): Promise<void> {
    const at = Date.now() + delay;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  /** Deletes everything this object holds. */
  async destroy(): Promise<void> {
    this.#destroyed = true;
    for (const cancel of this.#cancel.values()) cancel();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.#store = new EventForgeStore();
  }

  /** An entry about something kept outside this object, such as a webhook connection. */
  async note(workspaceId: string, subjectId: string, message: string): Promise<void> {
    await this.#open(workspaceId);
    this.#change(() => this.#store.audit(workspaceId, "connector", subjectId, message));
  }

  async deliver(workspaceId: string, delivery: PlaneDelivery): Promise<PlaneIntake> {
    await this.#open(workspaceId);
    return this.#ingest(workspaceId, delivery, "verified");
  }

  async #ingest(
    workspaceId: string,
    delivery: PlaneDelivery,
    signatureStatus: "verified" | "demo",
  ): Promise<PlaneIntake> {
    // First, so that what is over the limit costs nothing. A repeat is refused as well.
    const limit = limitOf(this.#settings.WORKSPACE_EVENT_LIMIT);
    if (this.#count("events") >= limit)
      return { outcome: "limit", error: `The limit of ${limit} events a day is reached.` };
    const event = normalizeEvent({
      provider: delivery.provider,
      workspaceId,
      projectId: DEFAULT_PROJECT,
      payload: delivery.payload,
      signatureStatus,
      deliveryId: delivery.deliveryId,
      topicHint: delivery.topic,
      occurredAt: delivery.occurredAt,
      repository: delivery.provider === "github" ? githubRepository(delivery.payload) : undefined,
    });
    // The checksum above covers the payload as it was sent.
    event.payload = compactPayload(event.payload);
    event.redactions = event.redactions.slice(0, 50);

    const intake = this.#change((): PlaneIntake => {
      const appended = this.#store.appendEvent(event);
      if (!appended.created) return { outcome: "duplicate", eventId: appended.event.id };
      this.#take("events", limit);
      const runs = this.#store
        .workflows(workspaceId)
        .filter((workflow) => matchesWorkflow(workflow, event))
        .map((workflow) => this.#startRun(workflow, event));
      return { outcome: "stored", eventId: event.id, runs: runs.length };
    });
    await this.#wake(this.#hasQueued() ? 0 : DAY_MS);
    return intake;
  }

  #hasQueued(): boolean {
    return this.#store.runs().some((run) => run.status === "queued");
  }

  /** Another run already looks at the same commit: one failed build sends many events. */
  #commitUnderReview(event: EventEnvelope): AgentRun | undefined {
    const sha = isGitHubCiFailure(event) ? headSha(event) : undefined;
    if (!sha) return undefined;
    return this.#store.runs().find((run) => {
      if (run.status === "failed") return false;
      const prior = this.#store.eventById(run.eventId);
      return (
        prior !== undefined &&
        prior.id !== event.id &&
        prior.signatureStatus === event.signatureStatus &&
        prior.repository === event.repository &&
        isGitHubCiFailure(prior) &&
        headSha(prior) === sha
      );
    });
  }

  /** Records a run and settles it at once when no model is needed or allowed. */
  #startRun(workflow: WorkflowDefinition, event: EventEnvelope): AgentRun {
    const workspaceId = event.workspaceId;
    this.#store.audit(
      workspaceId,
      "workflow_matched",
      workflow.id,
      `${workflow.name} matched ${event.provider}:${event.topic} event ${event.id}.`,
    );
    const run = this.#store.addRun({
      id: randomUUID(),
      workflowId: workflow.id,
      eventId: event.id,
      status: "queued",
      memoryIds: [],
      startedAt: new Date().toISOString(),
    });
    // Issue text is written by anyone, so it is assessed by fixed rules and never by a model.
    if (isGitHubIssueEvent(event)) {
      const assessment = assessGitHubIssueEvent(event);
      this.#finish(run.id, {
        status: assessment.status === "assessed" ? "completed" : "failed",
        summary: assessment.requestSummary,
      });
      this.#store.audit(
        workspaceId,
        "issue_review",
        run.id,
        `GitHub issue review ${assessment.status}; read-only.`,
      );
      return run;
    }
    const covering = this.#commitUnderReview(event);
    if (covering) {
      this.#finish(run.id, {
        status: "completed",
        summary: "This commit is already covered by an earlier investigation.",
      });
      this.#store.audit(
        workspaceId,
        "agent_run",
        run.id,
        `Not started: run ${covering.id} covers the same commit.`,
      );
      return run;
    }
    const limit = this.#runLimit();
    if (!this.#take("runs", limit))
      this.#refuseRun(
        run.id,
        `Not started: the limit of ${limit} investigations a day is reached.`,
      );
    return run;
  }

  #refuseRun(runId: string, reason: string): void {
    this.#finish(runId, { status: "failed", summary: reason });
    this.#store.audit(this.#workspaceId!, "agent_run", runId, reason);
  }

  #finish(runId: string, patch: Partial<AgentRun>): void {
    this.#store.updateRun(runId, { ...patch, finishedAt: new Date().toISOString() });
  }

  override async alarm(): Promise<void> {
    if (this.#destroyed || !this.#workspaceId) return;
    this.#expireProposals();
    this.#prune();
    for (let started = 0; started < RUNS_PER_ALARM; started += 1) {
      // The store lists the newest first; the oldest goes first.
      const next = this.#store
        .runs()
        .filter((run) => run.status === "queued")
        .at(-1);
      if (!next) break;
      await this.#execute(next.id);
      if (this.#destroyed) return;
    }
    await this.#wake(this.#hasQueued() ? 0 : this.#nextCheck());
  }

  /** The next proposal to expire, or a day. */
  #nextCheck(): number {
    const due = this.#store
      .actions()
      .filter((action) => action.status === "pending" && action.expiresAt)
      .map((action) => Date.parse(action.expiresAt!) - Date.now());
    return Math.max(1_000, Math.min(DAY_MS, ...due));
  }

  /** A new workspace gets less, so that opening many of them does not pay off. */
  #runLimit(): number {
    const limit = limitOf(this.#settings.AI_WORKSPACE_RUN_LIMIT);
    return isNew(this.#createdAt) ? Math.min(limit, NEW_WORKSPACE_RUNS) : limit;
  }

  async #execute(runId: string): Promise<void> {
    const run = () => this.#store.runs().find((candidate) => candidate.id === runId);
    const queued = run();
    const event = queued && this.#store.eventById(queued.eventId);
    const workflow = queued && this.#store.workflowById(queued.workflowId);
    if (!queued || !event || !workflow) {
      this.#change(() => this.#refuseRun(runId, "Not started: its event is no longer kept."));
      return;
    }
    if (!workflow.enabled) {
      this.#change(() => this.#refuseRun(runId, "Not started: the workflow was disabled."));
      return;
    }
    this.#change(() => {
      this.#store.updateRun(runId, { status: "running", startedAt: new Date().toISOString() });
      this.#store.audit(event.workspaceId, "agent_run", runId, "Investigation started.");
    });
    try {
      const { AI: ai, AI_MODEL: model } = this.#settings;
      if (!ai || !model) throw new Error("Investigations are not configured.");
      // The allowance all workspaces share. This is what bounds the model bill.
      await this.#open(event.workspaceId);
      const shared = limitOf(this.#settings.AI_DAILY_RUN_LIMIT);
      if (!(await takeShared(this.#settings.CONTROL_DB, "runs", shared, isNew(this.#createdAt)))) {
        this.#change(() =>
          this.#refuseRun(
            runId,
            "Not started: the service reached its investigation limit for today. Try again tomorrow.",
          ),
        );
        return;
      }
      // Every note here is a model's summary of text that third parties wrote. A signature
      // proves who sent that text, not that it is true, so a real delivery is judged
      // without notes. Older records marked "verified" are covered by this too.
      const memories =
        event.signatureStatus === "verified"
          ? []
          : this.#store.memory
              .query(event.workspaceId, event.projectId, JSON.stringify(event.payload), {
                limit: 5,
              })
              .map((memory) => memory.text);
      const findings = await this.#limited(
        runId,
        investigate(ai, model, { event, workflow, memories }),
      );
      // Cancelled, deleted or pruned meanwhile: the outcome is already recorded.
      if (this.#destroyed || run()?.status !== "running") return;
      this.#change(() => this.#complete(runId, event, workflow, findings));
    } catch (error) {
      if (this.#destroyed || run()?.status !== "running") return;
      console.error(
        JSON.stringify({
          event: "investigation_failed",
          runId,
          error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
        }),
      );
      this.#change(() => {
        this.#finish(runId, {
          status: "failed",
          summary: "The investigation failed. It can be tried again.",
        });
        this.#store.audit(event.workspaceId, "agent_run", runId, "Investigation failed.");
      });
    }
  }

  /** Ends the wait when the run is cancelled or takes too long. The model call itself cannot be stopped. */
  async #limited<T>(runId: string, work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The model took too long.")), RUN_TIMEOUT_MS);
      this.#cancel.set(runId, () => reject(new Error("Cancelled.")));
    });
    try {
      return await Promise.race([work, ended]);
    } finally {
      clearTimeout(timer);
      this.#cancel.delete(runId);
    }
  }

  #complete(
    runId: string,
    event: EventEnvelope,
    workflow: WorkflowDefinition,
    findings: Findings,
  ): void {
    this.#store.memory.remember({
      workspaceId: event.workspaceId,
      projectId: event.projectId,
      text: findings.summary,
      tags: [event.provider, event.topic, "agent-summary"],
      // Written by the model, whatever the signature of the event.
      origin: "unverified",
    });
    const proposal = this.#proposalFor(event, workflow, findings);
    if (proposal) this.#store.addAction(proposal);
    this.#finish(runId, {
      status: proposal ? "waiting_for_approval" : "completed",
      summary: proposal ? `${findings.summary} ${PENDING_NOTE}` : findings.summary,
      structuredResult: findings,
      ...(proposal ? { actionProposalId: proposal.id } : {}),
    });
    this.#store.audit(
      event.workspaceId,
      "agent_run",
      runId,
      proposal
        ? "Investigation completed; a proposal is waiting for approval."
        : "Investigation completed read-only.",
    );
  }

  /**
   * Hosted investigations of real deliveries are read-only: what a provider sends must
   * never lead to a proposed write. The bundled demo shows how a decision works.
   */
  #proposalFor(
    event: EventEnvelope,
    workflow: WorkflowDefinition,
    findings: Findings,
  ): ActionProposal | undefined {
    if (event.signatureStatus !== "demo" || !isGitHubCiFailure(event)) return undefined;
    const capabilities = ["write_files", "git_commit", "provider_write"];
    const decision = evaluatePolicy(workflow.policy, {
      actor: this.#authContext({ id: "automation", name: "automation", role: "operator" }),
      provider: event.provider,
      repository: event.repository,
      paths: [],
      domains: ["api.github.com"],
      capabilities,
    });
    if (!decision.allowed) return undefined;
    const now = Date.now();
    return {
      id: randomUUID(),
      workflowId: workflow.id,
      eventId: event.id,
      title: "Create a remediation branch and PR proposal (demo)",
      type: "open_pull_request",
      risk: findings.risk,
      diff: proposalBody(findings),
      requiredCapabilities: capabilities,
      resources: {
        provider: event.provider,
        repository: event.repository,
        paths: [],
        domains: ["api.github.com"],
      },
      policyVersion: decision.policyVersion,
      policySnapshotHash: decision.policyDigest,
      version: 1,
      status: "pending",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + PROPOSAL_TTL_MS).toISOString(),
      auditEventIds: [],
    };
  }

  #authContext(actor: PlaneActor): AuthContext {
    return {
      actorId: actor.name,
      workspaceId: this.#workspaceId!,
      role: actor.role,
      mfaVerified: false,
      scopes: [],
    };
  }

  /** Closes the run that waited for a proposal. */
  #settle(actionId: string, outcome: string): void {
    const run = this.#store
      .runs()
      .find((item) => item.actionProposalId === actionId && item.status === "waiting_for_approval");
    if (!run) return;
    const analysis = (run.summary ?? "").replace(PENDING_NOTE, "").trim();
    this.#finish(run.id, { status: "completed", summary: `${analysis} ${outcome}`.trim() });
  }

  #expireProposals(): void {
    const now = Date.now();
    const due = this.#store
      .actions()
      .some((item) => item.status === "pending" && Date.parse(item.expiresAt ?? "") <= now);
    if (!due) return;
    this.#change(() => {
      for (const action of this.#store.expireActions())
        this.#settle(action.id, "The proposal expired; no write was performed.");
    });
  }

  /** Removes what is past its time, then the oldest records while there are too many. */
  #prune(): void {
    if (this.#trim()) this.#load();
  }

  /** The stored half of `#prune`. True when it removed something. */
  #trim(): boolean {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY_MS).toISOString();
    const stored = this.#sql(
      "select coalesce(sum(bytes), 0) as bytes, coalesce(sum(collection <> 'workflows' and created_at < ?), 0) as old from records",
      cutoff,
    )[0];
    if (!Number(stored?.old) && Number(stored?.bytes) <= MAX_STORED_BYTES) return false;
    this.ctx.storage.transactionSync(() => {
      this.#sql("delete from records where collection <> 'workflows' and created_at < ?", cutoff);
      this.#sql("delete from decisions where created_at < ?", cutoff);
      this.#sql("delete from daily where day < ?", cutoff.slice(0, 10));
      let bytes = Number(
        this.#sql("select coalesce(sum(bytes), 0) as bytes from records")[0]?.bytes,
      );
      if (bytes <= MAX_STORED_BYTES) return;
      // Down to three quarters, so that a full workspace does not do this for every event.
      for (const row of this.#sql(
        "select seq, bytes from records where collection <> 'workflows' order by seq",
      )) {
        if (bytes <= MAX_STORED_BYTES * 0.75) break;
        this.#sql("delete from records where seq = ?", Number(row.seq));
        bytes -= Number(row.bytes);
      }
    });
    return true;
  }

  #limitedRate(): boolean {
    const now = Date.now();
    if (now - this.#window.start >= 60_000) this.#window = { start: now, count: 0 };
    this.#window.count += 1;
    return this.#window.count > REQUESTS_PER_MINUTE;
  }

  async handle(workspaceId: string, request: PlaneRequest): Promise<PlaneResponse> {
    await this.#open(workspaceId);
    if (this.#limitedRate()) return refuse(429, "Too many requests.", { code: "LIMIT_REACHED" });
    const [resource = "", id, verb] = request.path.split("/").filter(Boolean);
    const route = `${request.method} /${resource}${id ? "/:id" : ""}${verb ? `/${verb}` : ""}`;
    const store = this.#store;
    switch (route) {
      case "GET /health":
        return reply(200, {
          ok: true,
          runtime: "hosted",
          runner: "workers-ai",
          store: { mode: "durable-object" },
        });
      case "GET /usage":
        return reply(200, {
          runsToday: this.#count("runs"),
          runsPerDay: this.#runLimit(),
          eventsToday: this.#count("events"),
          eventsPerDay: limitOf(this.#settings.WORKSPACE_EVENT_LIMIT),
          retentionDays: RETENTION_DAYS,
        });
      case "GET /events":
        return this.#page(store.events(workspaceId), request.query);
      case "GET /runs":
        return this.#page(store.runs(), request.query);
      case "GET /audit":
        return this.#page(store.auditEntries(workspaceId), request.query);
      case "GET /workflows":
        return this.#page(store.workflows(workspaceId), request.query);
      case "GET /forge":
        return this.#page(store.forgeJobs(workspaceId).map(forgeView), request.query);
      case "GET /actions":
        this.#expireProposals();
        return this.#page(this.#store.actions(workspaceId), request.query);
      case "GET /actions/:id": {
        this.#expireProposals();
        const action = this.#store.actionById(id!);
        return action ? reply(200, action) : refuse(404, "Action not found.");
      }
      case "GET /memory":
        return reply(
          200,
          store.memory.query(
            workspaceId,
            DEFAULT_PROJECT,
            (request.query.q || "event").slice(0, 500),
            { limit: 20 },
          ),
        );
      case "GET /relay":
        return refuse(409, "The hosted service receives webhooks directly and has no relay.");
      case "POST /agent-runs":
        return this.#requestRun(request);
      case "POST /agent-runs/:id/cancel":
        return this.#cancelRun(id!, request);
      case "POST /actions/:id/decision":
        return this.#decide(id!, request);
      case "POST /forge":
        return this.#forge(workspaceId, request);
      case "POST /forge/:id/decision":
        return this.#decideForge(id!, request);
      case "PATCH /workflows/:id/enabled":
        return this.#setEnabled(id!, request);
      case "PATCH /workflows/:id/policy":
        return this.#setPolicy(id!, request);
      default:
        // Its second part is a name and not an id, so the pattern above does not match it.
        if (request.method === "POST" && request.path === "/events/demo")
          return this.#demo(workspaceId, request);
        return refuse(404, "Unknown route.");
    }
  }

  #page<T extends { id: string }>(items: T[], query: Record<string, string>): PlaneResponse {
    let rest = items;
    if (query.cursor !== undefined) {
      const index = items.findIndex((item) => item.id === query.cursor);
      if (index < 0) return refuse(400, "Unknown cursor.");
      rest = items.slice(index + 1);
    }
    if (query.limit !== undefined && !/^[1-9]\d{0,8}$/.test(query.limit))
      return refuse(400, "limit must be a positive whole number.");
    const page = rest.slice(0, Math.min(Number(query.limit ?? PAGE_LIMIT), PAGE_LIMIT));
    const next = rest.length > page.length ? page.at(-1)?.id : undefined;
    return reply(200, page, next ? { "x-next-cursor": next } : undefined);
  }

  async #demo(workspaceId: string, request: PlaneRequest): Promise<PlaneResponse> {
    const provider = record(request.body).provider ?? "github";
    const demo =
      provider === "github"
        ? {
            topic: "check_run",
            payload: {
              ...demoEvents.githubCiFailure,
              repository: { full_name: DEMO_REPOSITORY, default_branch: "main" },
            },
          }
        : provider === "linear"
          ? { topic: "create", payload: demoEvents.linearIssue }
          : provider === "sentry"
            ? // Sentry names the resource in a header and the change in the body.
              { topic: "issue", payload: demoEvents.sentryIssue }
            : undefined;
    if (!demo) return refuse(400, "provider must be github, linear or sentry.");
    const intake = await this.#ingest(
      workspaceId,
      {
        provider: provider as HostedProvider,
        payload: structuredClone(demo.payload) as unknown as Record<string, unknown>,
        topic: demo.topic,
        deliveryId: `demo-${randomUUID()}`,
      },
      "demo",
    );
    if (intake.outcome === "limit") return refuse(429, intake.error, { code: "LIMIT_REACHED" });
    return reply(202, {
      duplicate: intake.outcome === "duplicate",
      event: this.#store.eventById(intake.eventId),
      runs: this.#store.runs().filter((run) => run.eventId === intake.eventId),
    });
  }

  async #requestRun(request: PlaneRequest): Promise<PlaneResponse> {
    const { workflowId, eventId } = record(request.body);
    const workflow = this.#store.workflowById(String(workflowId));
    const event = this.#store.eventById(String(eventId));
    if (!workflow || !event) return refuse(404, "Workflow or event not found.");
    // These end the same way every time and use no allowance, so one of each is enough.
    const settled = isGitHubIssueEvent(event) || this.#commitUnderReview(event) !== undefined;
    const existing = this.#store
      .runs()
      .find(
        (run) =>
          run.workflowId === workflow.id &&
          run.eventId === event.id &&
          (settled || run.status === "queued" || run.status === "running"),
      );
    if (existing) return reply(202, existing);
    if (!workflow.enabled) return refuse(409, "Enable the workflow first.");
    const limit = this.#runLimit();
    if (!settled && this.#count("runs") >= limit)
      return refuse(429, `The limit of ${limit} investigations a day is reached.`, {
        code: "LIMIT_REACHED",
      });
    const run = this.#change(() => this.#startRun(workflow, event));
    if (this.#hasQueued()) await this.#wake(0);
    return reply(202, structuredClone(run));
  }

  #cancelRun(id: string, request: PlaneRequest): PlaneResponse {
    const reason = optionalReason(record(request.body).reason);
    if (reason === false) return refuse(400, "reason must have 1 to 500 characters.");
    const run = this.#store.runs().find((candidate) => candidate.id === id);
    if (!run) return refuse(404, "Run not found.");
    if (run.cancelledAt) return reply(200, run);
    if (run.status !== "queued" && run.status !== "running")
      return refuse(409, `Run is already ${run.status}.`, { run });
    this.#change(() => {
      const now = new Date().toISOString();
      this.#finish(id, {
        status: "failed",
        summary: `Cancelled: ${reason ?? "no reason given."}`,
        cancelledAt: now,
        cancelledBy: request.actor.name,
      });
      this.#store.audit(
        this.#workspaceId!,
        "agent_run",
        id,
        `${request.actor.name} cancelled the run. Reason: ${reason ?? "no reason given."}`,
      );
    });
    this.#cancel.get(id)?.();
    return reply(
      200,
      this.#store.runs().find((candidate) => candidate.id === id),
    );
  }

  /** The earlier decision made with this key, so that a repeated request changes nothing. */
  #repeated(scope: string, request: PlaneRequest, approved: boolean): "same" | "opposite" | "new" {
    if (!request.idempotencyKey) return "new";
    const earlier = this.#sql(
      "select approved from decisions where key = ?",
      `${scope}:${request.idempotencyKey.slice(0, 200)}`,
    )[0];
    if (!earlier) return "new";
    return Boolean(earlier.approved) === approved ? "same" : "opposite";
  }

  #remember(scope: string, request: PlaneRequest, approved: boolean): void {
    if (request.idempotencyKey)
      this.#sql(
        "insert into decisions (key, approved, created_at) values (?, ?, ?) on conflict (key) do nothing",
        `${scope}:${request.idempotencyKey.slice(0, 200)}`,
        approved ? 1 : 0,
        new Date().toISOString(),
      );
  }

  #decide(id: string, request: PlaneRequest): PlaneResponse {
    const { approved, version, reason: given } = record(request.body);
    const reason = optionalReason(given);
    if (
      typeof approved !== "boolean" ||
      reason === false ||
      (version !== undefined && !(Number.isSafeInteger(version) && Number(version) > 0))
    )
      return refuse(400, "Expected approved, and optionally version and reason.");
    this.#expireProposals();
    const action = this.#store.actionById(id);
    if (!action) return refuse(404, "Action not found.");
    const scope = `action:${id}`;
    const repeated = this.#repeated(scope, request, approved);
    if (repeated === "same") return reply(200, action);
    if (repeated === "opposite")
      return refuse(409, "Idempotency-Key was already used for the opposite decision.", { action });
    const workflow = this.#store.workflowById(action.workflowId);
    if (!workflow) return refuse(409, "Action workflow no longer exists.");
    // A rejection grants nothing, so only an approval has to pass the policy.
    if (approved && action.status === "pending") {
      const policy = evaluatePolicy(workflow.policy, {
        actor: this.#authContext(request.actor),
        provider: action.resources.provider,
        repository: action.resources.repository,
        paths: action.resources.paths,
        domains: action.resources.domains,
        capabilities: action.requiredCapabilities,
      });
      if (
        policy.policyVersion !== action.policyVersion ||
        policy.policyDigest !== action.policySnapshotHash
      )
        return refuse(409, "Action does not match the current policy. Reject it instead.");
      if (!policy.allowed)
        return refuse(403, "Current policy denies this action.", { reasons: policy.reasons });
    }
    return this.#change(() => {
      const decided = this.#store.decideAction(id, {
        approved,
        reviewer: request.actor.name,
        expectedVersion: version as number | undefined,
        reason,
      });
      if (decided.error) return refuse(409, decided.message ?? "", { action: decided.value });
      this.#settle(
        id,
        approved
          ? "Proposal approved and recorded; nothing was executed."
          : "Proposal rejected; no write was performed.",
      );
      this.#remember(scope, request, approved);
      return reply(200, structuredClone(decided.value));
    });
  }

  #forge(workspaceId: string, request: PlaneRequest): PlaneResponse {
    const { prompt } = record(request.body);
    if (typeof prompt !== "string" || prompt.trim().length < 8 || prompt.length > MAX_PROMPT)
      return refuse(400, `Describe the connector in 8 to ${MAX_PROMPT} characters.`);
    const job = this.#change(() => {
      const draft = this.#store.addForge(createForgeDraft(workspaceId, prompt));
      this.#store.audit(workspaceId, "forge", draft.id, `Forge draft ${draft.status}.`);
      return draft;
    });
    return reply(job.status === "validated" ? 201 : 422, forgeView(job));
  }

  #decideForge(id: string, request: PlaneRequest): PlaneResponse {
    const { approved, filesDigest } = record(request.body);
    if (
      typeof approved !== "boolean" ||
      (filesDigest !== undefined && typeof filesDigest !== "string")
    )
      return refuse(400, "Expected approved, and optionally filesDigest.");
    const job = this.#store.forgeById(id);
    if (!job) return refuse(404, "Forge job not found.");
    if (filesDigest !== undefined && filesDigest !== forgeFilesDigest(job.generatedFiles))
      return refuse(409, "The generated files differ from the ones named by filesDigest.", {
        job: forgeView(job),
      });
    const scope = `forge:${id}`;
    const repeated = this.#repeated(scope, request, approved);
    if (repeated === "same") return reply(200, forgeView(job));
    if (repeated === "opposite")
      return refuse(409, "Idempotency-Key was already used for the opposite decision.", {
        job: forgeView(job),
      });
    return this.#change(() => {
      const decided = this.#store.decideForge(id, approved, request.actor.name);
      if (decided.error || !decided.value)
        return refuse(409, decided.message ?? "", { job: decided.value });
      this.#remember(scope, request, approved);
      return reply(200, forgeView(structuredClone(decided.value)));
    });
  }

  #setEnabled(id: string, request: PlaneRequest): PlaneResponse {
    const { enabled } = record(request.body);
    if (typeof enabled !== "boolean") return refuse(400, "enabled must be true or false.");
    const workflow = this.#store.workflowById(id);
    if (!workflow) return refuse(404, "Workflow not found.");
    if (workflow.enabled === enabled) return reply(200, workflow);
    return this.#change(() => {
      const updated = this.#store.setWorkflowEnabled(id, enabled);
      this.#store.audit(
        this.#workspaceId!,
        "workflow",
        id,
        `${request.actor.name} ${enabled ? "enabled" : "disabled"} the workflow.`,
      );
      return reply(200, structuredClone(updated));
    });
  }

  #setPolicy(id: string, request: PlaneRequest): PlaneResponse {
    const workflow = this.#store.workflowById(id);
    if (!workflow) return refuse(404, "Workflow not found.");
    // Every field is stated: one left out would otherwise get a default.
    const given = record(request.body);
    const missing = [
      "approvalMode",
      "allowedCapabilities",
      "allowedRepositories",
      "allowedPaths",
      "allowedDomains",
      "allowedProviders",
    ].filter((name) => given[name] === undefined);
    if (missing.length)
      return refuse(400, `Missing policy fields: ${missing.join(", ")}.`, { missing });
    const parsed = ExecutionPolicySchema.safeParse(given);
    if (!parsed.success) return reply(400, { error: parsed.error.flatten() });
    const { version } = workflow.policy;
    if (isDeepStrictEqual(workflow.policy, { ...parsed.data, version }))
      return reply(200, workflow);
    return this.#change(() => {
      const updated = this.#store.updateWorkflowPolicy(id, {
        ...parsed.data,
        version: version + 1,
      });
      this.#store.audit(
        this.#workspaceId!,
        "workflow",
        id,
        `${request.actor.name} changed the policy to version ${version + 1}.`,
      );
      return reply(200, structuredClone(updated));
    });
  }
}
