// What a hosted workspace accepts, keeps and watches for.

import { createHash } from "node:crypto";
import type { EventEnvelope, WorkflowDefinition } from "@eventforge/core";

export type HostedProvider = "github" | "linear" | "sentry";
export const HOSTED_PROVIDERS: readonly HostedProvider[] = ["github", "linear", "sentry"];
export const DEFAULT_PROJECT = "default";
export const DEMO_REPOSITORY = "eventforge/demo-service";

/** The same id every time, so stored runs keep pointing at their workflow. */
export function builtinWorkflowId(workspaceId: string, key: string): string {
  const hex = createHash("sha256").update(`eventforge-builtin:${workspaceId}:${key}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type Definition = Pick<WorkflowDefinition, "name" | "trigger" | "filters" | "agentProfile"> & {
  key: string;
  /** Only the demo repository can lead to a proposal. */
  demoWrites?: boolean;
};

const DEFINITIONS: Definition[] = [
  {
    key: "ci-check-run",
    name: "Investigate GitHub CI failures",
    trigger: { provider: "github", topic: "check_run" },
    filters: { "check_run.conclusion": "failure" },
    agentProfile: "ci-investigator",
    demoWrites: true,
  },
  {
    key: "ci-workflow-run",
    name: "Investigate GitHub Actions workflow failures",
    trigger: { provider: "github", topic: "workflow_run" },
    filters: { action: "completed", "workflow_run.conclusion": "failure" },
    agentProfile: "ci-investigator",
  },
  {
    key: "issues",
    name: "Review GitHub issues",
    trigger: { provider: "github", topic: "issues" },
    filters: { action: ["opened", "edited", "reopened"] },
    agentProfile: "issue-triager",
  },
  {
    key: "issue-comments",
    name: "Review GitHub issue comments",
    trigger: { provider: "github", topic: "issue_comment" },
    filters: { action: "created" },
    agentProfile: "issue-triager",
  },
  {
    key: "pull-requests",
    name: "Review GitHub pull request updates",
    trigger: { provider: "github", topic: "pull_request" },
    filters: { action: ["opened", "reopened", "synchronize"] },
    agentProfile: "pull-request-reviewer",
  },
  {
    key: "sentry-issues",
    name: "Investigate Sentry issues",
    trigger: { provider: "sentry", topic: "issue" },
    filters: { action: "created" },
    agentProfile: "alert-responder",
  },
  {
    key: "linear-issues",
    name: "Investigate Linear issues",
    trigger: { provider: "linear", topic: "create" },
    filters: { type: "Issue" },
    agentProfile: "issue-triager",
  },
];

export function hostedWorkflows(workspaceId: string): WorkflowDefinition[] {
  return DEFINITIONS.map(({ key, demoWrites, ...definition }) => ({
    ...definition,
    id: builtinWorkflowId(workspaceId, key),
    workspaceId,
    projectId: DEFAULT_PROJECT,
    enabled: true,
    memoryScope: "project",
    policy: {
      version: 1,
      approvalMode: "approval_required",
      allowedCapabilities: demoWrites
        ? ["read", "write_files", "git_commit", "provider_write"]
        : ["read"],
      allowedRepositories: demoWrites ? [DEMO_REPOSITORY] : [],
      allowedPaths: [],
      allowedDomains: demoWrites ? ["api.github.com"] : [],
      allowedProviders: [definition.trigger.provider],
    },
  }));
}

function field(payload: Record<string, unknown>, ...path: string[]): unknown {
  return path.reduce<unknown>(
    (value, key) =>
      value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined,
    payload,
  );
}

const GITHUB_TOPICS = new Set([
  "ping",
  "check_run",
  "workflow_run",
  "issues",
  "issue_comment",
  "pull_request",
]);

/**
 * Deliveries no workflow uses are acknowledged and not stored. A single build sends
 * many of them, and each would count against the day's events.
 */
export function isRelevantDelivery(
  provider: HostedProvider,
  topic: string | undefined,
  payload: Record<string, unknown>,
): boolean {
  if (provider !== "github") return true;
  if (!topic || !GITHUB_TOPICS.has(topic)) return false;
  if (topic === "check_run" || topic === "workflow_run") return payload.action === "completed";
  return true;
}

export function githubRepository(payload: Record<string, unknown>): string | undefined {
  const name = field(payload, "repository", "full_name");
  return typeof name === "string" &&
    name.length <= 201 &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)
    ? name
    : undefined;
}

/** The commit a CI event is about. */
export function headSha(event: EventEnvelope): string | undefined {
  const sha =
    field(event.payload, "check_run", "head_sha") ??
    field(event.payload, "workflow_run", "head_sha");
  return typeof sha === "string" && /^[a-f\d]{40,64}$/i.test(sha) ? sha.toLowerCase() : undefined;
}

const MAX_STORED = 64_000;
const LIMITS = [
  { text: 4_000, items: 50, depth: 10 },
  { text: 800, items: 15, depth: 8 },
  { text: 200, items: 5, depth: 5 },
];
/** Links a person can open. GitHub adds dozens of API ones to every object. */
const KEPT_LINKS = new Set(["html_url", "details_url", "target_url", "web_url"]);

function shorten(value: unknown, limit: (typeof LIMITS)[number], depth = 0): unknown {
  if (typeof value === "string")
    return value.length > limit.text ? `${value.slice(0, limit.text)}… [shortened]` : value;
  if (!value || typeof value !== "object") return value;
  if (depth >= limit.depth) return "[left out]";
  if (Array.isArray(value))
    return value.slice(0, limit.items).map((item) => shorten(item, limit, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.endsWith("_url") || KEPT_LINKS.has(key))
      .map(([key, item]) => [key, shorten(item, limit, depth + 1)]),
  );
}

/** Keeps a payload readable and small: the console lists many at once. */
export function compactPayload(payload: Record<string, unknown>): Record<string, unknown> {
  for (const limit of LIMITS) {
    const compact = shorten(payload, limit) as Record<string, unknown>;
    if (JSON.stringify(compact).length <= MAX_STORED) return compact;
  }
  return {
    action: shorten(payload.action, LIMITS[2]!),
    note: "The payload was too large to keep.",
  };
}
