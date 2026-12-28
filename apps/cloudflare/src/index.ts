import { handleAuth } from "./auth-routes.js";
import { encryptPayload, sha256, verifyHmac } from "./crypto.js";
import { handleHostedApi, receiveWebhook, webhookTarget, webhooksEnabled } from "./hosted-plane.js";
import { alertOnLimits, type AlertEnv } from "./limit-alerts.js";
import { retentionMode, runRetention } from "./retention.js";
import {
  DELIVERY_LEASE_MS,
  SafeDeliveryReason,
  deliveryIdempotencyKey,
  retryState,
} from "@eventforge/core";
export { SessionAuthority, authorityObjectName, sessionAuthorityFor } from "./session-authority.js";
export { WorkspacePlane } from "./workspace-plane.js";

type IngestMessage = {
  deliveryId: string;
  workspaceId: string;
  installationId: string;
  provider: string;
  correlationId: string;
};
type Surface = "api" | "hooks" | "preview" | "unknown";
type WaitlistPayload = {
  email?: unknown;
  source?: unknown;
  consent?: unknown;
  website?: unknown;
};

const MCP_TOOLS = [
  "listen_for_webhook",
  "emit_event",
  "query_memory",
  "spawn_subagent",
  "approve_action",
  "forge_mcp",
  "approve_forge",
  "list_events",
  "list_workflows",
].map((name) => ({
  name,
  description: `EventForge ${name.replaceAll("_", " ")} tool.`,
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
}));

function mcpJson(id: unknown, result: unknown): Response {
  return Response.json(
    { jsonrpc: "2.0", id, result },
    { headers: { "mcp-session-id": "eventforge-demo" } },
  );
}

async function mcp(request: Request): Promise<Response> {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  let message: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    message = (await request.json()) as typeof message;
  } catch {
    return problem(400, "INVALID_JSON", "MCP request must be valid JSON.");
  }
  // One message per POST: protocol revision 2025-06-18 removed batches.
  if (typeof message !== "object" || message === null || Array.isArray(message))
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } },
      { status: 400 },
    );
  if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (message.method === "initialize") {
    return mcpJson(message.id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "eventforge", version: "0.1.0" },
      instructions:
        "Read-only demo MCP surface. Authenticate before customer-scoped operations are enabled.",
    });
  }
  if (message.method === "tools/list") return mcpJson(message.id, { tools: MCP_TOOLS });
  if (message.method === "tools/call") {
    const name = String(message.params?.name ?? "");
    if (["query_memory", "list_events", "list_workflows"].includes(name)) {
      return mcpJson(message.id, {
        content: [
          { type: "text", text: JSON.stringify({ workspaceId: "demo-workspace", items: [] }) },
        ],
      });
    }
    return Response.json(
      {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: { code: -32001, message: "Authentication required for this operation." },
      },
      { status: 401 },
    );
  }
  return Response.json(
    {
      jsonrpc: "2.0",
      id: message.id ?? null,
      error: { code: -32601, message: "Method not found." },
    },
    { status: 404 },
  );
}

export function surfaceFor(hostname: string, environment: string): Surface {
  if (environment !== "production") return "preview";
  if (hostname === "api.eventforge.dev") return "api";
  if (hostname === "hooks.eventforge.dev") return "hooks";
  return "unknown";
}

function problem(
  status: number,
  code: string,
  detail: string,
  requestId = crypto.randomUUID(),
  extraHeaders?: HeadersInit,
): Response {
  return Response.json(
    { type: "about:blank", title: code, status, code, retryable: status >= 500, detail, requestId },
    {
      status,
      headers: { "content-type": "application/problem+json", ...extraHeaders },
    },
  );
}

const WAITLIST_ORIGINS = new Set([
  "https://eventforge.dev",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

function waitlistCors(origin: string | null): HeadersInit {
  const headers: HeadersInit = { vary: "Origin" };
  if (origin && WAITLIST_ORIGINS.has(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-methods"] = "POST, OPTIONS";
    headers["access-control-allow-headers"] = "content-type";
    headers["access-control-max-age"] = "86400";
  }
  return headers;
}

const WAITLIST_HOURLY_LIMIT = 5;

export function normalizeWaitlistEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

async function joinWaitlist(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("origin");
  const cors = waitlistCors(origin);
  if (origin && !WAITLIST_ORIGINS.has(origin))
    return problem(
      403,
      "ORIGIN_NOT_ALLOWED",
      "Waitlist submissions must originate from EventForge.",
      undefined,
      cors,
    );
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST")
    return problem(405, "METHOD_NOT_ALLOWED", "Use POST to join the waitlist.", undefined, {
      ...cors,
      allow: "POST, OPTIONS",
    });
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 8192)
    return problem(
      413,
      "PAYLOAD_TOO_LARGE",
      "Waitlist submissions must be smaller than 8 KB.",
      undefined,
      cors,
    );

  let payload: WaitlistPayload;
  try {
    const raw = await request.text();
    if (raw.length > 8192) throw new Error("payload too large");
    payload = JSON.parse(raw) as WaitlistPayload;
  } catch {
    return problem(400, "INVALID_JSON", "Waitlist submission must be valid JSON.", undefined, cors);
  }

  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    return problem(
      400,
      "INVALID_BODY",
      "Waitlist submission must be a JSON object.",
      undefined,
      cors,
    );

  // Honeypot: pretend bot submissions succeeded without persisting them.
  if (typeof payload.website === "string" && payload.website.trim())
    return Response.json({ accepted: true }, { status: 202, headers: cors });

  const email = normalizeWaitlistEmail(payload.email);
  if (!email) return problem(400, "INVALID_EMAIL", "Enter a valid email address.", undefined, cors);
  if (payload.consent !== true)
    return problem(
      400,
      "CONSENT_REQUIRED",
      "Consent is required to join the waitlist.",
      undefined,
      cors,
    );

  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const rateLimitSecret = env.WAITLIST_RATE_LIMIT_SECRET || `local-${env.ENVIRONMENT}`;
  const ipHash = await sha256(`${rateLimitSecret}:${ip}`);
  const threshold = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  const source =
    typeof payload.source === "string" ? payload.source.trim().slice(0, 64) || "direct" : "direct";
  // Awaited so a lost signup reaches the caller as an error it can retry. A repeat
  // leaves the first record as is and gets the same answer as a new one.
  // The limit is part of the insert, so concurrent requests cannot all pass it.
  const stored = await env.CONTROL_DB.prepare(
    "insert into waitlist_signups (id,email,source,consent_at,ip_hash,created_at) select ?,?,?,?,?,? where (select count(*) from waitlist_signups where ip_hash = ? and created_at > ?) < ? on conflict(email) do nothing",
  )
    .bind(
      crypto.randomUUID(),
      email,
      source,
      now,
      ipHash,
      now,
      ipHash,
      threshold,
      WAITLIST_HOURLY_LIMIT,
    )
    .run();
  // Nothing was written for one of two reasons: the limit, or a known address.
  if (Number(stored.meta.changes ?? 0) === 0) {
    const recent = await env.CONTROL_DB.prepare(
      "select count(*) as count from waitlist_signups where ip_hash = ? and created_at > ?",
    )
      .bind(ipHash, threshold)
      .first<{ count: number }>();
    if (Number(recent?.count ?? 0) >= WAITLIST_HOURLY_LIMIT)
      return problem(429, "RATE_LIMITED", "Please try again later.", undefined, {
        ...cors,
        "retry-after": "3600",
      });
  }
  return Response.json({ accepted: true }, { status: 202, headers: cors });
}

function parseIngestMessage(payload: string): IngestMessage | undefined {
  try {
    const value = JSON.parse(payload) as Partial<IngestMessage> | null;
    const fields = [
      value?.deliveryId,
      value?.workspaceId,
      value?.installationId,
      value?.provider,
      value?.correlationId,
    ];
    if (fields.every((field) => typeof field === "string" && field)) return value as IngestMessage;
  } catch {
    // Not JSON: unreadable, like a message with fields missing.
  }
  return undefined;
}

/**
 * Takes an unreadable row out of the pending set, where it would hold back the rows
 * behind it, and records that. Reconciliation still sends its delivery.
 */
async function retireOutboxRow(env: Env, row: { id: string; workspace_id: string }) {
  const now = new Date().toISOString();
  await env.EVENTS_DB.batch([
    env.EVENTS_DB.prepare(
      "insert into audit_entries (id,workspace_id,kind,subject_id,message,created_at) select ?,workspace_id,'outbox_unreadable',id,'Unreadable queue message set aside.',? from outbox where id = ? and published_at is null",
    ).bind(crypto.randomUUID(), now, row.id),
    env.EVENTS_DB.prepare(
      "update outbox set published_at = ? where id = ? and published_at is null",
    ).bind(now, row.id),
  ]);
  console.error(
    JSON.stringify({ event: "outbox_unreadable", outboxId: row.id, workspaceId: row.workspace_id }),
  );
}

/** A queue that fails this many sends in a row is taken to be down for this run. */
const MAX_SEND_FAILURES = 5;

/**
 * Sends one row. The row is claimed first, so publishers that overlap do not both
 * send it, and released if the send fails. A claim cut short leaves the delivery
 * `accepted`, which reconciliation sends again.
 */
async function publishRow(env: Env, id: string, message: IngestMessage): Promise<boolean> {
  const now = new Date().toISOString();
  const claim = await env.EVENTS_DB.prepare(
    "update outbox set published_at = ? where id = ? and published_at is null",
  )
    .bind(now, id)
    .run();
  if (Number(claim.meta.changes ?? 0) === 0) return false;
  try {
    await env.INGEST_QUEUE.send(message);
  } catch (error) {
    await env.EVENTS_DB.prepare(
      "update outbox set published_at = null where id = ? and published_at = ?",
    )
      .bind(id, now)
      .run();
    throw error;
  }
  await env.EVENTS_DB.prepare(
    "update deliveries set status = 'queued', updated_at = ? where id = ? and status = 'accepted'",
  )
    .bind(now, message.deliveryId)
    .run();
  return true;
}

async function publishOutbox(env: Env, limit = 100): Promise<number> {
  const pending = await env.EVENTS_DB.prepare(
    "select id, workspace_id, payload from outbox where published_at is null order by created_at limit ?",
  )
    .bind(limit)
    .all<{ id: string; workspace_id: string; payload: string }>();
  let published = 0;
  let failures = 0;
  let firstFailure: { error: unknown } | undefined;
  for (const row of pending.results) {
    try {
      const message = parseIngestMessage(row.payload);
      if (!message) await retireOutboxRow(env, row);
      else if (await publishRow(env, row.id, message)) published += 1;
      failures = 0;
    } catch (error) {
      // One row's failure does not hold back the rows behind it.
      firstFailure ??= { error };
      if (++failures >= MAX_SEND_FAILURES) break;
    }
  }
  if (firstFailure) throw firstFailure.error;
  return published;
}

async function publishOutboxBestEffort(
  env: Env,
  delivery: Pick<IngestMessage, "deliveryId" | "workspaceId">,
): Promise<void> {
  try {
    await publishOutbox(env);
  } catch {
    console.error(
      JSON.stringify({
        event: "delivery_queue_publish_deferred",
        deliveryId: delivery.deliveryId,
        workspaceId: delivery.workspaceId,
      }),
    );
  }
}

type Installation = {
  id: string;
  workspace_id: string;
  status: "active" | "suspended" | "deleted";
};

async function verifiedInstallation(
  env: Env,
  provider: string,
  installationKey: string,
): Promise<Installation | undefined> {
  return (
    (await env.CONTROL_DB.prepare(
      "select id, workspace_id, status from delivery_installations where provider = ? and installation_key = ?",
    )
      .bind(provider, installationKey)
      .first<Installation>()) ?? undefined
  );
}

async function verifiedInstallationById(
  env: Env,
  installationId: string,
  provider: string,
): Promise<Installation | undefined> {
  return (
    (await env.CONTROL_DB.prepare(
      "select id, workspace_id, status from delivery_installations where id = ? and provider = ?",
    )
      .bind(installationId, provider)
      .first<Installation>()) ?? undefined
  );
}

class DeliveryFailure extends Error {
  constructor(readonly reason: SafeDeliveryReason) {
    super(reason);
  }
}

export function safeReason(error: unknown): SafeDeliveryReason {
  if (error instanceof DeliveryFailure) return error.reason;
  const message = error instanceof Error ? error.message : "";
  if (SafeDeliveryReason.includes(message as SafeDeliveryReason))
    return message as SafeDeliveryReason;
  return "internal_error";
}

/**
 * How long an accepted or queued delivery goes untouched before it is sent again.
 * Its message may still be waiting in a backlog, so this spans several cron runs.
 */
const REQUEUE_AFTER_MS = 15 * 60_000;

/** Ends one attempt, if it is still open. Only for an attempt nobody else can own. */
function closeAttempt(
  env: Env,
  delivery: Pick<IngestMessage, "deliveryId" | "workspaceId">,
  attempt: number,
  reason: SafeDeliveryReason,
  timestamp: string,
) {
  return env.EVENTS_DB.prepare(
    "update delivery_attempts set status = 'failed', safe_reason = ?, finished_at = ?, lease_expires_at = null where workspace_id = ? and delivery_id = ? and attempt_number = ? and status = 'processing'",
  ).bind(reason, timestamp, delivery.workspaceId, delivery.deliveryId, attempt);
}

/** A queue consumer's claim: the attempt it took and the lease it wrote. */
type Claim = { attempt: number; lease: string };

/**
 * True only while a claim is current and the delivery has not reached a terminal
 * state. Binds: delivery id, workspace id, attempt, lease.
 */
const OWNED_DELIVERY =
  "id = ? and workspace_id = ? and status = 'processing' and attempts_count = ? and lease_expires_at = ?";

async function quarantine(
  env: Env,
  delivery: IngestMessage,
  reason: SafeDeliveryReason,
  now = new Date(),
  claimed?: Claim,
): Promise<boolean> {
  const timestamp = now.toISOString();
  const retainUntil = new Date(now.getTime() + 30 * 24 * 60 * 60_000).toISOString();
  const results = await env.EVENTS_DB.batch([
    env.EVENTS_DB.prepare(
      // `retry_exhausted` without a claim may be a spare message seen while another
      // consumer runs the last attempt, so it leaves a live lease alone.
      `update deliveries set status = 'quarantined', safe_reason = ?, quarantined_at = ?, updated_at = ?, lease_expires_at = null where ${
        claimed
          ? OWNED_DELIVERY
          : `id = ? and workspace_id = ? and status not in ('completed','quarantined','rejected')${
              reason === "retry_exhausted"
                ? " and not (status = 'processing' and lease_expires_at > ?)"
                : ""
            }`
      }`,
    ).bind(
      reason,
      timestamp,
      timestamp,
      delivery.deliveryId,
      delivery.workspaceId,
      ...(claimed
        ? [claimed.attempt, claimed.lease]
        : reason === "retry_exhausted"
          ? [timestamp]
          : []),
    ),
    env.EVENTS_DB.prepare(
      "insert into delivery_dlq (delivery_id,workspace_id,safe_reason,correlation_id,attempts_count,quarantined_at,retain_until) select id,workspace_id,?,?,attempts_count,?,? from deliveries where id = ? and workspace_id = ? and status = 'quarantined' and safe_reason = ? on conflict(delivery_id) do nothing",
    ).bind(
      reason,
      delivery.correlationId,
      timestamp,
      retainUntil,
      delivery.deliveryId,
      delivery.workspaceId,
      reason,
    ),
    env.EVENTS_DB.prepare(
      "insert into audit_entries (id,workspace_id,kind,subject_id,message,created_at) select ?,workspace_id,?,?,?,? from deliveries where id = ? and workspace_id = ? and status = 'quarantined' and safe_reason = ?",
    ).bind(
      crypto.randomUUID(),
      "delivery_quarantined",
      delivery.deliveryId,
      `delivery quarantined: ${reason}`,
      timestamp,
      delivery.deliveryId,
      delivery.workspaceId,
      reason,
    ),
    env.EVENTS_DB.prepare(
      "update delivery_attempts set status = 'quarantined', safe_reason = ?, finished_at = ?, lease_expires_at = null where workspace_id = ? and delivery_id = ? and status = 'processing' and exists (select 1 from deliveries where id = ? and workspace_id = ? and status = 'quarantined' and safe_reason = ?)",
    ).bind(
      reason,
      timestamp,
      delivery.workspaceId,
      delivery.deliveryId,
      delivery.deliveryId,
      delivery.workspaceId,
      reason,
    ),
  ]);
  return Number(results[0]?.meta.changes ?? 0) > 0;
}

/** Repairs only stale queue/lease state; completed writes are atomic with outcomes and usage. */
export async function reconcileDeliveries(env: Env, limit = 100): Promise<number> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - REQUEUE_AFTER_MS).toISOString();
  const stale = await env.EVENTS_DB.prepare(
    "select id,workspace_id,installation_id,provider,correlation_id,status,attempts_count,first_attempt_at,payload_ref,payload_checksum from deliveries where (status in ('accepted','queued') and updated_at <= ?) or (status = 'processing' and lease_expires_at <= ?) or (status = 'retrying' and next_retry_at <= ?) limit ?",
  )
    .bind(staleBefore, now.toISOString(), now.toISOString(), limit)
    .all<{
      id: string;
      workspace_id: string;
      installation_id: string;
      provider: string;
      correlation_id: string;
      status: "accepted" | "queued" | "processing" | "retrying";
      attempts_count: number;
      first_attempt_at: string | null;
      payload_ref: string;
      payload_checksum: string;
    }>();
  let reconciled = 0;
  let firstFailure: { error: unknown } | undefined;
  // Answers whether the row was settled or sent again.
  const repair = async (row: (typeof stale.results)[number]): Promise<boolean> => {
    const body: IngestMessage = {
      deliveryId: row.id,
      workspaceId: row.workspace_id,
      installationId: row.installation_id,
      provider: row.provider,
      correlationId: row.correlation_id,
    };
    const installation = await verifiedInstallationById(env, row.installation_id, row.provider);
    if (!installation || installation.workspace_id !== row.workspace_id)
      return quarantine(env, body, "workspace_deleted", now);
    if (installation.status !== "active") {
      const reason =
        installation.status === "deleted" ? "workspace_deleted" : "workspace_suspended";
      return quarantine(env, body, reason, now);
    }
    const payload = await env.PAYLOADS.head(row.payload_ref);
    if (!payload) return quarantine(env, body, "payload_unavailable", now);
    if (payload.customMetadata?.checksum !== row.payload_checksum || !payload.customMetadata?.nonce)
      return quarantine(env, body, "payload_corrupt", now);
    const next = retryState({
      attempts: Number(row.attempts_count),
      firstAttemptAt: row.first_attempt_at ? Date.parse(row.first_attempt_at) : undefined,
      now: now.getTime(),
      reason: "reconciliation",
      jitterKey: row.id,
    });
    if (next.state === "quarantined") {
      await quarantine(env, body, next.reason, now);
      return true;
    }
    const timestamp = now.toISOString();
    const transition = await env.EVENTS_DB.prepare(
      "update deliveries set status = 'queued', safe_reason = 'reconciliation', next_retry_at = null, lease_expires_at = null, updated_at = ? where id = ? and workspace_id = ? and ((status in ('accepted','queued') and updated_at <= ?) or (status = 'processing' and lease_expires_at <= ?) or (status = 'retrying' and next_retry_at <= ?))",
    )
      .bind(timestamp, row.id, row.workspace_id, staleBefore, timestamp, timestamp)
      .run();
    if (Number(transition.meta.changes ?? 0) === 0) return false;
    if (row.status === "processing") {
      await env.EVENTS_DB.prepare(
        "update delivery_attempts set status = 'failed', safe_reason = 'reconciliation', finished_at = ?, lease_expires_at = null where workspace_id = ? and delivery_id = ? and status = 'processing'",
      )
        .bind(timestamp, row.workspace_id, row.id)
        .run();
    }
    await env.INGEST_QUEUE.send(body);
    return true;
  };
  for (const row of stale.results) {
    try {
      if (await repair(row)) reconciled += 1;
    } catch (error) {
      // The other rows are still repaired; the run reports the first failure.
      firstFailure ??= { error };
      console.error(
        JSON.stringify({
          event: "delivery_reconciliation_failed",
          deliveryId: row.id,
          workspaceId: row.workspace_id,
        }),
      );
    }
  }
  if (firstFailure) throw firstFailure.error;
  return reconciled;
}

async function ingestCanary(request: Request, env: Env): Promise<Response> {
  if (String(env.PUBLIC_INGRESS_ENABLED) !== "true")
    return problem(
      503,
      "INGRESS_GATED",
      "Hosted production ingress has not passed its release gates.",
    );
  const signature = request.headers.get("x-eventforge-signature") ?? "";
  const deliveryId = request.headers.get("x-eventforge-delivery-id") ?? "";
  const installationKey = request.headers.get("x-eventforge-installation-key") ?? "";
  if (!deliveryId)
    return problem(400, "DELIVERY_ID_REQUIRED", "x-eventforge-delivery-id is required.");
  const raw = await request.arrayBuffer();
  if (!(await verifyHmac(raw, signature, env.CANARY_WEBHOOK_SECRET)))
    return problem(401, "INVALID_SIGNATURE", "Webhook signature verification failed.");
  if (String(env.DURABLE_DELIVERY_ENABLED) !== "true" || String(env.MONITORING_ENABLED) !== "true")
    return problem(503, "DELIVERY_GATED", "Durable delivery release gates have not passed.");
  if (!installationKey)
    return problem(503, "IDENTITY_GATED", "Verified installation mapping is required.");
  const installation = await verifiedInstallation(env, "custom", installationKey);
  if (!installation)
    return problem(503, "IDENTITY_GATED", "Verified installation mapping is required.");
  if (installation.status !== "active")
    return problem(403, "WORKSPACE_INACTIVE", "Workspace is not active for delivery processing.");
  const checksum = await sha256(raw);
  const idempotencyKey = `canary:${deliveryId}`;
  const accepted = () =>
    env.EVENTS_DB.prepare(
      "select id from deliveries where workspace_id = ? and provider = ? and provider_delivery_id = ?",
    )
      .bind(installation.workspace_id, "custom", deliveryId)
      .first<{ id: string }>();
  const duplicateOf = async (id: string) => {
    await publishOutboxBestEffort(env, {
      deliveryId: id,
      workspaceId: installation.workspace_id,
    });
    return Response.json({ accepted: true, duplicate: true, eventId: id }, { status: 202 });
  };
  const existing = await accepted();
  if (existing) return duplicateOf(existing.id);
  const eventId = crypto.randomUUID();
  const outboxId = crypto.randomUUID();
  const payloadRef = `${installation.workspace_id}/${eventId}`;
  const encrypted = await encryptPayload(raw, env.PAYLOAD_MASTER_KEY);
  await env.PAYLOADS.put(payloadRef, encrypted.body, {
    customMetadata: { nonce: encrypted.nonce, checksum },
  });
  const now = new Date().toISOString();
  const message: IngestMessage = {
    deliveryId: eventId,
    workspaceId: installation.workspace_id,
    installationId: installation.id,
    provider: "custom",
    correlationId: crypto.randomUUID(),
  };
  try {
    await env.EVENTS_DB.batch([
      env.EVENTS_DB.prepare(
        "insert into deliveries (id,workspace_id,installation_id,provider,provider_delivery_id,payload_ref,payload_checksum,status,correlation_id,created_at,updated_at) values (?,?,?,?,?,?,?,'accepted',?,?,?)",
      ).bind(
        eventId,
        installation.workspace_id,
        installation.id,
        "custom",
        deliveryId,
        payloadRef,
        checksum,
        message.correlationId,
        now,
        now,
      ),
      env.EVENTS_DB.prepare(
        "insert into outbox (id,workspace_id,operation,idempotency_key,payload,created_at) values (?,?,?,?,?,?)",
      ).bind(
        outboxId,
        installation.workspace_id,
        "ingest",
        idempotencyKey,
        JSON.stringify(message),
        now,
      ),
      env.EVENTS_DB.prepare(
        "insert into audit_entries (id,workspace_id,kind,subject_id,message,created_at) values (?,?,?,?,?,?)",
      ).bind(
        crypto.randomUUID(),
        installation.workspace_id,
        "delivery_accepted",
        eventId,
        "Verified delivery accepted with durable queue intent.",
        now,
      ),
    ]);
  } catch (error) {
    // The same delivery can be accepted by another request between the lookup and
    // this write. If the lookup fails too, nobody knows whether the write landed, so
    // the payload stays: a stray object is better than a delivery without its body.
    const winner = await accepted().catch(() => {
      throw error;
    });
    // A row with this id means the write did land, so its payload stays.
    if (winner?.id !== eventId) {
      await env.PAYLOADS.delete(payloadRef);
      if (!winner) throw error;
      return duplicateOf(winner.id);
    }
  }
  // Durable receipt is acknowledged even when the asynchronous publisher is unavailable.
  // The cron publisher will retry the committed outbox record after restart.
  await publishOutboxBestEffort(env, message);
  return Response.json({ accepted: true, duplicate: false, eventId }, { status: 202 });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const surface = surfaceFor(url.hostname, env.ENVIRONMENT);
    try {
      // Every handler is awaited so that its rejection reaches the catch below.
      if (url.pathname === "/mcp" && url.hostname === "api.eventforge.dev")
        return await mcp(request);
      if (surface === "unknown") return problem(404, "NOT_FOUND", "Route not found.");
      if ((surface === "api" || surface === "preview") && url.pathname === "/v1/waitlist")
        return await joinWaitlist(request, env);
      if (request.method === "GET" && url.pathname === "/health")
        return Response.json({
          ok: true,
          service: "eventforge-cloud",
          environment: env.ENVIRONMENT,
          ingress: webhooksEnabled(env) ? "enabled" : "gated",
        });
      if (
        (surface === "hooks" || surface === "preview") &&
        request.method === "POST" &&
        url.pathname === "/webhooks/canary"
      )
        return await ingestCanary(request, env);
      if ((surface === "api" || surface === "preview") && url.pathname.startsWith("/api/auth/"))
        return await handleAuth(request, env, url, ctx);
      if ((surface === "api" || surface === "preview") && url.pathname.startsWith("/api/v1/"))
        return await handleHostedApi(request, env, url);
      const webhook =
        surface === "hooks" || surface === "preview" ? webhookTarget(url.pathname) : undefined;
      if (webhook) return await receiveWebhook(request, env, webhook);

      if ((surface === "api" || surface === "preview") && url.pathname.startsWith("/v1/"))
        return problem(
          503,
          "AUTH_GATED",
          "Authentication and tenant repositories are not enabled yet.",
        );
      return problem(404, "NOT_FOUND", "Route not found.");
    } catch (error) {
      const requestId = crypto.randomUUID();
      console.error(
        JSON.stringify({
          event: "request_failed",
          requestId,
          path: url.pathname,
          error: error instanceof Error ? error.message : "unknown",
        }),
      );
      // Without CORS headers the site cannot read its own waitlist errors.
      return problem(
        500,
        "INTERNAL_ERROR",
        "The request could not be completed.",
        requestId,
        url.pathname === "/v1/waitlist" ? waitlistCors(request.headers.get("origin")) : undefined,
      );
    }
  },
  async queue(batch: MessageBatch<IngestMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const now = new Date();
      const body = message.body;
      // Set once this consumer's claim lands. From then on every write about this
      // delivery requires that the claim is still the current one.
      let claimed: Claim | undefined;
      try {
        const installation = await verifiedInstallationById(
          env,
          body.installationId,
          body.provider,
        );
        if (!installation || installation.workspace_id !== body.workspaceId) {
          await quarantine(env, body, "workspace_deleted", now);
          message.ack();
          continue;
        }
        if (installation.status !== "active") {
          await quarantine(
            env,
            body,
            installation.status === "deleted" ? "workspace_deleted" : "workspace_suspended",
            now,
          );
          message.ack();
          continue;
        }
        const delivery = await env.EVENTS_DB.prepare(
          "select attempts_count, first_attempt_at, next_retry_at, status, payload_ref, payload_checksum from deliveries where id = ? and workspace_id = ? and installation_id = ?",
        )
          .bind(body.deliveryId, body.workspaceId, body.installationId)
          .first<{
            attempts_count: number;
            first_attempt_at: string | null;
            next_retry_at: string | null;
            status: string;
            payload_ref: string;
            payload_checksum: string;
          }>();
        if (!delivery || ["completed", "quarantined", "rejected"].includes(delivery.status)) {
          message.ack();
          continue;
        }
        // An extra copy of a message does not shorten the wait. Nothing is lost by
        // dropping it: the retry has its own message, and reconciliation sends the
        // delivery again once it is due.
        if (
          delivery.status === "retrying" &&
          delivery.next_retry_at &&
          Date.parse(delivery.next_retry_at) > now.getTime()
        ) {
          message.ack();
          continue;
        }
        const budget = retryState({
          attempts: Number(delivery.attempts_count),
          firstAttemptAt: delivery.first_attempt_at
            ? Date.parse(delivery.first_attempt_at)
            : undefined,
          now: now.getTime(),
          reason: "upstream_unavailable",
          jitterKey: body.deliveryId,
        });
        if (budget.state === "quarantined") {
          await quarantine(env, body, budget.reason, now);
          message.ack();
          continue;
        }
        const attempt = Number(delivery.attempts_count) + 1;
        const timestamp = now.toISOString();
        const lease = new Date(now.getTime() + DELIVERY_LEASE_MS).toISOString();
        const claim = await env.EVENTS_DB.prepare(
          "update deliveries set status = 'processing', attempts_count = attempts_count + 1, first_attempt_at = coalesce(first_attempt_at, ?), lease_expires_at = ?, updated_at = ? where id = ? and workspace_id = ? and installation_id = ? and attempts_count = ? and (status in ('accepted','queued') or (status = 'retrying' and (next_retry_at is null or next_retry_at <= ?)) or (status = 'processing' and lease_expires_at <= ?))",
        )
          .bind(
            timestamp,
            lease,
            timestamp,
            body.deliveryId,
            body.workspaceId,
            body.installationId,
            delivery.attempts_count,
            timestamp,
            timestamp,
          )
          .run();
        if (Number(claim.meta.changes ?? 0) === 0) {
          // Another consumer owns the lease or has already reached a terminal state.
          message.ack();
          continue;
        }
        claimed = { attempt, lease };
        await env.EVENTS_DB.batch([
          // The claim succeeded, so any earlier attempt still open was abandoned.
          env.EVENTS_DB.prepare(
            "update delivery_attempts set status = 'failed', safe_reason = 'timeout', finished_at = ?, lease_expires_at = null where workspace_id = ? and delivery_id = ? and attempt_number < ? and status = 'processing'",
          ).bind(timestamp, body.workspaceId, body.deliveryId, attempt),
          env.EVENTS_DB.prepare(
            "insert into delivery_attempts(id,workspace_id,delivery_id,attempt_number,operation,status,billing_effect,lease_expires_at,started_at) values (?,?,?,?,?,'processing','none',?,?)",
          ).bind(
            crypto.randomUUID(),
            body.workspaceId,
            body.deliveryId,
            attempt,
            "process",
            lease,
            timestamp,
          ),
        ]);
        const payload = await env.PAYLOADS.head(delivery.payload_ref);
        if (!payload) throw new DeliveryFailure("payload_unavailable");
        if (
          payload.customMetadata?.checksum !== delivery.payload_checksum ||
          !payload.customMetadata?.nonce
        )
          throw new DeliveryFailure("payload_corrupt");
        const outcomeKey = deliveryIdempotencyKey(body.workspaceId, body.deliveryId);
        const fence = [body.deliveryId, body.workspaceId, attempt, lease] as const;
        // One transaction. A conditional update that matches nothing does not stop
        // later statements, so each write carries the fence itself. The delivery
        // update goes last because it is what makes the fence false.
        await env.EVENTS_DB.batch([
          env.EVENTS_DB.prepare(
            `insert into delivery_outcomes (id,workspace_id,delivery_id,idempotency_key,created_at) select ?,workspace_id,id,?,? from deliveries where ${OWNED_DELIVERY} on conflict(workspace_id,idempotency_key) do nothing`,
          ).bind(crypto.randomUUID(), outcomeKey, timestamp, ...fence),
          env.EVENTS_DB.prepare(
            `insert into delivery_usage_records (id,workspace_id,delivery_id,idempotency_key,created_at) select ?,workspace_id,id,?,? from deliveries where ${OWNED_DELIVERY} on conflict(workspace_id,idempotency_key) do nothing`,
          ).bind(crypto.randomUUID(), outcomeKey, timestamp, ...fence),
          env.EVENTS_DB.prepare(
            `update delivery_attempts set status = 'completed', finished_at = ?, lease_expires_at = null where workspace_id = ? and delivery_id = ? and attempt_number = ? and exists (select 1 from deliveries where ${OWNED_DELIVERY})`,
          ).bind(timestamp, body.workspaceId, body.deliveryId, attempt, ...fence),
          env.EVENTS_DB.prepare(
            `update deliveries set status = 'completed', completed_at = ?, lease_expires_at = null, updated_at = ? where ${OWNED_DELIVERY}`,
          ).bind(timestamp, timestamp, ...fence),
          // Still open only if the claim was lost: the attempt ran past its lease.
          closeAttempt(env, body, attempt, "timeout", timestamp),
        ]);
        // Acked either way: if the claim was lost, whoever took the delivery over
        // has already settled it or holds its own queue message.
        message.ack();
      } catch (error) {
        // An error nobody classified is usually D1 or R2 failing for a moment. Retries are
        // bounded, so one that never passes still ends in quarantine.
        const known = safeReason(error);
        const reason = known === "internal_error" ? "upstream_unavailable" : known;
        const delivery = await env.EVENTS_DB.prepare(
          "select attempts_count, first_attempt_at from deliveries where id = ? and workspace_id = ?",
        )
          .bind(body.deliveryId, body.workspaceId)
          .first<{ attempts_count: number; first_attempt_at: string | null }>();
        const next = retryState({
          attempts: Number(delivery?.attempts_count ?? 8),
          firstAttemptAt: delivery?.first_attempt_at
            ? Date.parse(delivery.first_attempt_at)
            : undefined,
          now: now.getTime(),
          reason,
          jitterKey: body.deliveryId,
        });
        if (next.state === "quarantined") {
          await quarantine(env, body, next.reason, now, claimed);
          // A no-op after quarantining; closes the attempt if the claim was lost.
          if (claimed)
            await closeAttempt(env, body, claimed.attempt, reason, now.toISOString()).run();
          message.ack();
        } else {
          if (claimed)
            await closeAttempt(env, body, claimed.attempt, reason, now.toISOString()).run();
          // Without a claim, only a delivery nobody is processing may be moved.
          const transition = await env.EVENTS_DB.prepare(
            `update deliveries set status = 'retrying', safe_reason = ?, next_retry_at = ?, lease_expires_at = null, updated_at = ? where ${claimed ? OWNED_DELIVERY : "id = ? and workspace_id = ? and status in ('accepted','queued','retrying')"}`,
          )
            .bind(
              reason,
              new Date(now.getTime() + next.delaySeconds! * 1_000).toISOString(),
              now.toISOString(),
              body.deliveryId,
              body.workspaceId,
              ...(claimed ? [claimed.attempt, claimed.lease] : []),
            )
            .run();
          if (claimed && Number(transition.meta.changes ?? 0) === 0) message.ack();
          else message.retry({ delaySeconds: next.delaySeconds });
        }
      }
    }
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const tasks: Promise<unknown>[] = [
      publishOutbox(env),
      reconcileDeliveries(env),
      runRetention(env, retentionMode(env), controller.scheduledTime),
      alertOnLimits(env as unknown as AlertEnv),
    ];
    // All are waited for, so one failure cannot cut the others short.
    ctx.waitUntil(
      Promise.allSettled(tasks).then((results) => {
        const failed = results.find(
          (result): result is PromiseRejectedResult => result.status === "rejected",
        );
        if (failed) throw failed.reason;
      }),
    );
  },
} satisfies ExportedHandler<Env, IngestMessage>;
