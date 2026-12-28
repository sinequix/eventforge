// The Worker's side of hosted data: who may do what, webhook connections and deliveries.
// The records themselves live in one WorkspacePlane object per workspace.

import { providerAdapters } from "@eventforge/core";
import { authenticate, consoleOriginFor, roleAllows, type AuthEnv } from "./auth.js";
import { bytesToHex, decryptSecret, encryptSecret } from "./crypto.js";
import { HOSTED_PROVIDERS, isRelevantDelivery, type HostedProvider } from "./hosted-events.js";
import type { IdentityRole } from "./identity.js";
import { requireRecentMfa } from "./mfa.js";
import type { PlaneDelivery, PlaneIntake, PlaneRequest, PlaneResponse } from "./workspace-plane.js";

const MAX_WEBHOOK_BYTES = 512 * 1024;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_CONNECTIONS = 10;
/** `last_received_at` is a hint for the console, not a log, so it is not written every time. */
const RECEIVED_EVERY_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type PlaneStub = {
  handle(workspaceId: string, request: PlaneRequest): Promise<PlaneResponse>;
  deliver(workspaceId: string, delivery: PlaneDelivery): Promise<PlaneIntake>;
  note(workspaceId: string, subjectId: string, message: string): Promise<void>;
  destroy(): Promise<void>;
};

export type HostedEnv = AuthEnv & {
  PAYLOAD_MASTER_KEY: string;
  /** "true" accepts provider webhooks. Anything else refuses them. */
  HOSTED_WEBHOOKS_ENABLED?: string;
};

type ConnectionRow = {
  id: string;
  workspace_id: string;
  provider: HostedProvider;
  encrypted_secret: string;
  nonce: string;
  enabled: number;
  created_at: string;
  last_received_at: string | null;
};

const planeFor = (env: { WORKSPACE_PLANE?: unknown }, workspaceId: string) =>
  (env.WORKSPACE_PLANE as { getByName(name: string): PlaneStub }).getByName(workspaceId);

/** Names the row a stored secret belongs to. See `encryptSecret`. */
const secretOwner = (connectionId: string) => `webhook-connection:${connectionId}`;

function json(status: number, body: unknown, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

const refuse = (status: number, error: string, code?: string): Response =>
  json(status, { error, ...(code ? { code } : {}) });

/** The body, or undefined once it is larger than `limit`. Never holds more than that. */
async function readLimited(request: Request, limit: number): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return undefined;
  if (!request.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) return undefined;
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const mediaType = (request: Request) =>
  request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();

type Rule = { route: RegExp; role: IdentityRole; recentCode?: true };

/** Every change the API accepts. A change that is not listed is refused. */
const CHANGES: Rule[] = [
  { route: /^POST \/events\/demo$/, role: "operator" },
  { route: /^POST \/agent-runs(\/[^/]+\/cancel)?$/, role: "operator" },
  { route: /^POST \/forge$/, role: "operator" },
  { route: /^POST \/actions\/[^/]+\/decision$/, role: "operator", recentCode: true },
  { route: /^POST \/forge\/[^/]+\/decision$/, role: "owner", recentCode: true },
  { route: /^PATCH \/workflows\/[^/]+\/(enabled|policy)$/, role: "owner", recentCode: true },
  { route: /^POST \/connections(\/[^/]+\/secret)?$/, role: "admin" },
  { route: /^DELETE \/connections\/[^/]+$/, role: "admin" },
];

/** `/api/v1/*`: the signed-in console. */
export async function handleHostedApi(
  request: Request,
  env: HostedEnv,
  url: URL,
): Promise<Response> {
  const path = url.pathname.slice("/api/v1".length);
  const reading = request.method === "GET";
  const rule = CHANGES.find(({ route }) => route.test(`${request.method} ${path}`));
  if (!reading) {
    if (!rule) return refuse(404, "Unknown route.");
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== url.origin && origin !== consoleOriginFor(env))
      return refuse(403, "Requests from this origin are not accepted.", "FORBIDDEN");
  }

  const caller = await authenticate(
    env,
    request,
    request.headers.get("x-eventforge-request-token") ?? undefined,
  );
  const membership = caller?.memberships[0];
  if (!caller || !membership) return refuse(401, "Sign in to continue.", "UNAUTHENTICATED");
  if (!roleAllows(membership.role, rule?.role ?? "viewer"))
    return refuse(403, `This needs the ${rule!.role} role.`, "FORBIDDEN");

  let body: Record<string, unknown> | undefined;
  if (!reading && request.method !== "DELETE") {
    const text = await readLimited(request, MAX_REQUEST_BYTES);
    if (text === undefined) return refuse(413, "The request is too large.");
    if (text) {
      if (mediaType(request) !== "application/json")
        return refuse(415, "Send the request as application/json.");
      body = parseObject(text);
      if (!body) return refuse(400, "Expected a JSON object.");
    }
  }

  if (rule?.recentCode) {
    const recent = await requireRecentMfa(env, caller);
    if (!recent.ok)
      return refuse(
        403,
        recent.code === "MFA_ENROLLMENT_REQUIRED"
          ? "Set up an authenticator app to continue."
          : "Enter a code from your authenticator app to continue.",
        recent.code,
      );
  }

  const { workspaceId } = membership;
  const actorName = caller.identity.normalizedEmail;
  if (path === "/connections")
    return reading
      ? json(
          200,
          (await connectionsOf(env, workspaceId)).map((row) => connectionView(row, env, url)),
        )
      : createConnection(env, url, workspaceId, actorName, body ?? {});
  const connectionId = path.startsWith("/connections/") ? path.split("/")[2]! : undefined;
  if (connectionId && !reading)
    return request.method === "DELETE"
      ? deleteConnection(env, workspaceId, actorName, connectionId)
      : setConnectionSecret(env, url, workspaceId, actorName, connectionId, body ?? {});
  if (path === "/connectors") return json(200, await connectorStates(env, workspaceId));

  const answer = await planeFor(env, workspaceId).handle(workspaceId, {
    method: request.method,
    path,
    query: Object.fromEntries(url.searchParams),
    ...(body ? { body } : {}),
    idempotencyKey: request.headers.get("idempotency-key") ?? undefined,
    actor: { id: caller.identity.id, name: actorName, role: membership.role },
  });
  return json(answer.status, answer.body, answer.headers);
}

async function connectionsOf(env: HostedEnv, workspaceId: string): Promise<ConnectionRow[]> {
  const { results } = await env.CONTROL_DB.prepare(
    "select * from webhook_connections where workspace_id = ? order by created_at desc, id",
  )
    .bind(workspaceId)
    .all<ConnectionRow>();
  return results ?? [];
}

function connectionView(
  row: Pick<ConnectionRow, "id" | "provider" | "enabled" | "created_at" | "last_received_at">,
  env: HostedEnv,
  url: URL,
) {
  const origin = env.ENVIRONMENT === "production" ? "https://hooks.eventforge.dev" : url.origin;
  return {
    id: row.id,
    provider: row.provider,
    url: `${origin}/webhooks/${row.provider}/${row.id}`,
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    ...(row.last_received_at ? { lastReceivedAt: row.last_received_at } : {}),
  };
}

async function connectorStates(env: HostedEnv, workspaceId: string) {
  const connected = new Set(
    (await connectionsOf(env, workspaceId)).filter((row) => row.enabled).map((row) => row.provider),
  );
  return HOSTED_PROVIDERS.map((provider) => ({
    provider,
    status: connected.has(provider) ? "configured" : "unconfigured",
    capabilities: ["receive_webhooks"],
  }));
}

async function createConnection(
  env: HostedEnv,
  url: URL,
  workspaceId: string,
  actorName: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const provider = HOSTED_PROVIDERS.find((name) => name === body.provider);
  if (!provider) return refuse(400, "provider must be github, linear or sentry.");
  const given = body.secret === undefined ? undefined : signingSecret(body.secret);
  if (body.secret !== undefined && !given) return refuse(400, SECRET_RULE);
  // Linear and Sentry make their own secret, and only once they know the address. Until
  // it is entered the connection is off and holds a random one that nobody has seen.
  const waiting = given === undefined && provider !== "github";
  const secret = given ?? bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

  const row = {
    id: crypto.randomUUID(),
    provider,
    enabled: waiting ? 0 : 1,
    created_at: new Date().toISOString(),
    last_received_at: null,
  };
  const stored = await encryptSecret(secret, env.PAYLOAD_MASTER_KEY, secretOwner(row.id));
  // The count and the insert are one statement, so two requests cannot both take the last place.
  const inserted = await env.CONTROL_DB.prepare(
    "insert into webhook_connections (id, workspace_id, provider, encrypted_secret, nonce, enabled, created_at) select ?, ?, ?, ?, ?, ?, ? where (select count(*) from webhook_connections where workspace_id = ?) < ?",
  )
    .bind(
      row.id,
      workspaceId,
      provider,
      stored.ciphertext,
      stored.nonce,
      row.enabled,
      row.created_at,
      workspaceId,
      MAX_CONNECTIONS,
    )
    .run();
  if (!inserted.meta.changes)
    return refuse(
      429,
      `A workspace can have ${MAX_CONNECTIONS} connections. Remove one first.`,
      "LIMIT_REACHED",
    );
  await note(env, workspaceId, row.id, `${actorName} added a ${provider} connection.`);
  return json(201, { ...connectionView(row, env, url), ...(waiting ? {} : { secret }) });
}

/** Sets or replaces the signing secret, which also turns the connection on. */
async function setConnectionSecret(
  env: HostedEnv,
  url: URL,
  workspaceId: string,
  actorName: string,
  id: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const secret = signingSecret(body.secret);
  if (!secret) return refuse(400, SECRET_RULE);
  const stored = await encryptSecret(secret, env.PAYLOAD_MASTER_KEY, secretOwner(id));
  const row = await env.CONTROL_DB.prepare(
    "update webhook_connections set encrypted_secret = ?, nonce = ?, enabled = 1 where id = ? and workspace_id = ? returning *",
  )
    .bind(stored.ciphertext, stored.nonce, id, workspaceId)
    .first<ConnectionRow>();
  if (!row) return refuse(404, "Connection not found.");
  await note(env, workspaceId, id, `${actorName} set the signing secret of a connection.`);
  return json(200, connectionView(row, env, url));
}

const SECRET_RULE = "The signing secret must have 16 to 256 characters.";

function signingSecret(value: unknown): string | undefined {
  const secret = typeof value === "string" ? value.trim() : "";
  return secret.length >= 16 && secret.length <= 256 ? secret : undefined;
}

async function deleteConnection(
  env: HostedEnv,
  workspaceId: string,
  actorName: string,
  id: string,
): Promise<Response> {
  const removed = await env.CONTROL_DB.prepare(
    "delete from webhook_connections where id = ? and workspace_id = ?",
  )
    .bind(id, workspaceId)
    .run();
  if (!removed.meta.changes) return refuse(404, "Connection not found.");
  await note(env, workspaceId, id, `${actorName} removed a connection.`);
  return json(200, { ok: true });
}

/** The change is already made, so a failed audit entry is reported and does not undo the answer. */
async function note(env: HostedEnv, workspaceId: string, subjectId: string, message: string) {
  try {
    await planeFor(env, workspaceId).note(workspaceId, subjectId, message);
  } catch {
    console.error(JSON.stringify({ event: "connection_audit_failed", subjectId }));
  }
}

export const webhooksEnabled = (env: { HOSTED_WEBHOOKS_ENABLED?: string }): boolean =>
  env.HOSTED_WEBHOOKS_ENABLED === "true";

/** `/webhooks/<provider>/<connection id>`, or undefined when the path is something else. */
export function webhookTarget(
  pathname: string,
): { provider: HostedProvider; connectionId: string } | undefined {
  const [, root, name, connectionId, ...rest] = pathname.split("/");
  const provider = HOSTED_PROVIDERS.find((candidate) => candidate === name);
  return root === "webhooks" && provider && connectionId && !rest.length && UUID.test(connectionId)
    ? { provider, connectionId }
    : undefined;
}

/** A delivery from a provider. It is stored before it is acknowledged. */
export async function receiveWebhook(
  request: Request,
  env: HostedEnv,
  target: { provider: HostedProvider; connectionId: string },
): Promise<Response> {
  const { provider, connectionId } = target;
  if (!webhooksEnabled(env)) return refuse(503, "Webhooks are not being accepted right now.");
  if (request.method !== "POST") return refuse(405, "Send a POST request.");
  const connection = await env.CONTROL_DB.prepare(
    "select * from webhook_connections where id = ? and provider = ? and enabled = 1",
  )
    .bind(connectionId, provider)
    .first<ConnectionRow>();
  if (!connection) return refuse(404, "Unknown connection.");
  if (mediaType(request) !== "application/json")
    return refuse(415, "Set the webhook's content type to application/json.");
  const rawBody = await readLimited(request, MAX_WEBHOOK_BYTES);
  if (rawBody === undefined) return refuse(413, "The delivery is larger than 512 KB.");
  const payload = parseObject(rawBody);
  if (!payload) return refuse(400, "Expected a JSON object.");

  const secret = await decryptSecret(
    { ciphertext: connection.encrypted_secret, nonce: connection.nonce },
    env.PAYLOAD_MASTER_KEY,
    secretOwner(connection.id),
  );
  const verification = providerAdapters[provider].verify({
    rawBody,
    payload,
    headers: Object.fromEntries(request.headers),
    secret,
  });
  if (!verification.verified)
    return refuse(401, verification.reason ?? "The signature is not valid.");

  await markReceived(env, connection);
  if (!isRelevantDelivery(provider, verification.topic, payload))
    return json(202, { accepted: false, reason: "No workflow uses this event." });
  const intake = await planeFor(env, connection.workspace_id).deliver(connection.workspace_id, {
    provider,
    payload,
    deliveryId: verification.deliveryId,
    topic: verification.topic,
    occurredAt: verification.occurredAt,
  });
  if (intake.outcome === "limit") return refuse(429, intake.error, "LIMIT_REACHED");
  return json(202, {
    accepted: true,
    duplicate: intake.outcome === "duplicate",
    eventId: intake.eventId,
  });
}

async function markReceived(env: HostedEnv, connection: ConnectionRow): Promise<void> {
  const now = Date.now();
  if (now - Date.parse(connection.last_received_at ?? "1970-01-01") < RECEIVED_EVERY_MS) return;
  await env.CONTROL_DB.prepare("update webhook_connections set last_received_at = ? where id = ?")
    .bind(new Date(now).toISOString(), connection.id)
    .run();
}

/** Deletes a workspace's data. Its connections go first, so nothing can be delivered meanwhile. */
export async function destroyWorkspace(
  env: { CONTROL_DB: D1Database; WORKSPACE_PLANE?: unknown },
  workspaceId: string,
): Promise<void> {
  await env.CONTROL_DB.prepare("delete from webhook_connections where workspace_id = ?")
    .bind(workspaceId)
    .run();
  await planeFor(env, workspaceId).destroy();
}
