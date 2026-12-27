import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAuth } from "../src/auth-routes.js";
import { clearedSessionCookie, sessionCookieValue, type AuthEnv } from "../src/auth.js";
import { authorityObjectName, sessionHandle } from "../src/session-authority.js";
import { authorityStorage } from "./session-storage.js";
import { sqliteD1 } from "./sqlite-d1.js";

const ANA = "11111111-1111-4111-8111-111111111111";
const BEN = "33333333-3333-4333-8333-333333333333";
const ANA_HERE = "22222222-2222-4222-8222-222222222222";
const ANA_PHONE = "44444444-4444-4444-8444-444444444444";
const BEN_HERE = "55555555-5555-4555-8555-555555555555";
const ANA_TOKEN = "ana-request-token";
const NOW = new Date("2026-06-01T12:00:00.000Z");
const TTL_MS = 12 * 60 * 60_000;
const ago = (milliseconds: number) => new Date(NOW.getTime() - milliseconds).toISOString();

afterEach(() => vi.useRealTimers());

/** Two members of one workspace, each with their own session authority. */
async function setup() {
  vi.useFakeTimers({ now: NOW });
  const storages = new Map(
    [ANA, BEN].map((identity) => [authorityObjectName(identity), authorityStorage()]),
  );
  const authorities = new Map([...storages].map(([name, storage]) => [name, storage.open()]));

  async function open(
    identity: string,
    id: string,
    { token = ANA_TOKEN, createdAt = ago(60_000), device = "desktop", version = 1 } = {},
  ) {
    await authorities.get(authorityObjectName(identity))!.create({
      id,
      requestToken: token,
      membershipVersion: version,
      createdAt,
      lastUsedAt: createdAt,
      userAgentLabel: device,
      ipLabel: "AR",
    });
  }
  await open(ANA, ANA_HERE);
  await open(ANA, ANA_PHONE, { token: "phone-token", createdAt: ago(3_600_000), device: "mobile" });
  await open(BEN, BEN_HERE, { token: "ben-token", device: "mobile" });

  const db = sqliteD1("control");
  const created = NOW.toISOString();
  db.sqlite.exec(
    `insert into workspaces (id, name, created_at) values ('workspace-1', 'One', '${created}')`,
  );
  for (const [identity, email] of [
    [ANA, "ana@example.com"],
    [BEN, "ben@example.com"],
  ])
    db.sqlite.exec(`
      insert into identities (id, normalized_email, verified_at, created_at)
        values ('${identity}', '${email}', '${created}', '${created}');
      insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at)
        values ('workspace-1', '${identity}', 'owner', '${created}', '${created}');
    `);

  const env = {
    CONTROL_DB: db,
    IDENTITY_AUTHORITY: { getByName: (name: string) => authorities.get(name)! },
    ENVIRONMENT: "production",
  } as unknown as AuthEnv;

  function call(
    route: "sessions" | "sessions/revoke-all" | "sessions/revoke",
    {
      identity = ANA,
      token = ANA_TOKEN,
      headers = {} as Record<string, string>,
      body = undefined as unknown,
    } = {},
  ) {
    const post = route !== "sessions";
    const url = new URL(`https://api.eventforge.dev/api/auth/${route}`);
    return handleAuth(
      new Request(url, {
        method: post ? "POST" : "GET",
        headers: {
          cookie: `ef_session=${sessionCookieValue(identity, ANA_HERE)}`,
          "x-eventforge-request-token": token,
          ...(post ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      url,
      { waitUntil: () => {} },
    );
  }
  const ids = (identity: string) =>
    storages
      .get(authorityObjectName(identity))!
      .sqlite.prepare("select id from sessions order by id")
      .all()
      .map((row) => row.id);
  return { call, open, ids };
}

describe("GET /api/auth/sessions", () => {
  it("lists the caller's own sessions without anything usable as a credential", async () => {
    const { call } = await setup();

    const response = await call("sessions");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      sessions: [
        {
          handle: await sessionHandle(ANA_HERE),
          current: true,
          createdAt: ago(60_000),
          lastUsedAt: ago(0),
          device: "desktop",
        },
        {
          handle: await sessionHandle(ANA_PHONE),
          current: false,
          createdAt: ago(3_600_000),
          lastUsedAt: ago(3_600_000),
          device: "mobile",
        },
      ],
    });
    for (const secret of [ANA_HERE, ANA_PHONE, BEN_HERE, "token", "request"])
      expect(text).not.toContain(secret);
  });

  it("leaves out sessions that can no longer be used", async () => {
    const { call, open } = await setup();
    await open(ANA, "66666666-6666-4666-8666-666666666666", { createdAt: ago(TTL_MS) });
    await open(ANA, "77777777-7777-4777-8777-777777777777", { createdAt: "unknown" });
    await open(ANA, "88888888-8888-4888-8888-888888888888", { version: 2 });

    const { sessions } = (await (await call("sessions")).json()) as { sessions: unknown[] };

    expect(sessions).toHaveLength(2);
  });
});

describe("POST /api/auth/sessions/revoke-all", () => {
  it("closes the caller's other sessions and nobody else's", async () => {
    const { call, ids } = await setup();

    const response = await call("sessions/revoke-all");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, revoked: 1 });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(ids(ANA)).toEqual([ANA_HERE]);
    expect(ids(BEN)).toEqual([BEN_HERE]);
    expect((await call("sessions")).status).toBe(200);
  });

  it.each([
    ["from a foreign origin", { origin: "https://attacker.example" }, 403],
    ["without a JSON content type", { "content-type": "text/plain" }, 415],
  ])("is refused %s", async (_name, headers, status) => {
    const { call, ids } = await setup();

    const response = await call("sessions/revoke-all", { headers });

    expect(response.status).toBe(status);
    expect(ids(ANA)).toHaveLength(2);
  });
});

describe("POST /api/auth/sessions/revoke", () => {
  const revoke = async (id: string) => ({ body: { handle: await sessionHandle(id) } });

  it("closes the named session only, and keeps the cookie", async () => {
    const { call, ids } = await setup();

    const response = await call("sessions/revoke", await revoke(ANA_PHONE));

    expect(await response.json()).toEqual({ ok: true, revoked: 1, current: false });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(ids(ANA)).toEqual([ANA_HERE]);
  });

  it("signs out when the named session is the one in use", async () => {
    const { call } = await setup();

    const response = await call("sessions/revoke", await revoke(ANA_HERE));

    expect(await response.json()).toEqual({ ok: true, revoked: 1, current: true });
    expect(response.headers.get("set-cookie")).toBe(clearedSessionCookie);
  });

  it("cannot reach another member's session", async () => {
    const { call, ids } = await setup();

    const response = await call("sessions/revoke", await revoke(BEN_HERE));

    expect(await response.json()).toEqual({ ok: true, revoked: 0, current: false });
    expect(ids(BEN)).toEqual([BEN_HERE]);
  });

  it.each([
    ["a session id", { body: { handle: ANA_PHONE } }, 400],
    ["no handle", { body: {} }, 400],
    ["a foreign origin", { headers: { origin: "https://attacker.example" } }, 403],
    ["no JSON content type", { headers: { "content-type": "text/plain" } }, 415],
    ["a wrong request token", { token: "guess" }, 401],
  ])("is refused with %s", async (_name, options, status) => {
    const { call, ids } = await setup();

    const response = await call("sessions/revoke", options);

    expect(response.status).toBe(status);
    expect(ids(ANA)).toHaveLength(2);
  });
});

describe.each(["sessions", "sessions/revoke-all"] as const)("/api/auth/%s", (route) => {
  it.each([
    ["another member's identity in the cookie", { identity: BEN }],
    ["a wrong request token", { token: "guess" }],
    ["no request token", { token: "" }],
  ])("is unauthenticated with %s", async (_name, options) => {
    const { call, ids } = await setup();

    const response = await call(route, options);

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBe(clearedSessionCookie);
    expect(ids(ANA)).toHaveLength(2);
    expect(ids(BEN)).toHaveLength(1);
  });
});
