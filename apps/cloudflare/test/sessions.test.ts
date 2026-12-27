import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAuth } from "../src/auth-routes.js";
import { clearedSessionCookie, sessionCookieValue, type AuthEnv } from "../src/auth.js";
import { authorityStorage } from "./session-storage.js";
import { sqliteD1 } from "./sqlite-d1.js";

const IDENTITY = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const TOKEN = "request-token";
const NOW = new Date("2026-06-01T12:00:00.000Z");
const TTL_MS = 12 * 60 * 60_000;

afterEach(() => vi.useRealTimers());

async function setup(createdAt = NOW.toISOString()) {
  vi.useFakeTimers({ now: NOW });
  const storage = authorityStorage();
  const authority = storage.open();
  await authority.create({
    id: SESSION,
    requestToken: TOKEN,
    membershipVersion: 1,
    createdAt,
    lastUsedAt: createdAt,
    userAgentLabel: "test",
    ipLabel: "test",
  });
  const db = sqliteD1("control");
  const created = NOW.toISOString();
  db.sqlite.exec(`
    insert into identities (id, normalized_email, verified_at, created_at)
      values ('${IDENTITY}', 'owner@example.com', '${created}', '${created}');
    insert into workspaces (id, name, created_at) values ('workspace-1', 'One', '${created}');
    insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at)
      values ('workspace-1', '${IDENTITY}', 'owner', '${created}', '${created}');
  `);
  const env = {
    CONTROL_DB: db,
    IDENTITY_AUTHORITY: { getByName: () => authority },
    ENVIRONMENT: "production",
  } as unknown as AuthEnv;
  const call = (route: "session" | "logout") => {
    const url = new URL(`https://api.eventforge.dev/api/auth/${route}`);
    return handleAuth(
      new Request(url, {
        method: route === "session" ? "GET" : "POST",
        headers: {
          cookie: `ef_session=${sessionCookieValue(IDENTITY, SESSION)}`,
          "x-eventforge-request-token": TOKEN,
        },
      }),
      env,
      url,
      { waitUntil: () => {} },
    );
  };
  const rows = () => storage.sqlite.prepare("select id from sessions").all().length;
  return { storage, authority, call, rows };
}

describe("a session that no longer exists", () => {
  it("is a normal negative result, not an error", async () => {
    const { authority } = await setup();
    await authority.revoke(SESSION);

    await expect(authority.validate(SESSION, TOKEN, 1)).resolves.toEqual({
      ok: false,
      reason: "unknown",
    });
  });

  it.each([
    ["session", 401],
    ["logout", 200],
  ] as const)("answers /%s with %i and clears the cookie", async (route, status) => {
    const { authority, call } = await setup();
    await authority.revoke(SESSION);
    const response = await call(route);

    expect(response.status).toBe(status);
    expect(response.headers.get("set-cookie")).toBe(clearedSessionCookie);
  });
});

describe("server-side session expiry", () => {
  const ago = (milliseconds: number) => new Date(NOW.getTime() - milliseconds).toISOString();

  it.each([
    ["at the lifetime", ago(TTL_MS)],
    ["past the lifetime", ago(TTL_MS + 60_000)],
    ["with an unreadable creation time", "unknown"],
  ])("rejects and deletes a session %s", async (_name, createdAt) => {
    const { authority, rows } = await setup(createdAt);

    await expect(authority.validate(SESSION, TOKEN, 1)).resolves.toMatchObject({ ok: false });
    expect(rows()).toBe(0);
  });

  it("accepts a session just inside the lifetime without extending it", async () => {
    const { authority } = await setup(ago(TTL_MS - 1_000));

    await expect(authority.validate(SESSION, TOKEN, 1)).resolves.toMatchObject({ ok: true });
    vi.setSystemTime(new Date(NOW.getTime() + 1_000));
    await expect(authority.validate(SESSION, TOKEN, 1)).resolves.toMatchObject({ ok: false });
  });

  it("keeps an existing authority ready, with its live sessions", async () => {
    const { storage } = await setup();

    await expect(storage.open().validate(SESSION, TOKEN, 1)).resolves.toMatchObject({ ok: true });
  });
});
