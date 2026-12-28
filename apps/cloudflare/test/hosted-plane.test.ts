import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  destroyWorkspace,
  handleHostedApi,
  receiveWebhook,
  webhookTarget,
  type HostedEnv,
} from "../src/hosted-plane.js";
import { WORKSPACE, failedCheck, planeHarness } from "./plane-storage.js";

const session = vi.hoisted(() => ({
  role: "owner" as string | undefined,
  code: undefined as string | undefined,
}));
vi.mock("../src/auth.js", async (original) => ({
  ...(await original<typeof import("../src/auth.js")>()),
  authenticate: async () =>
    session.role
      ? {
          identity: { id: "id-1", normalizedEmail: "ada@example.com" },
          session: { id: "s-1" },
          memberships: [{ workspaceId: "ws-one", role: session.role, version: 1 }],
        }
      : undefined,
}));
vi.mock("../src/mfa.js", () => ({
  requireRecentMfa: async () => (session.code ? { ok: false, code: session.code } : { ok: true }),
}));

const API = "https://api.eventforge.dev";
const NOW = "2026-12-27T00:00:00.000Z";

async function service(overrides: Partial<HostedEnv> = {}) {
  const harness = planeHarness();
  const plane = await harness.open();
  for (const id of [WORKSPACE, "ws-two"])
    harness.d1.sqlite
      .prepare("insert into workspaces (id, name, created_at) values (?, ?, ?)")
      .run(id, id, NOW);
  const env = {
    CONTROL_DB: harness.d1,
    WORKSPACE_PLANE: { getByName: () => plane },
    PAYLOAD_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
    ENVIRONMENT: "production",
    HOSTED_WEBHOOKS_ENABLED: "true",
    ...overrides,
  } as unknown as HostedEnv;
  const api = async (route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const [method, path] = route.split(" ") as [string, string];
    const url = new URL(`${API}/api/v1${path}`);
    const response = await handleHostedApi(
      new Request(url, {
        method,
        headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      url,
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const connect = async () =>
    (await api("POST /connections", { provider: "github" })).body as {
      id: string;
      url: string;
      secret: string;
    };
  return { ...harness, plane, env, api, connect };
}

const sign = (body: string, secret: string) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

async function send(
  env: HostedEnv,
  connection: { id: string; secret: string },
  payload: unknown,
  headers: Record<string, string> = {},
) {
  const body = JSON.stringify(payload);
  const response = await receiveWebhook(
    new Request(`https://hooks.eventforge.dev/webhooks/github/${connection.id}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "check_run",
        "x-github-delivery": "d-1",
        "x-hub-signature-256": sign(body, connection.secret),
        ...headers,
      },
      body,
    }),
    env,
    { provider: "github", connectionId: connection.id },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

beforeEach(() => {
  session.role = "owner";
  session.code = undefined;
});

describe("access", () => {
  it("needs a session", async () => {
    session.role = undefined;
    const { api } = await service();
    expect(await api("GET /events")).toMatchObject({
      status: 401,
      body: { code: "UNAUTHENTICATED" },
    });
  });

  it.each([
    ["viewer", "POST /events/demo"],
    ["viewer", "POST /agent-runs"],
    ["viewer", "POST /actions/a/decision"],
    ["operator", "POST /connections"],
    ["operator", "POST /connections/a/secret"],
    ["operator", "DELETE /connections/a"],
    ["admin", "PATCH /workflows/a/policy"],
    ["admin", "PATCH /workflows/a/enabled"],
    ["admin", "POST /forge/a/decision"],
  ])("refuses a %s: %s", async (role, route) => {
    session.role = role;
    const { api } = await service();
    expect(await api(route)).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
  });

  it.each(["POST /actions/a/decision", "POST /forge/a/decision", "PATCH /workflows/a/policy"])(
    "asks for a recent code: %s",
    async (route) => {
      session.code = "MFA_REQUIRED";
      const { api } = await service();
      expect(await api(route, {})).toMatchObject({ status: 403, body: { code: "MFA_REQUIRED" } });
    },
  );

  it("refuses changes from another origin, unlisted changes and other body types", async () => {
    const { api } = await service();
    const foreign = { origin: "https://evil.example" };
    expect((await api("POST /events/demo", {}, foreign)).status).toBe(403);
    expect((await api("POST /events", {})).status).toBe(404);
    expect((await api("DELETE /events/a")).status).toBe(404);
    expect((await api("POST /forge", {}, { "content-type": "text/plain" })).status).toBe(415);
    expect((await api("POST /forge", { prompt: "x".repeat(70_000) })).status).toBe(413);
  });
});

describe("connections", () => {
  it("shows a secret once and stores it encrypted", async () => {
    const { api, connect, d1 } = await service();
    const created = await connect();
    expect(created.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(created.url).toBe(`https://hooks.eventforge.dev/webhooks/github/${created.id}`);
    const listed = JSON.stringify((await api("GET /connections")).body);
    const stored = JSON.stringify(d1.sqlite.prepare("select * from webhook_connections").all());
    expect(listed).toContain(created.id);
    expect(listed + stored).not.toContain(created.secret);
    expect((await api("GET /connectors")).body).toContainEqual(
      expect.objectContaining({ provider: "github", status: "configured" }),
    );
  });

  it("keeps Linear and Sentry off until their own secret is entered", async () => {
    const { api, d1 } = await service();
    expect((await api("POST /connections", { provider: "linear", secret: "short" })).status).toBe(
      400,
    );
    const { body: waiting } = await api("POST /connections", { provider: "linear" });
    expect(waiting).toMatchObject({ enabled: false, url: expect.any(String) });
    expect(waiting).not.toHaveProperty("secret");
    const route = `POST /connections/${String(waiting.id)}/secret`;
    expect((await api(route, { secret: "short" })).status).toBe(400);
    const { status, body } = await api(route, { secret: "s".repeat(32) });
    expect([status, body.enabled]).toEqual([200, true]);
    expect(JSON.stringify(body)).not.toContain("s".repeat(32));

    d1.sqlite.prepare("update webhook_connections set workspace_id = 'ws-two'").run();
    expect((await api(route, { secret: "t".repeat(32) })).status).toBe(404);
  });

  it("stops at ten", async () => {
    const { api, connect } = await service();
    for (let i = 0; i < 10; i += 1) await connect();
    expect((await api("POST /connections", { provider: "github" })).status).toBe(429);
  });

  it("does not remove another workspace's connection", async () => {
    const { api, connect, d1 } = await service();
    const { id } = await connect();
    d1.sqlite.prepare("update webhook_connections set workspace_id = 'ws-two'").run();
    expect((await api(`DELETE /connections/${id}`)).status).toBe(404);
    expect(d1.sqlite.prepare("select id from webhook_connections").all()).toHaveLength(1);
  });
});

describe("webhooks", () => {
  it("stores a signed delivery before it answers, and shows it in the console", async () => {
    const { env, connect, api } = await service();
    const connection = await connect();
    const { payload } = failedCheck();
    expect(await send(env, connection, payload)).toMatchObject({
      status: 202,
      body: { accepted: true, duplicate: false },
    });
    expect(await send(env, connection, payload, { "x-github-delivery": "d-2" })).toMatchObject({
      body: { duplicate: true },
    });
    expect((await api("GET /events")).body).toMatchObject([
      { signatureStatus: "verified", repository: "acme/app" },
    ]);
    expect((await api("GET /connections")).body).toMatchObject([
      { lastReceivedAt: expect.any(String) },
    ]);
  });

  it("refuses a wrong signature, body type, size and connection", async () => {
    const { env, connect, api } = await service();
    const connection = await connect();
    const other = await connect();
    const { payload } = failedCheck();
    expect((await send(env, { ...connection, secret: other.secret }, payload)).status).toBe(401);
    expect(
      (
        await send(env, connection, payload, {
          "content-type": "application/x-www-form-urlencoded",
        })
      ).status,
    ).toBe(415);
    expect((await send(env, connection, { text: "x".repeat(600_000) })).status).toBe(413);
    expect((await send(env, { ...connection, id: crypto.randomUUID() }, payload)).status).toBe(404);
    expect((await api("GET /events")).body).toEqual([]);
  });

  it("acknowledges deliveries that no workflow uses without storing them", async () => {
    const { env, connect, api } = await service();
    const connection = await connect();
    expect(
      await send(env, connection, { action: "created" }, { "x-github-event": "star" }),
    ).toMatchObject({ status: 202, body: { accepted: false } });
    expect((await api("GET /events")).body).toEqual([]);
  });

  it("can be switched off", async () => {
    const { env, connect } = await service({ HOSTED_WEBHOOKS_ENABLED: "false" });
    expect((await send(env, await connect(), {})).status).toBe(503);
  });

  it("takes only its own paths", () => {
    const id = "3f0c1c7e-0000-4000-8000-000000000001";
    expect(webhookTarget(`/webhooks/github/${id}`)).toEqual({
      provider: "github",
      connectionId: id,
    });
    for (const path of ["/webhooks/canary", `/webhooks/other/${id}`, `/webhooks/github/${id}/x`])
      expect(webhookTarget(path)).toBeUndefined();
  });
});

it("deletes a workspace's connections and data, and no other's", async () => {
  const { env, connect, d1, plane } = await service();
  const kept = await connect();
  d1.sqlite.prepare("update webhook_connections set workspace_id = 'ws-two'").run();
  await connect();
  await destroyWorkspace(env, WORKSPACE);
  expect(d1.sqlite.prepare("select id from webhook_connections").all()).toEqual([{ id: kept.id }]);
  await expect(plane.deliver(WORKSPACE, failedCheck())).rejects.toThrow("deleted");
});
