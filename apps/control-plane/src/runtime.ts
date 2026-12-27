import type { AuthContext, RuntimeMode } from "@eventforge/core";
import type { FastifyRequest } from "fastify";

export type RequestAuthenticator = (request: FastifyRequest) => Promise<AuthContext | undefined>;

export type RuntimeConfig = {
  mode: RuntimeMode;
  githubAppEnabled: boolean;
  bodyLimit: number;
  rateLimitPerMinute: number;
  agentRunsPerHour: number;
  /** Separate hourly budget for runs started by provider webhooks. */
  webhookRunsPerHour: number;
  agentRunTimeoutSeconds: number;
  agentConcurrency: number;
  agentQueueLimit: number;
  /** How long before expiry a pending proposal is announced; 0 turns the warning off. */
  expiryWarningMinutes: number;
  bindHost: string;
};

function positiveInteger(environment: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = environment[name];
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`${name} must be a positive integer.`);
  return Number(value);
}

function wholeNumber(environment: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = environment[name];
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be zero or a positive integer.`);
  return Number(value);
}

export function createAutomationAuthContext(workspaceId: string): AuthContext {
  return {
    actorId: "eventforge-system",
    workspaceId,
    role: "operator",
    mfaVerified: true,
    scopes: ["eventforge:read", "eventforge:operate"],
  };
}

export function resolveRuntimeConfig(
  environment: NodeJS.ProcessEnv = process.env,
  hasAuthenticator = false,
): RuntimeConfig {
  const mode: RuntimeMode =
    environment.EVENTFORGE_RUNTIME_MODE === "remote"
      ? "remote"
      : environment.NODE_ENV === "test"
        ? "test"
        : "local";
  const githubAppFlag = environment.EVENTFORGE_GITHUB_APP_ENABLED;
  if (githubAppFlag && githubAppFlag !== "true" && githubAppFlag !== "false")
    throw new Error("EVENTFORGE_GITHUB_APP_ENABLED must be true or false.");
  const githubAppEnabled = mode === "remote" && githubAppFlag === "true";
  if (mode === "remote") {
    const required = ["DATABASE_URL", "EVENTFORGE_ENCRYPTION_KEY", "EVENTFORGE_ALLOWED_ORIGINS"];
    if (githubAppEnabled)
      required.push("GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET");
    const missing = required.filter((name) => !environment[name]);
    if (missing.length) throw new Error(`Remote mode requires ${missing.join(", ")}.`);
    if (!hasAuthenticator)
      throw new Error("Remote mode requires an authenticated request provider.");
  }
  const configuredHost = environment.EVENTFORGE_HOST ?? "127.0.0.1";
  if (
    mode === "local" &&
    configuredHost !== "127.0.0.1" &&
    configuredHost !== "localhost" &&
    configuredHost !== "::1"
  ) {
    throw new Error("Local mode must bind to a loopback address.");
  }
  return {
    mode,
    githubAppEnabled,
    bodyLimit: Number(environment.EVENTFORGE_BODY_LIMIT ?? 1_048_576),
    rateLimitPerMinute: Number(
      environment.EVENTFORGE_RATE_LIMIT_PER_MINUTE ?? (mode === "local" ? 600 : 120),
    ),
    agentRunsPerHour: Number(environment.EVENTFORGE_AGENT_RUNS_PER_HOUR ?? 20),
    webhookRunsPerHour: positiveInteger(
      environment,
      "EVENTFORGE_WEBHOOK_RUNS_PER_HOUR",
      Number(environment.EVENTFORGE_AGENT_RUNS_PER_HOUR ?? 20),
    ),
    agentRunTimeoutSeconds: positiveInteger(
      environment,
      "EVENTFORGE_AGENT_RUN_TIMEOUT_SECONDS",
      900,
    ),
    agentConcurrency: positiveInteger(environment, "EVENTFORGE_AGENT_CONCURRENCY", 2),
    agentQueueLimit: positiveInteger(environment, "EVENTFORGE_AGENT_QUEUE_LIMIT", 50),
    expiryWarningMinutes: wholeNumber(environment, "EVENTFORGE_EXPIRY_WARNING_MINUTES", 60),
    bindHost: configuredHost,
  };
}

export class FixedWindowLimiter {
  #buckets = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  consume(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const current = this.#buckets.get(key);
    const bucket =
      !current || current.resetAt <= now ? { count: 0, resetAt: now + this.windowMs } : current;
    bucket.count += 1;
    this.#buckets.set(key, bucket);
    return {
      allowed: bucket.count <= this.limit,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
}
