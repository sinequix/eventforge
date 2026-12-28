const configuredBaseUrl = import.meta.env.VITE_EVENTFORGE_API_URL;

declare global {
  interface Window {
    eventforgeDesktop?: {
      localDaemonUrl: string;
      controlPlaneUrl: string;
      platform: string;
      /** Absent in an older desktop app. Returns the function that removes the listener. */
      onOpenProposal?: (listener: (proposalId: string) => void) => () => void;
      request: (
        path: string,
        init: { method?: string; body?: string; headers?: Record<string, string> },
      ) => Promise<{ ok: boolean; status: number; body: string }>;
    };
  }
}

/** `message` is a sentence for the reader; `body` keeps what the server sent. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const MAX_DETAIL = 300;

function sentence(text: string): string {
  const trimmed = text.trim().slice(0, MAX_DETAIL);
  if (!trimmed) return "";
  const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?…]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

/** The control plane answers a rejected body with zod's `{ formErrors, fieldErrors }`. */
function validationProblems(error: unknown): string[] {
  const { formErrors, fieldErrors } = Object(error) as {
    formErrors?: unknown;
    fieldErrors?: unknown;
  };
  const text = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return [
    ...text(formErrors),
    ...Object.entries(Object(fieldErrors) as Record<string, unknown>).flatMap(([field, messages]) =>
      text(messages).map((message) => `${field}: ${message}`),
    ),
  ];
}

/** Words an error response, so that no screen ever shows its raw JSON. */
export function describeFailure(status: number, body: string): string {
  const fallback = `The request failed with status ${status}.`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Plain text is shown as it is; an HTML page or a cut-off JSON body is not.
    return /^\s*[<{[]/.test(body) ? fallback : body.trim().slice(0, MAX_DETAIL) || fallback;
  }
  const { error, message, detail, reasons } = Object(parsed) as Record<string, unknown>;
  const problems = validationProblems(error);
  if (problems.length > 0)
    return `The request was not accepted. ${problems.map(sentence).join(" ")}`;
  // `message` and `detail` are more specific than the `error` beside them.
  const main = [message, detail, error].find((value) => typeof value === "string");
  const extra = Array.isArray(reasons)
    ? reasons.filter((reason): reason is string => typeof reason === "string")
    : [];
  const words = [main, ...extra]
    .map((value) => sentence(String(value ?? "")))
    .filter(Boolean)
    .join(" ");
  if (status === 429) return `${words || "Too many requests."} Try again later.`;
  return words || fallback;
}

type JsonRecord = Record<string, unknown>;
type Parser<T> = (value: unknown) => T;

function record(value: unknown, context: string): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ApiError(`Invalid ${context} response.`);
  return value as JsonRecord;
}

function string(value: unknown, field: string): string {
  if (typeof value !== "string") throw new ApiError(`Invalid response field: ${field}.`);
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : string(value, field);
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || typeof value === "number") return value;
  throw new ApiError(`Invalid response field: ${field}.`);
}

/** The `code` of a hosted error body, when there is one. */
export function errorCode(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  try {
    const { code } = Object(JSON.parse(error.body ?? "")) as { code?: unknown };
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

export function isSecondFactorCode(code: string | undefined): boolean {
  return code === "MFA_REQUIRED" || code === "MFA_ENROLLMENT_REQUIRED";
}

/** What a refused decision means, and which decisions it rules out. */
export type DecisionFailure = {
  message: string;
  reasons: string[];
  blocks?: "approve" | "all";
};

export function explainDecisionError(error: unknown): DecisionFailure {
  const status = error instanceof ApiError ? error.status : undefined;
  let body: { error?: unknown; reasons?: unknown; action?: { status?: unknown } } = {};
  try {
    const raw = error instanceof ApiError ? (error.body ?? error.message) : "";
    body = Object(JSON.parse(raw));
  } catch {
    // Not a JSON body; the status alone decides the wording.
  }
  const detail = typeof body.error === "string" ? body.error : "";
  const reasons = Array.isArray(body.reasons)
    ? body.reasons.filter((reason): reason is string => typeof reason === "string")
    : [];
  const refused = (message: string, blocks?: DecisionFailure["blocks"]): DecisionFailure => ({
    message,
    reasons,
    blocks,
  });

  // A missing authenticator code is not a matter of role, so it comes first.
  if (isSecondFactorCode(errorCode(error)))
    return refused(
      status === 403
        ? "Not recorded: this still needs a recent authenticator code. Try again."
        : (error as Error).message,
    );

  if (status === 403)
    return Array.isArray(body.reasons)
      ? refused("The current policy denies this action. You can still reject it.", "approve")
      : refused(`You are not allowed to decide this action. ${detail}`.trim(), "all");
  if (status === 409) {
    if (detail.includes("current policy"))
      return refused(
        "The policy changed after this was proposed, so it can no longer be approved. You can still reject it.",
        "approve",
      );
    // A decision also moves the version on, so the returned proposal says more
    // than the message about the version does.
    const state = body.action?.status;
    const decided =
      typeof state === "string" && state !== "pending" ? state : /already (\w+)/.exec(detail)?.[1];
    if (decided) return refused(`This proposal is already ${decided}.`, "all");
    if (detail.includes("expired"))
      return refused("This proposal expired before it was decided.", "all");
    if (detail.includes("version"))
      return refused(
        "This proposal changed since you opened it. Close this dialog and open it again to review the current version.",
        "all",
      );
    if (detail.includes("workflow"))
      return refused(
        "The workflow behind this proposal no longer exists, so it cannot be decided.",
        "all",
      );
    return refused("The control plane refused this decision. Close this dialog and try again.");
  }
  return refused(detail || (error instanceof Error ? error.message : "Operation failed."));
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new ApiError(`Invalid response field: ${field}.`);
  return value;
}

function array<T>(parser: Parser<T>, context: string): Parser<T[]> {
  return (value) => {
    if (!Array.isArray(value)) throw new ApiError(`Invalid ${context} response.`);
    return value.map(parser);
  };
}

function baseUrl(): string {
  return configuredBaseUrl ?? window.eventforgeDesktop?.controlPlaneUrl ?? "http://127.0.0.1:4310";
}

const READ_TIMEOUT_MS = 10_000;
// A write can wait on an agent investigation, so it gets much longer.
const WRITE_TIMEOUT_MS = 120_000;

/**
 * Runs a request that is aborted after its time limit, or when the caller's
 * signal is. The limit also covers a bridge that cannot be aborted.
 */
export async function withDeadline<T>(
  method: string | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  caller?: AbortSignal | null,
): Promise<T> {
  const read = !method || method === "GET";
  const deadline = new AbortController();
  const cancel = () => deadline.abort();
  if (caller?.aborted) cancel();
  caller?.addEventListener("abort", cancel);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => {
        reject(
          new ApiError(
            read
              ? "The server did not respond in time."
              : "The server did not respond in time. The change may still have been applied, so check before retrying.",
          ),
        );
        cancel();
      },
      read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([run(deadline.signal), expired]);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", cancel);
  }
}

/** Carries one request to a control plane. */
export type Transport = (path: string, init: RequestInit, headers: Headers) => Promise<Response>;

/** The local control plane, or the desktop shell's bridge to it. */
const localTransport: Transport = async (path, init, headers) => {
  const desktop = window.eventforgeDesktop;
  if (desktop) {
    const result = await desktop.request(path, {
      method: init.method,
      body: typeof init.body === "string" ? init.body : undefined,
      headers: Object.fromEntries(headers.entries()),
    });
    return new Response([204, 205, 304].includes(result.status) ? null : result.body, {
      status: result.status,
    });
  }
  return fetch(new URL(path, baseUrl()), { ...init, credentials: "include", headers });
};

/**
 * `resultStatus` names an error status whose body can still be the resource, as
 * when Forge answers 422 with the job it blocked.
 */
async function send<T>(
  transport: Transport,
  path: string,
  parser: Parser<T>,
  init: RequestInit = {},
  resultStatus?: number,
): Promise<T> {
  let response: Response;
  try {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("content-type"))
      headers.set("content-type", "application/json");
    response = await transport(path, init, headers);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("Unable to reach the EventForge control plane.");
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    if (response.status === resultStatus) {
      try {
        return parser(JSON.parse(detail));
      } catch {
        // Not the resource, so report it as an error below.
      }
    }
    throw new ApiError(describeFailure(response.status, detail), response.status, detail);
  }

  const body = await response.json().catch(() => {
    throw new ApiError("The control plane returned invalid JSON.", response.status);
  });
  return parser(body);
}

const parseEvent: Parser<EventItem> = (value) => {
  const item = record(value, "event");
  return {
    id: string(item.id, "event.id"),
    provider: string(item.provider, "event.provider"),
    topic: string(item.topic, "event.topic"),
    signatureStatus: string(item.signatureStatus, "event.signatureStatus"),
    receivedAt: string(item.receivedAt, "event.receivedAt"),
    payload: record(item.payload, "event.payload"),
    repository: optionalString(item.repository, "event.repository"),
    occurredAt: optionalString(item.occurredAt, "event.occurredAt"),
    providerDeliveryId: optionalString(item.providerDeliveryId, "event.providerDeliveryId"),
    redactions:
      item.redactions === undefined ? undefined : strings(item.redactions, "event.redactions"),
  };
};
const parseAction: Parser<ActionItem> = (value) => {
  const item = record(value, "action");
  return {
    id: string(item.id, "action.id"),
    title: string(item.title, "action.title"),
    type: string(item.type, "action.type"),
    risk: string(item.risk, "action.risk"),
    status: string(item.status, "action.status"),
    diff: optionalString(item.diff, "action.diff"),
    requiredCapabilities: strings(item.requiredCapabilities, "action.requiredCapabilities"),
    version: optionalNumber(item.version, "action.version"),
    policyVersion: optionalNumber(item.policyVersion, "action.policyVersion"),
    expiresAt: optionalString(item.expiresAt, "action.expiresAt"),
    resources: item.resources === undefined ? undefined : parseResources(item.resources),
    eventId: optionalString(item.eventId, "action.eventId"),
    reviewer: optionalString(item.reviewer, "action.reviewer"),
    decisionReason: optionalString(item.decisionReason, "action.decisionReason"),
    decidedAt: optionalString(item.decidedAt, "action.decidedAt"),
  };
};
const parseResources: Parser<NonNullable<ActionItem["resources"]>> = (value) => {
  const item = record(value, "action resources");
  return {
    provider: optionalString(item.provider, "action.resources.provider"),
    repository: optionalString(item.repository, "action.resources.repository"),
  };
};
const parseRun: Parser<RunItem> = (value) => {
  const item = record(value, "run");
  return {
    id: string(item.id, "run.id"),
    status: string(item.status, "run.status"),
    summary: optionalString(item.summary, "run.summary"),
    startedAt: string(item.startedAt, "run.startedAt"),
    threadId: optionalString(item.threadId, "run.threadId"),
    eventId: optionalString(item.eventId, "run.eventId"),
    workflowId: optionalString(item.workflowId, "run.workflowId"),
    actionProposalId: optionalString(item.actionProposalId, "run.actionProposalId"),
    finishedAt: optionalString(item.finishedAt, "run.finishedAt"),
    cancelledAt: optionalString(item.cancelledAt, "run.cancelledAt"),
    cancelledBy: optionalString(item.cancelledBy, "run.cancelledBy"),
    structuredResult:
      item.structuredResult === undefined ? undefined : parseRunResult(item.structuredResult),
  };
};
const parseRunResult: Parser<NonNullable<RunItem["structuredResult"]>> = (value) => {
  const item = record(value, "run result");
  return {
    findings: strings(item.findings, "run.structuredResult.findings"),
    risk: string(item.risk, "run.structuredResult.risk"),
    requestedActions: strings(item.requestedActions, "run.structuredResult.requestedActions"),
    validation: strings(item.validation, "run.structuredResult.validation"),
  };
};
const parseHealth: Parser<HealthItem> = (value) => {
  const item = record(value, "health");
  const store = record(item.store, "health.store");
  return {
    ok: item.ok === true,
    runtime: string(item.runtime, "health.runtime"),
    runner: string(item.runner, "health.runner"),
    storeMode: string(store.mode, "health.store.mode"),
  };
};
const parseRelay: Parser<RelayItem> = (value) => {
  const item = record(value, "relay");
  return {
    state: string(item.state, "relay.state"),
    provider: optionalString(item.provider, "relay.provider"),
    endpoint: optionalString(item.endpoint, "relay.endpoint"),
    publicUrl: optionalString(item.publicUrl, "relay.publicUrl"),
    tunnelName: optionalString(item.tunnelName, "relay.tunnelName"),
    error: optionalString(item.error, "relay.error"),
  };
};

function number(value: unknown, field: string): number {
  if (typeof value !== "number") throw new ApiError(`Invalid response field: ${field}.`);
  return value;
}

const parseConnection: Parser<ConnectionItem> = (value) => {
  const item = record(value, "connection");
  return {
    id: string(item.id, "connection.id"),
    provider: string(item.provider, "connection.provider"),
    url: string(item.url, "connection.url"),
    enabled: item.enabled !== false,
    createdAt: string(item.createdAt, "connection.createdAt"),
    lastReceivedAt: optionalString(item.lastReceivedAt ?? undefined, "connection.lastReceivedAt"),
  };
};
const parseCreatedConnection: Parser<CreatedConnection> = (value) => ({
  ...parseConnection(value),
  secret: optionalString(record(value, "connection").secret ?? undefined, "connection.secret"),
});
const parseUsage: Parser<UsageItem> = (value) => {
  const item = record(value, "usage");
  return {
    runsToday: number(item.runsToday, "usage.runsToday"),
    runsPerDay: number(item.runsPerDay, "usage.runsPerDay"),
    eventsToday: number(item.eventsToday, "usage.eventsToday"),
    eventsPerDay: number(item.eventsPerDay, "usage.eventsPerDay"),
    retentionDays: number(item.retentionDays, "usage.retentionDays"),
  };
};
const parseWorkflow: Parser<WorkflowItem> = (value) => {
  const item = record(value, "workflow");
  const trigger = record(item.trigger, "workflow.trigger");
  const policy = record(item.policy, "workflow.policy");
  if (typeof item.enabled !== "boolean")
    throw new ApiError("Invalid response field: workflow.enabled.");
  const list = (field: string) => strings(policy[field], `workflow.policy.${field}`);
  return {
    id: string(item.id, "workflow.id"),
    name: string(item.name, "workflow.name"),
    enabled: item.enabled,
    trigger: {
      provider: string(trigger.provider, "workflow.trigger.provider"),
      topic: string(trigger.topic, "workflow.trigger.topic"),
    },
    filters: record(item.filters, "workflow.filters"),
    agentProfile: string(item.agentProfile, "workflow.agentProfile"),
    memoryScope: string(item.memoryScope, "workflow.memoryScope"),
    policy: {
      version: optionalNumber(policy.version, "workflow.policy.version"),
      approvalMode: string(policy.approvalMode, "workflow.policy.approvalMode"),
      allowedCapabilities: list("allowedCapabilities"),
      allowedRepositories: list("allowedRepositories"),
      allowedPaths: list("allowedPaths"),
      allowedDomains: list("allowedDomains"),
      allowedProviders: list("allowedProviders"),
    },
  };
};
const parseIngest: Parser<IngestResult> = (value) => {
  const item = record(value, "event intake");
  return {
    duplicate: item.duplicate === true,
    runs: item.runs === undefined ? undefined : array(parseRun, "runs")(item.runs),
  };
};
const parseAudit: Parser<AuditItem> = (value) => {
  const item = record(value, "audit entry");
  return {
    id: string(item.id, "audit.id"),
    kind: string(item.kind, "audit.kind"),
    message: string(item.message, "audit.message"),
    createdAt: string(item.createdAt, "audit.createdAt"),
    subjectId: optionalString(item.subjectId, "audit.subjectId"),
  };
};
const parseMemory: Parser<MemoryItem> = (value) => {
  const item = record(value, "memory");
  return {
    id: string(item.id, "memory.id"),
    text: string(item.text, "memory.text"),
    tags: strings(item.tags, "memory.tags"),
    createdAt: string(item.createdAt, "memory.createdAt"),
    origin: optionalString(item.origin, "memory.origin"),
  };
};
const parseConnector: Parser<ConnectorItem> = (value) => {
  const item = record(value, "connector");
  return {
    provider: string(item.provider, "connector.provider"),
    status: string(item.status, "connector.status"),
    capabilities: strings(item.capabilities, "connector.capabilities"),
  };
};
const parseForge: Parser<ForgeItem> = (value) => {
  const item = record(value, "forge job");
  const validation = record(item.validation, "forge.validation");
  if (typeof validation.passed !== "boolean")
    throw new ApiError("Invalid response field: forge.validation.passed.");
  if (!Array.isArray(item.generatedFiles))
    throw new ApiError("Invalid response field: forge.generatedFiles.");
  return {
    id: string(item.id, "forge.id"),
    prompt: string(item.prompt, "forge.prompt"),
    status: string(item.status, "forge.status"),
    requestedScopes: strings(item.requestedScopes, "forge.requestedScopes"),
    validation: {
      passed: validation.passed,
      findings: strings(validation.findings, "forge.validation.findings"),
    },
    generatedFiles: item.generatedFiles.map((value) => {
      const file = record(value, "forge file");
      return {
        path: string(file.path, "forge.file.path"),
        content: string(file.content, "forge.file.content"),
      };
    }),
  };
};

function idempotencyKey(operation: string, id: string): string {
  return `${operation}:${id}:${crypto.randomUUID()}`;
}

/**
 * Header values cannot carry newlines or emoji, so the prompt is hashed. The
 * same prompt always yields the same key, which keeps a retry recognisable.
 */
async function forgeIdempotencyKey(prompt: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prompt));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  return `forge:${hex.join("")}`;
}

const passThrough = <T>(value: unknown) => value as T;

type Requester = <T>(
  path: string,
  parser: Parser<T>,
  init?: RequestInit,
  resultStatus?: number,
) => Promise<T>;

/** 409 and 503 mean this control plane has no relay to report, which is not a failure. */
async function relayStatus(request: Requester, signal?: AbortSignal): Promise<RelayItem> {
  try {
    return await request("/relay", parseRelay, { signal });
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 503)) throw error;
    let detail: unknown;
    try {
      detail = JSON.parse(error.body ?? "").error;
    } catch {
      // Not a JSON body; the status alone decides the wording.
    }
    return {
      state: "unavailable",
      error: typeof detail === "string" ? detail : "This control plane has no relay.",
    };
  }
}

const createMethods = (request: Requester) => ({
  events: (signal?: AbortSignal) => request("/events", array(parseEvent, "events"), { signal }),
  actions: (signal?: AbortSignal) => request("/actions", array(parseAction, "actions"), { signal }),
  runs: (signal?: AbortSignal) => request("/runs", array(parseRun, "runs"), { signal }),
  audit: (signal?: AbortSignal) => request("/audit", array(parseAudit, "audit"), { signal }),
  health: (signal?: AbortSignal) => request("/health", parseHealth, { signal }),
  relay: (signal?: AbortSignal) => relayStatus(request, signal),
  // Hosted only: the local control plane serves neither of these.
  connections: (signal?: AbortSignal) =>
    request("/connections", array(parseConnection, "connections"), { signal }),
  usage: (signal?: AbortSignal) => request("/usage", parseUsage, { signal }),
  createConnection: (provider: ConnectionProvider, signal?: AbortSignal) =>
    request("/connections", parseCreatedConnection, {
      method: "POST",
      body: JSON.stringify({ provider }),
      signal,
    }),
  setConnectionSecret: (id: string, secret: string, signal?: AbortSignal) =>
    request(`/connections/${encodeURIComponent(id)}/secret`, parseConnection, {
      method: "POST",
      body: JSON.stringify({ secret }),
      signal,
    }),
  deleteConnection: (id: string, signal?: AbortSignal) =>
    request(`/connections/${encodeURIComponent(id)}`, passThrough, { method: "DELETE", signal }),
  workflows: (signal?: AbortSignal) =>
    request("/workflows", array(parseWorkflow, "workflows"), { signal }),
  // Encoded, because the desktop bridge refuses spaces, control characters and backslashes.
  memory: (query: string, signal?: AbortSignal) =>
    request(`/memory?q=${encodeURIComponent(query)}`, array(parseMemory, "memory"), { signal }),
  connectors: (signal?: AbortSignal) =>
    request("/connectors", array(parseConnector, "connectors"), { signal }),
  forges: (signal?: AbortSignal) => request("/forge", array(parseForge, "forge jobs"), { signal }),
  demo: (provider: "github" | "linear" | "sentry", signal?: AbortSignal) =>
    request("/events/demo", parseIngest, {
      method: "POST",
      body: JSON.stringify({ provider }),
      signal,
      headers: { "Idempotency-Key": idempotencyKey("demo", provider) },
    }),
  decideAction: (
    id: string,
    approved: boolean,
    details: { version?: number; reason?: string } = {},
    signal?: AbortSignal,
  ) =>
    request(`/actions/${encodeURIComponent(id)}/decision`, passThrough, {
      method: "POST",
      body: JSON.stringify({ approved, ...details }),
      signal,
      headers: { "Idempotency-Key": idempotencyKey("action", id) },
    }),
  /** Starts a new investigation, which counts against the hourly agent-run quota. */
  retryRun: (workflowId: string, eventId: string, signal?: AbortSignal) =>
    request("/agent-runs", parseRun, {
      method: "POST",
      body: JSON.stringify({ workflowId, eventId }),
      signal,
    }),
  /** For a queued or running run. Cancelling a cancelled run again is accepted. */
  cancelRun: (id: string, reason?: string, signal?: AbortSignal) =>
    request(`/agent-runs/${encodeURIComponent(id)}/cancel`, parseRun, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
      signal,
    }),
  setWorkflowEnabled: (id: string, enabled: boolean, signal?: AbortSignal) =>
    request(`/workflows/${encodeURIComponent(id)}/enabled`, parseWorkflow, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
      signal,
    }),
  forge: async (prompt: string, signal?: AbortSignal) =>
    request(
      "/forge",
      parseForge,
      {
        method: "POST",
        body: JSON.stringify({ prompt }),
        signal,
        headers: { "Idempotency-Key": await forgeIdempotencyKey(prompt) },
      },
      422,
    ),
  decideForge: (id: string, approved: boolean, signal?: AbortSignal) =>
    request(`/forge/${encodeURIComponent(id)}/decision`, passThrough, {
      method: "POST",
      body: JSON.stringify({ approved }),
      signal,
      headers: { "Idempotency-Key": idempotencyKey("forge-decision", id) },
    }),
});

export type ApiClient = ReturnType<typeof createMethods> & {
  /** True for the hosted service, which the console words and offers differently. */
  hosted?: boolean;
};

export function createApi(transport: Transport): ApiClient {
  return createMethods((path, parser, init = {}, resultStatus) =>
    withDeadline(
      init.method,
      (signal) => send(transport, path, parser, { ...init, signal }, resultStatus),
      init.signal,
    ),
  );
}

export const api: ApiClient = createApi(localTransport);

export type ConnectionProvider = "github" | "linear" | "sentry";
export type ConnectionItem = {
  id: string;
  provider: string;
  url: string;
  enabled: boolean;
  createdAt: string;
  lastReceivedAt?: string;
};
/** `secret` is present only when the service generated one. */
export type CreatedConnection = ConnectionItem & { secret?: string };
export type UsageItem = {
  runsToday: number;
  runsPerDay: number;
  eventsToday: number;
  eventsPerDay: number;
  retentionDays: number;
};

export type EventItem = {
  id: string;
  provider: string;
  topic: string;
  signatureStatus: string;
  receivedAt: string;
  payload: Record<string, unknown>;
  repository?: string;
  occurredAt?: string;
  providerDeliveryId?: string;
  redactions?: string[];
};
export type ActionItem = {
  id: string;
  title: string;
  type: string;
  risk: string;
  status: string;
  diff?: string;
  requiredCapabilities: string[];
  version?: number;
  policyVersion?: number;
  expiresAt?: string;
  eventId?: string;
  resources?: { provider?: string; repository?: string };
  reviewer?: string;
  decisionReason?: string;
  decidedAt?: string;
};
export type RunItem = {
  id: string;
  status: string;
  summary?: string;
  startedAt: string;
  threadId?: string;
  eventId?: string;
  workflowId?: string;
  actionProposalId?: string;
  finishedAt?: string;
  /** A cancelled run has the status "failed" and these two fields. */
  cancelledAt?: string;
  cancelledBy?: string;
  structuredResult?: {
    findings: string[];
    risk: string;
    requestedActions: string[];
    validation: string[];
  };
};
export type IngestResult = { duplicate: boolean; runs?: RunItem[] };
export type HealthItem = { ok: boolean; runtime: string; runner: string; storeMode: string };
export type RelayItem = {
  state: string;
  provider?: string;
  endpoint?: string;
  publicUrl?: string;
  tunnelName?: string;
  error?: string;
};
export type WorkflowItem = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: { provider: string; topic: string };
  filters: Record<string, unknown>;
  agentProfile: string;
  memoryScope: string;
  policy: {
    version?: number;
    approvalMode: string;
    allowedCapabilities: string[];
    allowedRepositories: string[];
    allowedPaths: string[];
    allowedDomains: string[];
    allowedProviders: string[];
  };
};
export type AuditItem = {
  id: string;
  kind: string;
  message: string;
  createdAt: string;
  subjectId?: string;
};
export type MemoryItem = {
  id: string;
  text: string;
  tags: string[];
  createdAt: string;
  origin?: string;
};
export type ConnectorItem = { provider: string; status: string; capabilities: string[] };
export type ForgeItem = {
  id: string;
  prompt: string;
  status: string;
  requestedScopes: string[];
  validation: { passed: boolean; findings: string[] };
  generatedFiles: Array<{ path: string; content: string }>;
};
