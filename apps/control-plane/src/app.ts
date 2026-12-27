import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import cors from "@fastify/cors";
import rawBody from "fastify-raw-body";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { paginate, pageSize, type PageQuery } from "./pagination.js";
import { RateLimiterMemory, type RateLimiterRes } from "rate-limiter-flexible";
import { z } from "zod";
import {
  EventForgeStore,
  ExecutionPolicySchema,
  WorkflowDefinitionSchema,
  createForgeDraft,
  forgeFilesDigest,
  demoEvents,
  githubPullRequestNumber,
  assessGitHubIssueEvent,
  isGitHubCiFailure,
  isGitHubIssueEvent,
  isGitHubPullRequestReviewEvent,
  matchesWorkflow,
  normalizeEvent,
  evaluatePolicy,
  providerAdapters,
  type ActionProposal,
  type AgentRun,
  type AuthContext,
  type EventEnvelope,
  type ForgeJob,
  type Provider,
  type WorkflowDefinition,
} from "@eventforge/core";
import { reconcileBuiltinWorkflows } from "./builtin-workflows.js";
import { createRunner, type AgentResult, type AgentRunner } from "./runner.js";
import { RunQueue } from "./run-queue.js";
import { proposalContent } from "./proposal.js";
import { PostgresAuditSink } from "./postgres-audit.js";
import {
  createAutomationAuthContext,
  FixedWindowLimiter,
  resolveRuntimeConfig,
  type RequestAuthenticator,
} from "./runtime.js";
import type { RelayController } from "./local-relay.js";
import type { TunnelProvisioner } from "./managed-tunnel.js";
import { GitHubInstallationRegistry, type GitHubInstallation } from "./github-app.js";
import { createNotifierFromEnv, type NotificationStatus, type WebhookNotifier } from "./notify.js";
import type { StateStoreStatus } from "./state-sync.js";

/**
 * Deterministic UUID for a built-in workflow so persisted runs and proposals keep
 * pointing at the same workflow after a restart.
 */
export function builtinWorkflowId(workspaceId: string, key: string): string {
  const hex = createHash("sha256").update(`eventforge-builtin:${workspaceId}:${key}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const DEFAULT_WORKSPACE = "demo-workspace";
const DEFAULT_PROJECT = "eventforge-demo-service";
const LOCAL_CONSOLE_ORIGIN = "http://localhost:5173";
const RECENT_MFA_WINDOW_MS = 15 * 60 * 1000;
const DEMO_REPOSITORY = "eventforge/demo-service";
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const PROPOSAL_PENDING_NOTE =
  "A remediation proposal is waiting for approval; no write has been performed.";
/** Opens the summary of every run that was refused before it started. */
const NOT_STARTED = "Not started:";

type RunSource = "webhook" | "manual";

/** Below the 10 second timeout of the MCP and Hermes clients. */
const RELAY_WAIT_MS = 8_000;

const EXPIRY_SWEEP_MS = 60_000;
/** Newest matching events a policy preview reports on. */
const PREVIEW_EVENT_LIMIT = 50;

/**
 * Repositories the built-in GitHub workflows may propose writes for. Explicit
 * EVENTFORGE_ALLOWED_REPOS (comma separated) wins; otherwise the configured
 * EVENTFORGE_GITHUB_REPOSITORY; otherwise GITHUB_REPOSITORY (set by GitHub
 * Actions and similar runners); otherwise the bundled demo repository. The demo
 * repository stays allowed while demo mode is on so `/events/demo` keeps working.
 */
export function configuredAllowedRepositories(environment = process.env): string[] {
  const explicit = (environment.EVENTFORGE_ALLOWED_REPOS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const invalid = explicit.filter((item) => !REPOSITORY_PATTERN.test(item));
  if (invalid.length)
    throw new Error("EVENTFORGE_ALLOWED_REPOS must list OWNER/REPOSITORY entries.");
  const configured = [environment.EVENTFORGE_GITHUB_REPOSITORY, environment.GITHUB_REPOSITORY]
    .map((item) => item?.trim())
    .find((item) => item && REPOSITORY_PATTERN.test(item));
  const base = explicit.length
    ? explicit
    : configured && REPOSITORY_PATTERN.test(configured)
      ? [configured]
      : [DEMO_REPOSITORY];
  const demo = environment.EVENTFORGE_DEMO_MODE === "true" || environment.NODE_ENV === "test";
  return [...new Set(demo ? [...base, DEMO_REPOSITORY] : base)];
}

/** Optional workflow-name filter for GitHub Actions `workflow_run` failures. */
export function configuredCiWorkflowNames(environment = process.env): string[] {
  return (environment.EVENTFORGE_CI_WORKFLOWS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function bearerMatches(header: unknown, token: string): boolean {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function eventLink(event: EventEnvelope): string | null {
  const payload = event.payload;
  for (const key of ["workflow_run", "check_run", "pull_request", "issue"]) {
    const value = payload[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const url = (value as Record<string, unknown>).html_url;
      if (typeof url === "string" && url.startsWith("https://")) return url;
    }
  }
  return null;
}

type IntegrationBinding = {
  provider: Exclude<Provider, "custom">;
  installationKey: string;
  repository?: string;
  workspaceId: string;
  projectId: string;
};
export type AppOptions = {
  store?: EventForgeStore;
  runner?: AgentRunner;
  persistAudit?: boolean;
  authenticate?: RequestAuthenticator;
  integrations?: IntegrationBinding[];
  relayController?: RelayController;
  tunnelProvisioner?: TunnelProvisioner;
  githubInstallations?: GitHubInstallationRegistry;
  /** Outbound signed run notifications. Defaults to EVENTFORGE_NOTIFY_URL/SECRET when unset. */
  notifier?: WebhookNotifier | null;
  /** Durable store status for /health (EVENTFORGE_STORE=cloudflare). */
  stateStatus?: () => StateStoreStatus;
  /** How long POST /relay/ensure waits before answering that the relay is still starting. */
  relayWaitMs?: number;
  /**
   * Writes nothing to the store until `app.startEventForge()` is called, so a process
   * whose port is taken leaves stored state alone. Call it right after listen succeeds.
   */
  deferStartup?: boolean;
};

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string | Buffer;
  }
  interface FastifyInstance {
    startEventForge(): void;
  }
}

export function configuredBrowserOrigins(
  value = process.env.EVENTFORGE_ALLOWED_ORIGINS,
  environment = process.env.NODE_ENV,
): string[] {
  const origins =
    value
      ?.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean) ?? [];
  if (origins.length > 0) return origins;
  if (environment === "production")
    throw new Error("EVENTFORGE_ALLOWED_ORIGINS must list the production console origin.");
  return [LOCAL_CONSOLE_ORIGIN];
}

export function isLoopbackRequestHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export function hasRecentMfa(auth: AuthContext, now = Date.now()): boolean {
  if (!auth.mfaVerified || !auth.mfaVerifiedAt) return false;
  const verifiedAt = Date.parse(auth.mfaVerifiedAt);
  return (
    Number.isFinite(verifiedAt) && verifiedAt <= now && now - verifiedAt <= RECENT_MFA_WINDOW_MS
  );
}

function isPublicRelayPath(url: string): boolean {
  const pathname = new URL(url, "http://localhost").pathname;
  return pathname === "/health" || /^\/webhooks\/(github|linear|sentry)$/.test(pathname);
}

export function createDefaultWorkflow(
  allowedRepositories: string[] = configuredAllowedRepositories(),
): WorkflowDefinition {
  return {
    id: randomUUID(),
    workspaceId: DEFAULT_WORKSPACE,
    projectId: DEFAULT_PROJECT,
    name: "Investigate GitHub CI failures",
    enabled: true,
    trigger: { provider: "github", topic: "check_run" },
    filters: { "check_run.conclusion": "failure" },
    agentProfile: "ci-investigator",
    memoryScope: "project",
    policy: {
      version: 1,
      approvalMode: "approval_required",
      allowedCapabilities: ["read", "write_files", "git_commit", "provider_write"],
      allowedRepositories,
      allowedPaths: ["src/**", "test/**"],
      allowedDomains: ["api.github.com"],
      allowedProviders: ["github"],
    },
  };
}

export function createWorkflowRunFailureWorkflow(
  allowedRepositories: string[] = configuredAllowedRepositories(),
  workflowNames: string[] = configuredCiWorkflowNames(),
): WorkflowDefinition {
  const base = createDefaultWorkflow(allowedRepositories);
  return {
    ...base,
    id: randomUUID(),
    name: "Investigate GitHub Actions workflow failures",
    trigger: { provider: "github", topic: "workflow_run" },
    filters: {
      action: "completed",
      "workflow_run.conclusion": "failure",
      ...(workflowNames.length ? { "workflow_run.name": workflowNames } : {}),
    },
  };
}

function createIssueReviewWorkflow(
  topic: "issues" | "issue_comment",
  allowedRepositories: string[],
): WorkflowDefinition {
  return {
    id: randomUUID(),
    workspaceId: DEFAULT_WORKSPACE,
    projectId: DEFAULT_PROJECT,
    name: topic === "issues" ? "Review GitHub issues" : "Review GitHub issue comments",
    enabled: true,
    trigger: { provider: "github", topic },
    filters: {},
    agentProfile: "issue-triager",
    memoryScope: "project",
    policy: {
      version: 1,
      approvalMode: "approval_required",
      allowedCapabilities: ["read"],
      allowedRepositories,
      allowedPaths: ["**"],
      allowedDomains: [],
      allowedProviders: ["github"],
    },
  };
}

function createPullRequestReviewWorkflow(allowedRepositories: string[]): WorkflowDefinition {
  return {
    id: randomUUID(),
    workspaceId: DEFAULT_WORKSPACE,
    projectId: DEFAULT_PROJECT,
    name: "Review GitHub pull request updates",
    enabled: true,
    trigger: { provider: "github", topic: "pull_request" },
    filters: { action: ["opened", "reopened", "synchronize"] },
    agentProfile: "pull-request-reviewer",
    memoryScope: "project",
    policy: {
      version: 1,
      approvalMode: "approval_required",
      allowedCapabilities: ["read"],
      allowedRepositories,
      allowedPaths: ["**"],
      allowedDomains: [],
      allowedProviders: ["github"],
    },
  };
}

/** Read-only investigation of new Sentry or Linear issues; off until an owner enables it. */
function createIssueInvestigationWorkflow(provider: "sentry" | "linear"): WorkflowDefinition {
  const sentry = provider === "sentry";
  return {
    id: randomUUID(),
    workspaceId: DEFAULT_WORKSPACE,
    projectId: DEFAULT_PROJECT,
    name: sentry ? "Investigate Sentry issues" : "Investigate Linear issues",
    enabled: false,
    // Topics as the provider adapters report them: Sentry's resource, Linear's action.
    trigger: { provider, topic: sentry ? "issue" : "create" },
    filters: sentry ? { action: "created" } : { type: "Issue" },
    agentProfile: sentry ? "alert-responder" : "issue-triager",
    memoryScope: "project",
    policy: {
      version: 1,
      approvalMode: "approval_required",
      allowedCapabilities: ["read"],
      allowedRepositories: [],
      allowedPaths: [],
      allowedDomains: [],
      allowedProviders: [provider],
    },
  };
}

function secretFor(provider: Provider): string | undefined {
  if (provider === "github") return process.env.GITHUB_WEBHOOK_SECRET;
  if (provider === "linear") return process.env.LINEAR_WEBHOOK_SECRET;
  if (provider === "sentry") return process.env.SENTRY_WEBHOOK_SECRET;
  return undefined;
}

/** A policy change states every field: an omitted one would be filled with a default. */
const POLICY_FIELDS = [
  "approvalMode",
  "allowedCapabilities",
  "allowedRepositories",
  "allowedPaths",
  "allowedDomains",
  "allowedProviders",
] as const;

function parsePolicyChange(
  body: unknown,
): { policy: WorkflowDefinition["policy"] } | { error: unknown; missing?: string[] } {
  const given = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const missing = POLICY_FIELDS.filter((field) => given[field] === undefined);
  if (missing.length)
    return { error: `Missing policy fields: ${missing.join(", ")}.`, missing: [...missing] };
  const parsed = ExecutionPolicySchema.safeParse(body);
  return parsed.success ? { policy: parsed.data } : { error: parsed.error.flatten() };
}

const SUPPORTED_HOSTED_GITHUB_EVENTS = new Set(["check_run", "issues", "pull_request"]);

function headSha(event: EventEnvelope): string | undefined {
  const source = event.payload.check_run ?? event.payload.workflow_run;
  const sha = (source as Record<string, unknown> | undefined)?.head_sha;
  return typeof sha === "string" && /^[a-f\d]{40,64}$/i.test(sha) ? sha.toLowerCase() : undefined;
}

function githubRepositoryName(payload: Record<string, unknown>): string | undefined {
  const repository = payload.repository;
  if (!repository || typeof repository !== "object" || Array.isArray(repository)) return undefined;
  const fullName = (repository as Record<string, unknown>).full_name;
  if (
    typeof fullName !== "string" ||
    fullName.length > 201 ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)
  )
    return undefined;
  return fullName;
}

/** A Forge job as the API returns it. The digest is computed per response and never stored. */
function forgeView(job: ForgeJob): ForgeJob & { filesDigest?: string } {
  const filesDigest = forgeFilesDigest(job.generatedFiles);
  return filesDigest ? { ...job, filesDigest } : job;
}

export async function createApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const runtime = resolveRuntimeConfig(process.env, Boolean(options.authenticate));
  if (runtime.githubAppEnabled && !options.githubInstallations)
    throw new Error("Hosted GitHub App ingress requires a server-side installation registry.");
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    bodyLimit: runtime.bodyLimit,
    requestIdHeader: "x-request-id",
  });
  const store = options.store ?? new EventForgeStore();
  const runner = options.runner ?? createRunner();
  const auditSink =
    options.persistAudit !== false && process.env.DATABASE_URL
      ? new PostgresAuditSink(process.env.DATABASE_URL)
      : undefined;
  const requestLimiter = new RateLimiterMemory({
    points: runtime.rateLimitPerMinute,
    duration: 60,
  });
  const agentLimiter = new FixedWindowLimiter(runtime.agentRunsPerHour, 60 * 60_000);
  const webhookLimiter = new FixedWindowLimiter(runtime.webhookRunsPerHour, 60 * 60_000);
  const runQueue = new RunQueue({
    concurrency: runtime.agentConcurrency,
    // A hosted workspace never holds every slot while others wait.
    perWorkspace:
      runtime.mode === "remote"
        ? Math.max(1, runtime.agentConcurrency - 1)
        : runtime.agentConcurrency,
    queueLimit: runtime.agentQueueLimit,
    onError: (error) => app.log.error({ err: error }, "queued agent run failed"),
  });
  const authContexts = new WeakMap<object, AuthContext>();
  // A key replays only the decision it was first used for.
  const idempotentDecisions = new Map<string, { approved: boolean; action: ActionProposal }>();
  const idempotentForgeDecisions = new Map<string, { approved: boolean; job: ForgeJob }>();
  const REUSED_KEY = "Idempotency-Key was already used for the opposite decision.";
  const allowedOrigins = configuredBrowserOrigins();
  const allowedRepositories = configuredAllowedRepositories();
  const apiToken = runtime.mode === "remote" ? undefined : process.env.EVENTFORGE_API_TOKEN;
  const notifier =
    options.notifier === undefined ? createNotifierFromEnv(process.env, app.log) : options.notifier;
  // Built-ins have stable ids; stored policy edits and enabled flags survive restarts.
  const builtin = (key: string, workflow: WorkflowDefinition) => ({
    ...workflow,
    id: builtinWorkflowId(workflow.workspaceId, key),
  });
  const builtins = [
    builtin("ci-check-run", createDefaultWorkflow(allowedRepositories)),
    builtin("ci-workflow-run", createWorkflowRunFailureWorkflow(allowedRepositories)),
    builtin("issues", createIssueReviewWorkflow("issues", allowedRepositories)),
    builtin("issue-comments", createIssueReviewWorkflow("issue_comment", allowedRepositories)),
    builtin("pull-requests", createPullRequestReviewWorkflow(allowedRepositories)),
    builtin("sentry-issues", createIssueInvestigationWorkflow("sentry")),
    builtin("linear-issues", createIssueInvestigationWorkflow("linear")),
  ];
  // These never propose a write, whatever their stored policy says.
  const readOnlyWorkflowIds = new Set(
    ["sentry-issues", "linear-issues"].map((key) => builtinWorkflowId(DEFAULT_WORKSPACE, key)),
  );
  const restrictedRepositories = process.env.EVENTFORGE_ALLOWED_REPOS?.trim()
    ? allowedRepositories
    : undefined;
  /**
   * A restart removes repositories outside an explicit EVENTFORGE_ALLOWED_REPOS from the
   * built-in workflows, so a change that adds one is refused when it is made.
   */
  function repositoryRefusal(workflowId: string, policy: WorkflowDefinition["policy"]) {
    if (!restrictedRepositories || !builtins.some((item) => item.id === workflowId))
      return undefined;
    const outside = policy.allowedRepositories.filter(
      (repository) => !restrictedRepositories.includes(repository),
    );
    if (!outside.length) return undefined;
    return {
      error: `Repositories outside EVENTFORGE_ALLOWED_REPOS: ${outside.join(", ")}.`,
      repositories: outside,
    };
  }
  let started = false;
  // Until start() has run, nothing is served: a change made then could be lost.
  app.addHook("onRequest", async (_request, reply) => {
    if (!started)
      return reply.header("retry-after", 1).status(503).send({ error: "EventForge is starting." });
  });

  await app.register(cors, {
    origin: (origin, callback) =>
      callback(null, origin === undefined || allowedOrigins.includes(origin)),
    credentials: true,
    methods: ["GET", "POST", "PATCH", "OPTIONS"],
    allowedHeaders: ["content-type", "authorization", "idempotency-key", "x-csrf-token"],
    exposedHeaders: ["x-next-cursor"],
    maxAge: 86_400,
  });
  await app.register(rawBody, { global: false, encoding: false, runFirst: true });
  const unsubscribeAudit = auditSink
    ? store.subscribeAudit((entry) =>
        auditSink
          .append(entry)
          .catch((error: unknown) =>
            app.log.error({ err: error, auditId: entry.id }, "audit persistence failed"),
          ),
      )
    : undefined;
  app.addHook("onRequest", async (request, reply) => {
    if (
      runtime.mode !== "remote" &&
      !isLoopbackRequestHost(request.hostname) &&
      !isPublicRelayPath(request.url)
    ) {
      return reply.status(404).send({ error: "Not found." });
    }
    try {
      await requestLimiter.consume(request.ip);
    } catch (rate) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((rate as RateLimiterRes).msBeforeNext ?? 1_000) / 1_000),
      );
      return reply
        .header("retry-after", retryAfterSeconds)
        .status(429)
        .send({ error: "Request rate limit exceeded." });
    }
  });
  app.addHook("onRequest", async (request, reply) => {
    // Optional local bearer token: protects the plane from other local users and processes.
    // Provider webhooks authenticate with their own HMAC signatures instead.
    if (!apiToken || isPublicRelayPath(request.url) || request.method === "OPTIONS") return;
    if (!bearerMatches(request.headers.authorization, apiToken))
      return reply.status(401).send({ error: "EventForge API token required." });
  });
  app.addHook("onRequest", async (request, reply) => {
    if (
      runtime.mode !== "remote" ||
      request.url === "/health" ||
      request.url.startsWith("/webhooks/")
    )
      return;
    const auth = await options.authenticate?.(request);
    if (!auth || !hasRecentMfa(auth))
      return reply.status(401).send({ error: "Authenticated MFA session required." });
    authContexts.set(request, auth);
    if (request.method === "GET" && !auth.scopes.includes("eventforge:read")) {
      return reply.status(403).send({ error: "eventforge:read scope required." });
    }
  });
  let expiryTimer: NodeJS.Timeout | undefined;
  // Before any onClose hook: those stop the relay and drain the state, and a slot freed
  // meanwhile must not start a waiting run. It stays "queued" for the next start.
  app.addHook("preClose", async () => {
    clearInterval(expiryTimer);
    runQueue.close();
  });
  app.addHook("onClose", async () => {
    unsubscribeAudit?.();
    await auditSink?.close();
  });

  function authFor(request: object, workspaceId = DEFAULT_WORKSPACE): AuthContext {
    return (
      authContexts.get(request) ?? {
        actorId: "local-owner",
        workspaceId,
        role: "owner",
        mfaVerified: runtime.mode !== "remote",
        mfaVerifiedAt: runtime.mode !== "remote" ? new Date().toISOString() : undefined,
        scopes: [
          "eventforge:read",
          "eventforge:operate",
          "eventforge:approve",
          "eventforge:forge",
          "eventforge:install",
        ],
      }
    );
  }

  function scopedWorkspace(request: object, requested?: string): string | undefined {
    return runtime.mode === "remote" ? authFor(request).workspaceId : requested;
  }

  function ownsWorkspace(request: object, workspaceId: string): boolean {
    return runtime.mode !== "remote" || authFor(request).workspaceId === workspaceId;
  }

  function notifyRun(runId: string, status: NotificationStatus): void {
    if (!notifier) return;
    try {
      const run = store.runs().find((candidate) => candidate.id === runId);
      if (!run) return;
      const event = store.eventById(run.eventId);
      if (!event) return;
      const proposal = run.actionProposalId ? store.actionById(run.actionProposalId) : undefined;
      notifier.notify({
        event: {
          id: event.id,
          provider: event.provider,
          topic: event.topic,
          deliveryId: event.providerDeliveryId,
          signatureStatus: event.signatureStatus,
        },
        run: {
          id: run.id,
          workflowId: run.workflowId,
          status: run.status,
          summary: run.summary,
        },
        proposal: proposal
          ? { id: proposal.id, title: proposal.title, status: proposal.status, type: proposal.type }
          : null,
        repo: event.repository ?? null,
        status,
        link: eventLink(event),
      });
    } catch (error) {
      app.log.warn({ err: error, runId }, "run notification could not be queued");
    }
  }

  /**
   * Announces once that a proposal is about to expire or has expired. Carries ids and fixed
   * fields only: no summary, proposal body or provider link.
   */
  function notifyExpiry(actionId: string, status: "expiring" | "expired"): void {
    if (!notifier) return;
    const marker = status === "expiring" ? "expiryWarnedAt" : "expiredNotifiedAt";
    try {
      const action = store.actionById(actionId);
      if (!action || action[marker]) return;
      const event = store.eventById(action.eventId);
      const run = store.runs().find((candidate) => candidate.actionProposalId === actionId);
      if (!event || !run) return;
      store.markExpiryNotice(actionId, marker);
      // The delivery id is an unsigned provider header, so it is left out.
      notifier.notify({
        event: {
          id: event.id,
          provider: event.provider,
          topic: event.topic,
          signatureStatus: event.signatureStatus,
        },
        run: { id: run.id, workflowId: run.workflowId, status: run.status },
        proposal: {
          id: action.id,
          title: action.title,
          status: action.status,
          type: action.type,
          expiresAt: action.expiresAt,
        },
        repo: event.repository ?? null,
        status,
        link: null,
      });
    } catch (error) {
      app.log.warn({ err: error, actionId }, "expiry notification could not be queued");
    }
  }

  /** Closes the run that was waiting on a proposal nobody decided in time. */
  function settleExpired(actionId: string): void {
    notifyExpiry(actionId, "expired");
    const run = store
      .runs()
      .find((item) => item.actionProposalId === actionId && item.status === "waiting_for_approval");
    if (!run) return;
    const analysis = (run.summary ?? "Agent analysis completed.")
      .replace(PROPOSAL_PENDING_NOTE, "")
      .trim();
    store.updateRun(run.id, {
      status: "completed",
      summary: `${analysis} Proposal expired; no write was performed.`,
      finishedAt: new Date().toISOString(),
    });
  }

  function expireProposals(): void {
    for (const action of store.expireActions()) settleExpired(action.id);
    if (!runtime.expiryWarningMinutes) return;
    const soon = Date.now() + runtime.expiryWarningMinutes * 60_000;
    for (const action of store.actions())
      if (action.status === "pending" && action.expiresAt && Date.parse(action.expiresAt) <= soon)
        notifyExpiry(action.id, "expiring");
  }

  function createRun(workflow: WorkflowDefinition, event: EventEnvelope): AgentRun {
    store.audit(
      event.workspaceId,
      "workflow_matched",
      workflow.id,
      `${workflow.name} matched ${event.provider}:${event.topic} event ${event.id}.`,
    );
    return store.addRun({
      id: randomUUID(),
      workflowId: workflow.id,
      eventId: event.id,
      status: "queued",
      memoryIds: [],
      startedAt: new Date().toISOString(),
    });
  }

  /** Records why a run will not start. No notification: a flood of events must not send one each. */
  function refuseRun(run: AgentRun, event: EventEnvelope, reason: string): void {
    store.updateRun(run.id, {
      status: "failed",
      summary: reason,
      finishedAt: new Date().toISOString(),
    });
    store.audit(event.workspaceId, "agent_run", run.id, reason);
  }

  /** Webhooks and operator requests are counted apart, so neither can use up the other. */
  function consumeAgentQuota(workspaceId: string, source: RunSource = "manual") {
    return (source === "webhook" ? webhookLimiter : agentLimiter).consume(
      `${workspaceId}:agent-runs`,
    );
  }

  /** Stops the investigation of a running run, by run id. */
  const cancellations = new Map<string, (reason: Error) => void>();

  /** Releases the queue slot of a runner that never settles or whose run is cancelled. */
  async function investigate(
    runId: string,
    input: Omit<Parameters<AgentRunner["investigate"]>[0], "signal">,
  ): Promise<AgentResult> {
    const controller = new AbortController();
    const seconds = runtime.agentRunTimeoutSeconds;
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      // setTimeout cannot wait longer than a signed 32-bit number of milliseconds.
      timer = setTimeout(
        () => {
          const error = new Error(`Agent run timed out after ${seconds} second(s).`);
          controller.abort(error);
          reject(error);
        },
        Math.min(seconds * 1000, 2_147_483_647),
      );
      timer.unref();
      cancellations.set(runId, (reason) => {
        controller.abort(reason);
        reject(reason);
      });
    });
    try {
      return await Promise.race([
        runner.investigate({ ...input, signal: controller.signal }),
        expired,
      ]);
    } finally {
      clearTimeout(timer);
      cancellations.delete(runId);
    }
  }

  /** Starts the run or leaves it queued; returns its promise only when it started at once. */
  function scheduleRun(
    run: AgentRun,
    workflow: WorkflowDefinition,
    event: EventEnvelope,
  ): Promise<void> | undefined {
    const enabled = workflow.enabled;
    let waited = false;
    const done = runQueue.submit(
      event.workspaceId,
      async () => {
        if (run.cancelledAt) return;
        // The workflow may have changed while the run was waiting.
        const current = store.workflowById(workflow.id) ?? workflow;
        if (waited && enabled && !current.enabled) {
          refuseRun(run, event, `${NOT_STARTED} the workflow was disabled while the run waited.`);
          return;
        }
        await executeRun(run, current, event);
      },
      run.id,
    );
    waited = !done;
    if (!done) {
      store.updateRun(run.id, { summary: "Waiting for a free agent slot." });
      store.audit(
        event.workspaceId,
        "agent_run",
        run.id,
        "Agent run queued; waiting for a free slot.",
      );
    }
    return done;
  }

  /**
   * Automatically started runs pass the queue bound and, when they call a model, the hourly
   * quota. Issue events are assessed deterministically, so they do not use it up.
   */
  function startAutomatically(
    workflow: WorkflowDefinition,
    event: EventEnvelope,
    source: RunSource,
  ): Promise<void> | undefined {
    const run = createRun(workflow, event);
    if (!runQueue.canAccept(event.workspaceId)) {
      refuseRun(run, event, `${NOT_STARTED} the agent-run queue is full.`);
      return undefined;
    }
    const quota = isGitHubIssueEvent(event)
      ? undefined
      : consumeAgentQuota(event.workspaceId, source);
    if (quota && !quota.allowed) {
      refuseRun(
        run,
        event,
        `${NOT_STARTED} the hourly agent-run quota is used up. Retry with POST /agent-runs in ${Math.ceil(quota.retryAfterSeconds / 60)} minute(s).`,
      );
      return undefined;
    }
    return scheduleRun(run, workflow, event);
  }

  /**
   * One CI failure arrives as several deliveries (each check run, then the workflow run).
   * Events of another signature status never stand in for this one.
   */
  function pendingProposalForCommit(
    event: EventEnvelope,
    policyDigest: string,
  ): ActionProposal | undefined {
    const sha = isGitHubCiFailure(event) ? headSha(event) : undefined;
    if (!sha || !event.repository) return undefined;
    return store.actions(event.workspaceId).find((action) => {
      if (
        action.status !== "pending" ||
        action.policySnapshotHash !== policyDigest ||
        (action.expiresAt && Date.parse(action.expiresAt) <= Date.now())
      )
        return false;
      const prior = store.eventById(action.eventId);
      return (
        prior !== undefined &&
        prior.repository === event.repository &&
        prior.signatureStatus === event.signatureStatus &&
        isGitHubCiFailure(prior) &&
        headSha(prior) === sha
      );
    });
  }

  /** What a run asks the policy for before it may create a proposal. */
  function proposalRequest(event: EventEnvelope) {
    return {
      actor: createAutomationAuthContext(event.workspaceId),
      provider: event.provider,
      repository: event.repository,
      paths: [] as string[],
      domains: event.provider === "github" ? ["api.github.com"] : [],
      capabilities: ["write_files", "git_commit", "provider_write"],
    };
  }

  async function executeRun(
    run: AgentRun,
    workflow: WorkflowDefinition,
    event: EventEnvelope,
  ): Promise<void> {
    store.updateRun(run.id, {
      status: "running",
      summary: undefined,
      startedAt: new Date().toISOString(),
    });
    store.audit(event.workspaceId, "agent_run", run.id, "Agent investigation started.");
    try {
      // Issue content is never an authorization signal. Keep its deterministic assessment
      // ahead of memory retrieval, model execution, policy evaluation, and provider actions.
      if (isGitHubIssueEvent(event)) {
        const assessment = assessGitHubIssueEvent(event);
        store.updateRun(run.id, {
          summary: assessment.requestSummary,
          status: assessment.status === "assessed" ? "completed" : "failed",
          finishedAt: new Date().toISOString(),
        });
        store.audit(
          event.workspaceId,
          "issue_review",
          assessment.auditEventIdHash,
          `GitHub issue review ${assessment.status}; mode=review_only; reason=${assessment.reason ?? "assessed"}.`,
        );
        return;
      }
      // A verified run never reads memory that an unverified event could have written.
      const origin = event.signatureStatus === "verified" ? "verified" : "unverified";
      const memories = store.memory
        .query(event.workspaceId, event.projectId, JSON.stringify(event.payload), {
          verifiedOnly: origin === "verified",
        })
        .map((memory) => memory.text);
      const pullRequestNumber = githubPullRequestNumber(event);
      const previousThreadId = store.runs().find((candidate) => {
        if (
          candidate.workflowId !== workflow.id ||
          candidate.id === run.id ||
          // A run that never started says nothing about the thread.
          candidate.status === "queued" ||
          (candidate.cancelledAt !== undefined && !candidate.threadId) ||
          candidate.summary?.startsWith(NOT_STARTED)
        )
          return false;
        if (candidate.eventId === event.id) return true;
        if (pullRequestNumber === undefined) return false;
        const priorEvent = store.eventById(candidate.eventId);
        return (
          priorEvent !== undefined &&
          priorEvent?.repository === event.repository &&
          githubPullRequestNumber(priorEvent) === pullRequestNumber
        );
      })?.threadId;
      const result = await investigate(run.id, {
        event,
        workflow,
        memories,
        threadId: previousThreadId,
      });
      // A cancelled run leaves no memory and no proposal behind.
      if (run.cancelledAt) return;
      store.memory.remember({
        workspaceId: event.workspaceId,
        projectId: event.projectId,
        text: result.summary,
        tags: [event.provider, event.topic, "agent-summary"],
        origin,
      });
      const review = isGitHubPullRequestReviewEvent(event);
      if (review || readOnlyWorkflowIds.has(workflow.id)) {
        store.updateRun(run.id, {
          threadId: result.threadId,
          summary: result.summary,
          structuredResult: result.structured,
          status: "completed",
          finishedAt: new Date().toISOString(),
        });
        store.audit(
          event.workspaceId,
          "agent_run",
          run.id,
          review
            ? "Read-only Codex GitHub review completed; no provider action was proposed."
            : "Read-only investigation completed; no provider action was proposed.",
        );
        return;
      }
      // A hosted GitHub App is investigation-only. Untrusted GitHub evidence must
      // never reach the generic write-proposal path, even after downstream changes.
      if (runtime.mode === "remote" && event.provider === "github") {
        store.updateRun(run.id, {
          threadId: result.threadId,
          summary: result.summary,
          structuredResult: result.structured,
          status: "completed",
          finishedAt: new Date().toISOString(),
        });
        store.audit(
          event.workspaceId,
          "agent_run",
          run.id,
          "Hosted GitHub investigation completed read-only.",
        );
        return;
      }
      const request = proposalRequest(event);
      const { capabilities, repository } = request;
      const decision = evaluatePolicy(workflow.policy, request);
      if (!decision.allowed) {
        store.updateRun(run.id, {
          threadId: result.threadId,
          summary: `${result.summary} Policy denied the proposal: ${decision.reasons.join(" ")}`,
          structuredResult: result.structured,
          status: "completed",
          finishedAt: new Date().toISOString(),
        });
        store.audit(
          event.workspaceId,
          "agent_run",
          run.id,
          "Agent analysis completed; policy denied creation of a write proposal.",
        );
        return;
      }
      const policySnapshotHash = decision.policyDigest;
      const existing = pendingProposalForCommit(event, policySnapshotHash);
      if (existing) {
        store.updateRun(run.id, {
          threadId: result.threadId,
          summary: `${result.summary} A proposal for this commit is already pending (${existing.id}).`,
          structuredResult: result.structured,
          status: "completed",
          finishedAt: new Date().toISOString(),
        });
        store.audit(
          event.workspaceId,
          "agent_run",
          run.id,
          `Agent analysis completed; pending proposal ${existing.id} already covers this commit.`,
        );
        return;
      }
      const proposal: ActionProposal = {
        id: randomUUID(),
        workflowId: workflow.id,
        eventId: event.id,
        title: isGitHubCiFailure(event)
          ? "Create a remediation branch and PR proposal"
          : "Create a reviewed remediation proposal",
        type: isGitHubCiFailure(event) ? "open_pull_request" : "custom",
        ...proposalContent(result.structured),
        requiredCapabilities: capabilities,
        resources: {
          provider: event.provider,
          repository,
          paths: [],
          domains: decision.resources.domains,
        },
        policyVersion: decision.policyVersion,
        policySnapshotHash,
        version: 1,
        status: "pending",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        auditEventIds: [],
      };
      store.addAction(proposal);
      store.updateRun(run.id, {
        threadId: result.threadId,
        summary: `${result.summary} ${PROPOSAL_PENDING_NOTE}`,
        structuredResult: result.structured,
        actionProposalId: proposal.id,
        status: "waiting_for_approval",
        finishedAt: new Date().toISOString(),
      });
      store.audit(
        event.workspaceId,
        "agent_run",
        run.id,
        "Agent analysis completed; write proposal is waiting for approval.",
      );
    } catch (error) {
      // The cancel route already recorded the outcome.
      if (run.cancelledAt) return;
      store.updateRun(run.id, {
        status: "failed",
        summary: error instanceof Error ? error.message : "Unknown runner failure",
        finishedAt: new Date().toISOString(),
      });
      store.audit(event.workspaceId, "agent_run", run.id, "Agent investigation failed.");
    } finally {
      const finalStatus = store.runs().find((candidate) => candidate.id === run.id)?.status;
      if (
        !run.cancelledAt &&
        (finalStatus === "completed" ||
          finalStatus === "waiting_for_approval" ||
          finalStatus === "failed")
      )
        notifyRun(run.id, finalStatus);
    }
  }

  async function ingest(
    provider: Provider,
    payload: Record<string, unknown>,
    input: {
      signatureStatus: EventEnvelope["signatureStatus"];
      deliveryId?: string;
      topicHint?: string;
      workspaceId?: string;
      projectId?: string;
      repository?: string;
      awaitWorkflows?: boolean;
      source?: RunSource;
    },
  ) {
    const event = normalizeEvent({
      provider,
      payload,
      signatureStatus: input.signatureStatus,
      deliveryId: input.deliveryId,
      topicHint: input.topicHint,
      workspaceId: input.workspaceId ?? DEFAULT_WORKSPACE,
      projectId: input.projectId ?? DEFAULT_PROJECT,
      repository: input.repository,
    });
    const appended = store.appendEvent(event);
    if (!appended.created) return { duplicate: true, event: appended.event, runs: [] };
    const workflows = store
      .workflows(event.workspaceId)
      .filter((workflow) => matchesWorkflow(workflow, event));
    // Queued runs are not awaited, so the response never waits for the queue.
    const source = input.source ?? "manual";
    const execution = Promise.all(
      workflows.map((workflow) => startAutomatically(workflow, event, source)),
    );
    if (input.awaitWorkflows !== false) {
      await execution;
    } else {
      void execution.catch((error: unknown) =>
        app.log.error({ err: error, eventId: event.id }, "background workflow execution failed"),
      );
    }
    return {
      duplicate: false,
      event,
      runs: store.runs().filter((run) => run.eventId === event.id),
    };
  }

  /**
   * Store host, errors and counts are for a caller on this machine that did not come through
   * the relay, or for an authenticated one. Tunnel traffic also arrives over loopback, so
   * the Host header and the absence of forwarding headers decide.
   */
  async function maySeeHealthDetail(request: FastifyRequest): Promise<boolean> {
    if (apiToken && bearerMatches(request.headers.authorization, apiToken)) return true;
    if (runtime.mode === "remote") {
      const auth = await options.authenticate?.(request);
      return Boolean(auth && hasRecentMfa(auth) && auth.scopes.includes("eventforge:read"));
    }
    const forwarded = ["cf-connecting-ip", "cf-ray", "x-forwarded-for", "forwarded"].some(
      (header) => request.headers[header] !== undefined,
    );
    return (
      !forwarded &&
      isLoopbackRequestHost(request.hostname) &&
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip)
    );
  }

  app.get("/health", async (request) => {
    const store = options.stateStatus?.() ?? { mode: "memory" as const };
    return {
      ok: true,
      service: "eventforge-control-plane",
      runtime: runtime.mode,
      runner: process.env.EVENTFORGE_RUNNER ?? "demo",
      store: (await maySeeHealthDetail(request)) ? store : { mode: store.mode },
    };
  });
  /** Lists answer with a plain array; a further page is named in the x-next-cursor header. */
  function sendPage<T extends { id: string }>(
    request: FastifyRequest,
    reply: FastifyReply,
    items: (workspaceId: string | undefined) => T[],
  ) {
    const query = request.query as PageQuery & { workspaceId?: string };
    const page = paginate(items(scopedWorkspace(request, query.workspaceId)), query);
    if ("error" in page) return reply.status(400).send({ error: page.error });
    if (page.next) reply.header("x-next-cursor", page.next);
    return page.items;
  }

  app.get("/events", async (request, reply) =>
    sendPage(request, reply, (workspaceId) => store.events(workspaceId)),
  );
  app.get("/workflows", async (request, reply) =>
    sendPage(request, reply, (workspaceId) => store.workflows(workspaceId)),
  );
  app.get("/runs", async (request, reply) => {
    expireProposals();
    return sendPage(request, reply, (workspaceId) =>
      workspaceId
        ? store
            .runs()
            .filter((run) => store.workflowById(run.workflowId)?.workspaceId === workspaceId)
        : store.runs(),
    );
  });
  app.get("/actions", async (request, reply) => {
    expireProposals();
    return sendPage(request, reply, (workspaceId) => store.actions(workspaceId));
  });
  app.get("/actions/:id", async (request, reply) => {
    expireProposals();
    const action = store.actionById((request.params as { id: string }).id);
    if (!action) return reply.status(404).send({ error: "Action not found" });
    const workspaceId =
      store.workflowById(action.workflowId)?.workspaceId ??
      store.eventById(action.eventId)?.workspaceId;
    if (!ownsWorkspace(request, workspaceId ?? ""))
      return reply.status(403).send({ error: "Cannot read another workspace action." });
    return action;
  });
  app.get("/audit", async (request, reply) =>
    sendPage(request, reply, (workspaceId) => store.auditEntries(workspaceId)),
  );
  app.post("/audit", async (request, reply) => {
    const parsed = z
      .object({
        kind: z.literal("hermes_tool"),
        subjectId: z.string().min(1).max(200),
        message: z.string().min(1).max(500),
        workspaceId: z.string().min(1).default(DEFAULT_WORKSPACE),
      })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    if (!ownsWorkspace(request, parsed.data.workspaceId))
      return reply
        .status(403)
        .send({ error: "Cannot write an audit entry into another workspace." });
    if (
      runtime.mode === "remote" &&
      !authFor(request, parsed.data.workspaceId).scopes.includes("eventforge:operate")
    ) {
      return reply.status(403).send({ error: "eventforge:operate scope required." });
    }
    const entry = store.audit(
      parsed.data.workspaceId,
      "hermes_tool",
      parsed.data.subjectId,
      parsed.data.message,
    );
    return reply.status(201).send(entry);
  });
  app.get("/memory", async (request, reply) => {
    const query = request.query as {
      workspaceId?: string;
      projectId?: string;
      q?: string;
      limit?: string;
    };
    const limit = query.limit === undefined ? undefined : pageSize(query.limit);
    if (query.limit !== undefined && !limit)
      return reply.status(400).send({ error: "limit must be a positive whole number." });
    return store.memory.query(
      scopedWorkspace(request, query.workspaceId) ?? DEFAULT_WORKSPACE,
      query.projectId ?? DEFAULT_PROJECT,
      query.q ?? "event",
      { limit },
    );
  });
  app.get("/connectors", async (request) => {
    const workspaceId = scopedWorkspace(request) ?? DEFAULT_WORKSPACE;
    const connected = (provider: IntegrationBinding["provider"]) =>
      options.integrations?.some(
        (binding) => binding.workspaceId === workspaceId && binding.provider === provider,
      );
    return [
      {
        provider: "github",
        status:
          runtime.mode === "remote"
            ? connected("github")
              ? "configured"
              : "unconfigured"
            : process.env.GITHUB_WEBHOOK_SECRET
              ? "configured"
              : "demo",
        capabilities: ["webhook", "read", "approval-gated write"],
      },
      {
        provider: "linear",
        status:
          runtime.mode === "remote"
            ? connected("linear")
              ? "configured"
              : "unconfigured"
            : process.env.LINEAR_CLIENT_ID
              ? "configured"
              : "demo",
        capabilities: ["webhook", "read"],
      },
      {
        provider: "sentry",
        status:
          runtime.mode === "remote"
            ? connected("sentry")
              ? "configured"
              : "unconfigured"
            : process.env.SENTRY_AUTH_TOKEN
              ? "configured"
              : "demo",
        capabilities: ["webhook", "read"],
      },
    ];
  });

  app.post("/workflows", async (request, reply) => {
    const actor = authFor(request);
    if (runtime.mode === "remote" && actor.role !== "owner")
      return reply.status(403).send({ error: "Owner role required." });
    const parsed = WorkflowDefinitionSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    if (!ownsWorkspace(request, parsed.data.workspaceId))
      return reply.status(403).send({ error: "Cannot create a workflow in another workspace." });
    // Replacing a workflow would change its policy without the policy route's checks and audit.
    if (store.workflowById(parsed.data.id))
      return reply.status(409).send({ error: "A workflow with this id already exists." });
    const workflow = store.addWorkflow({
      ...parsed.data,
      policy: { ...parsed.data.policy, version: 1 },
    });
    store.audit(
      workflow.workspaceId,
      "workflow",
      workflow.id,
      `${actor.actorId} created the workflow.`,
    );
    return reply.status(201).send(workflow);
  });
  app.patch("/workflows/:id/policy", async (request, reply) => {
    const workflow = store.workflowById((request.params as { id: string }).id);
    const parsed = parsePolicyChange(request.body);
    if (!workflow) return reply.status(404).send({ error: "Workflow not found" });
    if (!ownsWorkspace(request, workflow.workspaceId))
      return reply.status(403).send({ error: "Cannot change another workspace policy." });
    if (runtime.mode === "remote" && authFor(request, workflow.workspaceId).role !== "owner")
      return reply.status(403).send({ error: "Owner role required." });
    if (!("policy" in parsed)) return reply.status(400).send(parsed);
    const refusal = repositoryRefusal(workflow.id, parsed.policy);
    if (refusal) return reply.status(400).send(refusal);
    // The server numbers policy versions; the one in the request is ignored.
    const { version } = workflow.policy;
    if (isDeepStrictEqual(workflow.policy, { ...parsed.policy, version })) return workflow;
    const updated = store.updateWorkflowPolicy(workflow.id, {
      ...parsed.policy,
      version: version + 1,
    });
    store.audit(
      workflow.workspaceId,
      "workflow",
      workflow.id,
      `${authFor(request, workflow.workspaceId).actorId} changed the policy to version ${version + 1}.`,
    );
    return updated;
  });

  // Read-only: nothing is stored or audited. Hosted policy operations stay closed.
  app.post("/workflows/:id/policy/preview", async (request, reply) => {
    if (runtime.mode === "remote")
      return reply.status(409).send({ error: "Policy preview is available in local mode only." });
    const workflow = store.workflowById((request.params as { id: string }).id);
    if (!workflow) return reply.status(404).send({ error: "Workflow not found" });
    const parsed = parsePolicyChange(request.body);
    if (!("policy" in parsed)) return reply.status(400).send(parsed);
    const refusal = repositoryRefusal(workflow.id, parsed.policy);
    if (refusal) return reply.status(400).send(refusal);
    const current = workflow.policy;
    const changed = !isDeepStrictEqual(current, { ...parsed.policy, version: current.version });
    const proposed = { ...parsed.policy, version: current.version + (changed ? 1 : 0) };
    const outcome = (policy: WorkflowDefinition["policy"], event: EventEnvelope) => {
      if (
        isGitHubIssueEvent(event) ||
        isGitHubPullRequestReviewEvent(event) ||
        readOnlyWorkflowIds.has(workflow.id)
      )
        return { outcome: "read_only" as const, reasons: [] as string[] };
      const decision = evaluatePolicy(policy, proposalRequest(event));
      return {
        outcome: decision.allowed ? ("proposal" as const) : ("denied" as const),
        reasons: decision.reasons,
      };
    };
    const events = store
      .events(workflow.workspaceId)
      .filter((event) => matchesWorkflow({ ...workflow, enabled: true }, event))
      .slice(0, PREVIEW_EVENT_LIMIT)
      .map((event) => ({
        eventId: event.id,
        provider: event.provider,
        topic: event.topic,
        repository: event.repository,
        signatureStatus: event.signatureStatus,
        receivedAt: event.receivedAt,
        current: outcome(current, event),
        proposed: outcome(proposed, event),
      }));
    const pendingProposals = store
      .actions(workflow.workspaceId)
      .filter(
        (action) =>
          action.workflowId === workflow.id &&
          action.status === "pending" &&
          !(action.expiresAt && Date.parse(action.expiresAt) <= Date.now()),
      )
      .map((action) => {
        const check = (policy: WorkflowDefinition["policy"]) =>
          evaluatePolicy(policy, {
            actor: authFor(request, workflow.workspaceId),
            provider: action.resources.provider,
            repository: action.resources.repository,
            paths: action.resources.paths,
            domains: action.resources.domains,
            capabilities: action.requiredCapabilities,
          });
        const after = check(proposed);
        return {
          id: action.id,
          version: action.version,
          expiresAt: action.expiresAt,
          // Any policy change invalidates an approvable proposal: its digest covers the version.
          invalidated: changed && check(current).policyDigest === action.policySnapshotHash,
          allowedByProposedPolicy: after.allowed,
          reasons: after.reasons,
        };
      });
    return {
      workflowId: workflow.id,
      changed,
      currentVersion: current.version,
      proposedVersion: proposed.version,
      events,
      pendingProposals,
    };
  });

  app.patch("/workflows/:id/enabled", async (request, reply) => {
    const workflow = store.workflowById((request.params as { id: string }).id);
    if (!workflow) return reply.status(404).send({ error: "Workflow not found" });
    if (!ownsWorkspace(request, workflow.workspaceId))
      return reply.status(403).send({ error: "Cannot change another workspace workflow." });
    const actor = authFor(request, workflow.workspaceId);
    if (runtime.mode === "remote" && actor.role !== "owner")
      return reply.status(403).send({ error: "Owner role required." });
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const { enabled } = parsed.data;
    if (workflow.enabled === enabled) return workflow;
    const updated = store.setWorkflowEnabled(workflow.id, enabled);
    store.audit(
      workflow.workspaceId,
      "workflow",
      workflow.id,
      `${actor.actorId} ${enabled ? "enabled" : "disabled"} the workflow.`,
    );
    return updated;
  });

  app.post("/webhooks/:provider", { config: { rawBody: true } }, async (request, reply) => {
    const provider = z
      .enum(["github", "linear", "sentry"])
      .safeParse((request.params as { provider: string }).provider);
    if (!provider.success) return reply.status(404).send({ error: "Unknown provider" });
    const payload = request.body as Record<string, unknown>;
    if (!payload || typeof payload !== "object")
      return reply.status(400).send({ error: "Webhook body must be JSON." });
    if (runtime.mode === "remote" && provider.data === "github" && !runtime.githubAppEnabled)
      return reply.status(404).send({ error: "Hosted GitHub App ingress is disabled." });
    const secret = secretFor(provider.data);
    const raw = request.rawBody?.toString() ?? JSON.stringify(payload);
    const verification = providerAdapters[provider.data].verify({
      rawBody: raw,
      payload,
      headers: request.headers,
      secret,
    });
    if (!verification.verified)
      return reply
        .status(401)
        .send({ error: verification.reason ?? "Invalid or missing webhook signature." });
    if (
      runtime.mode === "remote" &&
      provider.data === "github" &&
      !SUPPORTED_HOSTED_GITHUB_EVENTS.has(verification.topic ?? "")
    )
      return reply.status(202).send({
        accepted: false,
        reason: "GitHub event is outside the hosted read-only allowlist.",
      });
    const binding =
      provider.data === "github"
        ? undefined
        : options.integrations?.find(
            (item) =>
              item.provider === provider.data &&
              item.installationKey === verification.installationKey,
          );
    const githubRepository = githubRepositoryName(payload);
    let githubInstallation: GitHubInstallation | undefined;
    let githubProjectId: string | undefined;
    if (runtime.mode === "remote" && provider.data === "github") {
      if (!verification.installationKey || !githubRepository) {
        app.log.warn(
          { reason: "malformed-installation-or-repository" },
          "GitHub delivery rejected before tenant mapping",
        );
        return reply.status(403).send({
          error: "Webhook installation is not an active attested repository mapping.",
        });
      }
      const resolution = options.githubInstallations!.resolve(
        verification.installationKey,
        githubRepository,
      );
      if (!resolution.ok) {
        app.log.warn(
          { reason: resolution.reason },
          "GitHub delivery rejected before tenant mapping",
        );
        return reply.status(403).send({
          error: "Webhook installation is not an active attested repository mapping.",
        });
      }
      githubInstallation = resolution.installation;
      githubProjectId = options.integrations?.find(
        (item) =>
          item.provider === "github" &&
          item.installationKey === verification.installationKey &&
          item.repository === githubRepository &&
          item.workspaceId === githubInstallation?.workspaceId,
      )?.projectId;
    }
    if (runtime.mode === "remote" && provider.data !== "github" && !binding)
      return reply
        .status(403)
        .send({ error: "Webhook installation is not mapped to a workspace." });
    const result = await ingest(provider.data, payload, {
      signatureStatus: "verified",
      deliveryId: verification.deliveryId,
      topicHint: verification.topic,
      workspaceId: githubInstallation?.workspaceId ?? binding?.workspaceId,
      projectId: githubProjectId ?? binding?.projectId,
      repository:
        runtime.mode === "remote"
          ? githubInstallation
            ? githubRepository
            : binding?.repository
          : provider.data === "github"
            ? // The HMAC-verified payload names the repository the event is about; the
              // workflow policy allowlist then decides whether a write may be proposed.
              githubRepository
            : undefined,
      awaitWorkflows: false,
      source: "webhook",
    });
    return reply.status(result.duplicate ? 200 : 202).send(result);
  });

  app.post("/events/demo", async (request, reply) => {
    if (runtime.mode === "remote")
      return reply
        .status(403)
        .send({ error: "Demo event injection is unavailable in remote mode." });
    if (process.env.EVENTFORGE_DEMO_MODE !== "true" && process.env.NODE_ENV !== "test")
      return reply.status(403).send({ error: "Demo mode is disabled." });
    const provider = z
      .enum(["github", "linear", "sentry"])
      .default("github")
      .parse((request.body as { provider?: string } | undefined)?.provider);
    const payload =
      provider === "github"
        ? demoEvents.githubCiFailure
        : provider === "linear"
          ? demoEvents.linearIssue
          : demoEvents.sentryIssue;
    const topicHint =
      provider === "github" ? "check_run" : provider === "linear" ? "create" : "issue";
    return reply.status(202).send(
      await ingest(provider, payload, {
        signatureStatus: "demo",
        deliveryId: `demo-${provider}-${Date.now()}`,
        topicHint,
        repository: provider === "github" ? "eventforge/demo-service" : undefined,
      }),
    );
  });
  app.post("/events", async (request, reply) => {
    if (runtime.mode === "remote" && !authFor(request).scopes.includes("eventforge:operate"))
      return reply.status(403).send({ error: "eventforge:operate scope required." });
    const parsed = z
      .object({
        provider: z.enum(["custom", "github", "linear", "sentry"]).default("custom"),
        topic: z.string().min(1),
        payload: z.record(z.unknown()),
        workspaceId: z.string().default(DEFAULT_WORKSPACE),
        projectId: z.string().default(DEFAULT_PROJECT),
      })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    if (!ownsWorkspace(request, parsed.data.workspaceId))
      return reply.status(403).send({ error: "Cannot emit an event into another workspace." });
    return reply.status(202).send(
      await ingest(parsed.data.provider, parsed.data.payload, {
        signatureStatus: "unverified",
        topicHint: parsed.data.topic,
        workspaceId: parsed.data.workspaceId,
        projectId: parsed.data.projectId,
        deliveryId: `manual-${randomUUID()}`,
      }),
    );
  });
  app.post("/agent-runs", async (request, reply) => {
    const parsed = z
      .object({ workflowId: z.string().uuid(), eventId: z.string().uuid() })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const workflow = store.workflowById(parsed.data.workflowId);
    const event = store.eventById(parsed.data.eventId);
    if (!workflow || !event)
      return reply.status(404).send({ error: "Workflow or event not found" });
    if (
      !ownsWorkspace(request, workflow.workspaceId) ||
      !ownsWorkspace(request, event.workspaceId) ||
      event.workspaceId !== workflow.workspaceId
    ) {
      return reply.status(403).send({ error: "Cannot run an agent across workspace boundaries." });
    }
    if (
      runtime.mode === "remote" &&
      !authFor(request, workflow.workspaceId).scopes.includes("eventforge:operate")
    )
      return reply.status(403).send({ error: "eventforge:operate scope required." });
    // A repeated request, such as a client retry, joins the run that is already under way.
    const inFlight = store
      .runs()
      .find(
        (candidate) =>
          candidate.workflowId === workflow.id &&
          candidate.eventId === event.id &&
          (candidate.status === "queued" || candidate.status === "running"),
      );
    if (inFlight) return reply.status(202).send(inFlight);
    if (!runQueue.canAccept(event.workspaceId))
      return reply.status(429).send({ error: "Agent-run queue is full." });
    const quota = isGitHubIssueEvent(event) ? undefined : consumeAgentQuota(event.workspaceId);
    if (quota && !quota.allowed)
      return reply
        .header("retry-after", quota.retryAfterSeconds)
        .status(429)
        .send({ error: "Agent-run quota exceeded." });
    const run = createRun(workflow, event);
    void scheduleRun(run, workflow, event)?.catch((error: unknown) =>
      app.log.error({ err: error, runId: run.id }, "manual agent run failed"),
    );
    return reply.status(202).send(store.runs().find((candidate) => candidate.id === run.id));
  });

  app.post("/agent-runs/:id/cancel", async (request, reply) => {
    const parsed = z
      .object({ reason: z.string().min(1).max(500).optional() })
      .safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const runId = (request.params as { id: string }).id;
    const run = store.runs().find((candidate) => candidate.id === runId);
    if (!run) return reply.status(404).send({ error: "Run not found." });
    const workspaceId =
      store.workflowById(run.workflowId)?.workspaceId ?? store.eventById(run.eventId)?.workspaceId;
    const actor = authFor(request, workspaceId);
    if (actor.workspaceId !== workspaceId || !["owner", "operator"].includes(actor.role))
      return reply.status(403).send({ error: "Actor cannot cancel this workspace run." });
    if (runtime.mode === "remote" && !actor.scopes.includes("eventforge:operate"))
      return reply.status(403).send({ error: "eventforge:operate scope required." });
    if (run.cancelledAt) return run;
    if (run.status !== "queued" && run.status !== "running")
      return reply.status(409).send({ error: `Run is already ${run.status}.`, run });
    const reason = parsed.data.reason ?? "no reason given.";
    const now = new Date().toISOString();
    store.updateRun(run.id, {
      status: "failed",
      summary: `Cancelled: ${reason}`,
      cancelledAt: now,
      cancelledBy: actor.actorId,
      finishedAt: now,
    });
    store.audit(
      workspaceId,
      "agent_run",
      run.id,
      `${actor.actorId} cancelled the run. Reason: ${reason}`,
    );
    runQueue.remove(workspaceId, run.id);
    cancellations.get(run.id)?.(new Error("Agent run cancelled."));
    return run;
  });

  app.post("/actions/:id/decision", async (request, reply) => {
    const parsed = z
      .object({
        approved: z.boolean(),
        version: z.number().int().positive().optional(),
        reason: z.string().min(1).max(500).optional(),
      })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const actionId = (request.params as { id: string }).id;
    const idempotencyKey = String(request.headers["idempotency-key"] ?? "");
    const idempotencyScope = idempotencyKey ? `${actionId}:${idempotencyKey}` : undefined;
    const action = store.actionById(actionId);
    if (!action) return reply.status(404).send({ error: "Action not found" });
    const workflow = store.workflowById(action.workflowId);
    if (!workflow) return reply.status(409).send({ error: "Action workflow no longer exists." });
    const actor = authFor(request, workflow.workspaceId);
    if (actor.workspaceId !== workflow.workspaceId || !["owner", "operator"].includes(actor.role)) {
      return reply.status(403).send({ error: "Actor cannot decide this workspace action." });
    }
    if (runtime.mode === "remote" && !actor.scopes.includes("eventforge:approve"))
      return reply.status(403).send({ error: "eventforge:approve scope required." });
    const previous = idempotencyScope ? idempotentDecisions.get(idempotencyScope) : undefined;
    if (previous)
      return previous.approved === parsed.data.approved
        ? previous.action
        : reply.status(409).send({ error: REUSED_KEY, action: previous.action });
    // Only approval depends on the policy: a rejection grants nothing, so a
    // stale or denying policy must never leave a proposal stuck.
    if (parsed.data.approved) {
      const policy = evaluatePolicy(workflow.policy, {
        actor,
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
        return reply.status(409).send({
          error: "Action does not match the current policy. Reject it instead.",
        });
      if (!policy.allowed)
        return reply
          .status(403)
          .send({ error: "Current policy denies this action.", reasons: policy.reasons });
    }
    const decided = store.decideAction(actionId, {
      approved: parsed.data.approved,
      reviewer: actor.actorId,
      expectedVersion: parsed.data.version,
      reason: parsed.data.reason,
    });
    if (decided.error === "not_found") return reply.status(404).send({ error: decided.message });
    if (decided.error === "expired") settleExpired(actionId);
    if (decided.error)
      return reply.status(409).send({ error: decided.message, action: decided.value });
    const linkedRun = store.runs().find((run) => run.actionProposalId === actionId);
    if (linkedRun && decided.value) {
      const approved = decided.value.status === "approved";
      const outcome = approved
        ? "Proposal approved; execution remains pending a dedicated policy-controlled worker."
        : "Proposal rejected; no write was performed.";
      const analysis = (linkedRun.summary ?? "Agent analysis completed.")
        .replace(PROPOSAL_PENDING_NOTE, "")
        .trim();
      store.updateRun(linkedRun.id, {
        status: "completed",
        summary: `${analysis} ${outcome}`,
        finishedAt: new Date().toISOString(),
      });
      notifyRun(linkedRun.id, approved ? "approved" : "rejected");
    }
    if (idempotencyScope && decided.value)
      idempotentDecisions.set(idempotencyScope, {
        approved: parsed.data.approved,
        action: decided.value,
      });
    return decided.value;
  });

  app.post("/forge", async (request, reply) => {
    if (runtime.mode === "remote" && !authFor(request).scopes.includes("eventforge:forge"))
      return reply.status(403).send({ error: "eventforge:forge scope required." });
    const parsed = z
      .object({ workspaceId: z.string().default(DEFAULT_WORKSPACE), prompt: z.string().min(8) })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    if (!ownsWorkspace(request, parsed.data.workspaceId))
      return reply.status(403).send({ error: "Cannot forge in another workspace." });
    const job = store.addForge(createForgeDraft(parsed.data.workspaceId, parsed.data.prompt));
    store.audit(job.workspaceId, "forge", job.id, `Forge draft ${job.status}.`);
    return reply.status(job.status === "validated" ? 201 : 422).send(forgeView(job));
  });
  app.get("/forge", async (request, reply) =>
    sendPage(request, reply, (workspaceId) => store.forgeJobs(workspaceId).map(forgeView)),
  );
  app.post("/forge/:id/decision", async (request, reply) => {
    const actor = authFor(request);
    if (
      runtime.mode === "remote" &&
      (actor.role !== "owner" || !actor.scopes.includes("eventforge:forge"))
    ) {
      return reply.status(403).send({ error: "Owner role and eventforge:forge scope required." });
    }
    const parsed = z
      .object({ approved: z.boolean(), filesDigest: z.string().optional() })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const forgeId = (request.params as { id: string }).id;
    const existing = store.forgeById(forgeId);
    if (existing && !ownsWorkspace(request, existing.workspaceId))
      return reply.status(403).send({ error: "Cannot decide another workspace forge job." });
    // Checked before any replay: a decision stands only for the source the reader names.
    const { filesDigest } = parsed.data;
    if (
      existing &&
      filesDigest !== undefined &&
      filesDigest !== forgeFilesDigest(existing.generatedFiles)
    )
      return reply.status(409).send({
        error: "The generated files differ from the ones named by filesDigest.",
        job: forgeView(existing),
      });
    const idempotencyKey = String(request.headers["idempotency-key"] ?? "");
    const idempotencyScope = idempotencyKey ? `${forgeId}:${idempotencyKey}` : undefined;
    const previous = idempotencyScope ? idempotentForgeDecisions.get(idempotencyScope) : undefined;
    if (previous)
      return previous.approved === parsed.data.approved
        ? forgeView(previous.job)
        : reply.status(409).send({ error: REUSED_KEY, job: forgeView(previous.job) });
    const decided = store.decideForge(forgeId, parsed.data.approved, actor.actorId);
    if (decided.error === "not_found") return reply.status(404).send({ error: decided.message });
    if (decided.error)
      return reply
        .status(409)
        .send({ error: decided.message, job: decided.value && forgeView(decided.value) });
    if (idempotencyScope && decided.value)
      idempotentForgeDecisions.set(idempotencyScope, {
        approved: parsed.data.approved,
        job: decided.value,
      });
    return decided.value && forgeView(decided.value);
  });

  app.get("/relay", async (_request, reply) => {
    if (runtime.mode === "remote")
      return reply.status(409).send({ error: "The local relay runs on the user's machine." });
    if (!options.relayController)
      return reply.status(503).send({ error: "Local relay controller is unavailable." });
    return options.relayController.status();
  });
  app.post("/relay/ensure", async (request, reply) => {
    if (runtime.mode === "remote")
      return reply.status(409).send({ error: "The local relay runs on the user's machine." });
    if (!options.relayController)
      return reply.status(503).send({ error: "Local relay controller is unavailable." });
    const parsed = z
      .object({ provider: z.enum(["github", "linear", "sentry"]) })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    try {
      // Starting a tunnel can outlast a client's timeout, so answer "starting" and carry on.
      const ensured = options.relayController.ensure(parsed.data.provider);
      let timer: NodeJS.Timeout | undefined;
      const relay = await Promise.race([
        ensured,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), options.relayWaitMs ?? RELAY_WAIT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
      if (relay) return relay;
      ensured.catch((error: unknown) =>
        app.log.error({ err: error }, "local relay startup failed"),
      );
      return reply.status(202).send(options.relayController.status());
    } catch (error) {
      request.log.error({ err: error }, "local relay startup failed");
      return reply.status(502).send({ error: "Local relay failed to start." });
    }
  });
  app.post("/tunnels/provision", async (request, reply) => {
    if (!options.tunnelProvisioner)
      return reply.status(503).send({ error: "Managed tunnel provisioning is not configured." });
    const actor = authFor(request);
    if (actor.role !== "owner" || !actor.scopes.includes("eventforge:install"))
      return reply.status(403).send({ error: "Owner role and eventforge:install scope required." });
    const parsed = z
      .object({ originUrl: z.string().url().default("http://127.0.0.1:4310") })
      .safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    try {
      const lease = await options.tunnelProvisioner.provision({
        actorId: actor.actorId,
        workspaceId: actor.workspaceId,
        originUrl: parsed.data.originUrl,
      });
      store.audit(
        actor.workspaceId,
        "connector",
        lease.tunnelId,
        `Owner provisioned managed relay ${lease.hostname}.`,
      );
      return reply.header("cache-control", "no-store").status(201).send(lease);
    } catch (error) {
      request.log.error({ err: error }, "managed tunnel provisioning failed");
      return reply.status(502).send({ error: "Managed tunnel provisioning failed." });
    }
  });

  /**
   * Runs the previous process left unfinished. Nothing is still working on a "running" one,
   * and the quota of a queued one was already counted.
   */
  function recoverRuns(): void {
    for (const run of store
      .runs()
      .filter((item) => item.status === "queued" || item.status === "running")
      .reverse()) {
      const workflow = store.workflowById(run.workflowId);
      const event = store.eventById(run.eventId);
      const workspaceId = event?.workspaceId ?? workflow?.workspaceId;
      if (run.status === "running" || !workflow || !event) {
        const reason =
          run.status === "running"
            ? "Interrupted by a control plane restart."
            : `${NOT_STARTED} its workflow or event no longer exists.`;
        store.updateRun(run.id, {
          status: "failed",
          summary: reason,
          finishedAt: new Date().toISOString(),
        });
        if (workspaceId) store.audit(workspaceId, "agent_run", run.id, reason);
        continue;
      }
      if (!workflow.enabled)
        refuseRun(run, event, `${NOT_STARTED} the workflow was disabled at the restart.`);
      else if (!runQueue.canAccept(event.workspaceId))
        refuseRun(run, event, `${NOT_STARTED} the agent-run queue is full.`);
      else
        void scheduleRun(run, workflow, event)?.catch((error: unknown) =>
          app.log.error({ err: error, runId: run.id }, "restored agent run failed"),
        );
    }
  }

  /** Everything that writes to the store on startup. */
  function start(): void {
    if (started) return;
    started = true;
    reconcileBuiltinWorkflows(store, builtins, restrictedRepositories, app.log);
    expireProposals();
    recoverRuns();
    // Reads also sweep, so this only bounds how late an untouched proposal is recorded.
    expiryTimer = setInterval(() => expireProposals(), EXPIRY_SWEEP_MS);
    expiryTimer.unref();
  }
  app.decorate("startEventForge", start);
  if (!options.deferStartup) start();

  return app;
}
