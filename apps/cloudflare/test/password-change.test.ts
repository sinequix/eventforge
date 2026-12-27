import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAuth } from "../src/auth-routes.js";
import {
  clearedSessionCookie,
  hashToken,
  sessionCookieValue,
  signInWithPassword,
  type AuthEnv,
} from "../src/auth.js";
import { hashPassword, verifyPassword, type PasswordRecord } from "../src/passwords.js";
import { authorityObjectName } from "../src/session-authority.js";
import { authorityStorage } from "./session-storage.js";
import { sqliteD1 } from "./sqlite-d1.js";

const ANA = "11111111-1111-4111-8111-111111111111";
const BEN = "33333333-3333-4333-8333-333333333333";
const HERE = "22222222-2222-4222-8222-222222222222";
const ELSEWHERE = "44444444-4444-4444-8444-444444444444";
const BEN_HERE = "55555555-5555-4555-8555-555555555555";
const TOKEN = "ana-request-token";
const OLD = "the old passphrase";
const NEW = "a brand new passphrase";
const NOW = new Date("2026-06-01T12:00:00.000Z");
const MINUTE = 60_000;
const ago = (milliseconds: number) => new Date(NOW.getTime() - milliseconds).toISOString();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup({ password = true, signedInAt = ago(MINUTE) } = {}) {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const storages = new Map(
    [ANA, BEN].map((identity) => [authorityObjectName(identity), authorityStorage()]),
  );
  const authorities = new Map([...storages].map(([name, storage]) => [name, storage.open()]));
  for (const [identity, id, requestToken] of [
    [ANA, HERE, TOKEN],
    [ANA, ELSEWHERE, "elsewhere-token"],
    [BEN, BEN_HERE, "ben-token"],
  ] as const)
    await authorities.get(authorityObjectName(identity))!.create({
      id,
      requestToken,
      membershipVersion: 1,
      createdAt: signedInAt,
      lastUsedAt: signedInAt,
      userAgentLabel: "desktop",
      ipLabel: "AR",
    });

  const db = sqliteD1("control");
  const created = NOW.toISOString();
  const inAnHour = new Date(NOW.getTime() + 60 * MINUTE).toISOString();
  db.sqlite.exec(
    `insert into workspaces (id, name, created_at) values ('workspace-1', 'One', '${created}')`,
  );
  const record = await hashPassword(OLD);
  const links = { [ANA]: "a".repeat(64), [BEN]: "b".repeat(64) };
  for (const [identity, email] of [
    [ANA, "ana@example.com"],
    [BEN, "ben@example.com"],
  ] as const) {
    db.sqlite.exec(`
      insert into identities (id, normalized_email, verified_at, created_at)
        values ('${identity}', '${email}', '${created}', '${created}');
      insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at)
        values ('workspace-1', '${identity}', 'owner', '${created}', '${created}');
      insert into email_challenges (id, identity_id, token_hash, expires_at, created_at)
        values ('link-${identity}', '${identity}', '${await hashToken(links[identity])}',
          '${inAnHour}', '${created}');
    `);
    if (password || identity === BEN)
      db.sqlite
        .prepare(
          "insert into identity_passwords (identity_id, algorithm, iterations, salt, hash, updated_at, created_at) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          identity,
          record.algorithm,
          record.iterations,
          record.salt,
          record.hash,
          ago(MINUTE),
          ago(MINUTE),
        );
  }

  const env = {
    CONTROL_DB: db,
    IDENTITY_AUTHORITY: { getByName: (name: string) => authorities.get(name)! },
    ENVIRONMENT: "production",
  } as unknown as AuthEnv;
  const background: Promise<unknown>[] = [];

  function send(path: string, body: string, headers: Record<string, string> = {}) {
    const url = new URL(`https://api.eventforge.dev/api/auth/${path}`);
    return handleAuth(
      new Request(url, {
        method: "POST",
        headers: {
          cookie: `ef_session=${sessionCookieValue(ANA, HERE)}`,
          "x-eventforge-request-token": TOKEN,
          "content-type": "application/json",
          ...headers,
        },
        body,
      }),
      env,
      url,
      { waitUntil: (promise) => void background.push(promise) },
    );
  }
  async function change(body: unknown, headers?: Record<string, string>) {
    const response = await send("password", JSON.stringify(body), headers);
    const text = await response.text();
    const parsed = JSON.parse(text) as { code?: string; detail?: string };
    return { response, text, status: response.status, body: parsed };
  }
  const stored = (identity: string = ANA) =>
    db.sqlite.prepare("select * from identity_passwords where identity_id = ?").get(identity) as
      (PasswordRecord & { created_at: string }) | undefined;
  const sessions = (identity: string = ANA) =>
    storages
      .get(authorityObjectName(identity))!
      .sqlite.prepare("select id from sessions order by id")
      .all()
      .map((row) => row.id);
  const linkUsed = (identity: string = ANA) =>
    db.sqlite.prepare("select used_at from email_challenges where identity_id = ?").get(identity)!
      .used_at !== null;
  const attempts = () =>
    db.sqlite.prepare("select failed_count from identity_login_attempts").get()?.failed_count;
  const authority = authorities.get(authorityObjectName(ANA))!;
  const login = (secret: string) =>
    signInWithPassword(env, "ana@example.com", secret, {
      userAgentLabel: "test",
      ipLabel: "AR",
    });
  return {
    env,
    background,
    db,
    authority,
    links,
    send,
    change,
    stored,
    sessions,
    linkUsed,
    attempts,
    login,
  };
}

const change = { currentPassword: OLD, newPassword: NEW };

describe("changing a password", () => {
  it("closes a session that the old password opens while it is being replaced", async () => {
    const t = await setup();
    const create = t.authority.create.bind(t.authority);
    // The change lands after the old password was checked and before its session exists.
    vi.spyOn(t.authority, "create").mockImplementationOnce(async (session) => {
      expect((await t.change(change)).status).toBe(200);
      return create(session);
    });

    await expect(t.login(OLD)).resolves.toEqual({ ok: false, reason: "invalid_credentials" });
    expect(t.sessions()).toEqual([HERE]);
  });

  it("stores the new one, closes other sessions and cancels unused links", async () => {
    const t = await setup();

    const result = await t.change(change);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, otherSessionsClosed: true });
    await expect(verifyPassword(NEW, t.stored()!)).resolves.toBe(true);
    expect(t.stored()!.created_at).toBe(ago(MINUTE));
    expect(t.sessions()).toEqual([HERE]);
    expect(t.linkUsed()).toBe(true);
    const verify = await t.send("verify", JSON.stringify({ token: t.links[ANA] }));
    expect(verify.status).toBe(400);
  });

  it("leaves another member's password, links and sessions alone", async () => {
    const t = await setup();
    const before = t.stored(BEN);

    await t.change(change);

    expect(t.stored(BEN)).toEqual(before);
    expect(t.linkUsed(BEN)).toBe(false);
    expect(t.sessions(BEN)).toEqual([BEN_HERE]);
  });

  it.each([
    ["without the current password", { newPassword: NEW }, 400, "CURRENT_PASSWORD_REQUIRED"],
    [
      "with a wrong current password",
      { currentPassword: "not the passphrase", newPassword: NEW },
      403,
      "INVALID_CURRENT_PASSWORD",
    ],
  ])("is refused %s, even on a fresh session", async (_name, body, status, code) => {
    const t = await setup();
    const before = t.stored();

    const result = await t.change(body);

    expect(result.status).toBe(status);
    expect(result.body.code).toBe(code);
    expect(result.response.headers.get("set-cookie")).toBeNull();
    expect(t.stored()).toEqual(before);
    expect(t.sessions()).toHaveLength(2);
    expect(t.linkUsed()).toBe(false);
  });

  it("shares the sign-in lockout for wrong current passwords", async () => {
    const t = await setup();
    for (let attempt = 0; attempt < 8; attempt += 1)
      await t.change({ currentPassword: "not the passphrase", newPassword: NEW });

    const result = await t.change(change);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe("INVALID_CURRENT_PASSWORD");
    await expect(t.login(OLD)).resolves.toEqual({ ok: false, reason: "locked" });
  });

  it("is locked by failed sign-ins too", async () => {
    const t = await setup();
    for (let attempt = 0; attempt < 8; attempt += 1) await t.login("not the passphrase");

    expect((await t.change(change)).status).toBe(403);
  });

  it("clears the attempt count once the current password is right", async () => {
    const t = await setup();
    await t.change({ currentPassword: "not the passphrase", newPassword: NEW });
    expect(t.attempts()).toBe(1);

    await t.change(change);

    expect(t.attempts()).toBeUndefined();
  });

  it.each(["short", " ".repeat(12), "x".repeat(257)])(
    "refuses a weak new password without using an attempt (%#)",
    async (newPassword) => {
      const t = await setup();

      const result = await t.change({ currentPassword: OLD, newPassword });

      expect(result.status).toBe(400);
      expect(result.body.code).toBe("WEAK_PASSWORD");
      expect(t.attempts()).toBeUndefined();
    },
  );

  it("does not overwrite a password that changed while it was being checked", async () => {
    const t = await setup();
    const batch = t.db.batch.bind(t.db);
    vi.spyOn(t.db, "batch").mockImplementation((statements) => {
      t.db.sqlite.exec("update identity_passwords set hash = 'changed-meanwhile'");
      return batch(statements);
    });

    const result = await t.change(change);

    expect(result.status).toBe(409);
    expect(result.body.code).toBe("PASSWORD_CHANGED");
    expect(t.stored()!.hash).toBe("changed-meanwhile");
    expect(t.sessions()).toHaveLength(2);
  });

  it("changes nothing when the links cannot be cancelled", async () => {
    const t = await setup();
    const before = t.stored();
    t.db.sqlite.exec(
      "create trigger refuse before update on email_challenges begin select raise(abort, 'refused'); end",
    );

    await expect(t.change(change)).rejects.toThrow("refused");

    expect(t.stored()).toEqual(before);
    expect(t.sessions()).toHaveLength(2);
  });

  it("still succeeds, and says so, when other sessions cannot be closed", async () => {
    const t = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.authority, "revokeOthers").mockRejectedValue(new Error(NEW));

    const result = await t.change(change);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, otherSessionsClosed: false });
    await expect(verifyPassword(NEW, t.stored()!)).resolves.toBe(true);
    expect(t.linkUsed()).toBe(true);
    expect(log.mock.calls.join()).toContain("password_session_revocation_failed");
    expect(log.mock.calls.join()).not.toContain(NEW);
  });

  it("never echoes or logs a password or hash", async () => {
    const logs = (["log", "warn", "error", "info"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const t = await setup();
    const oldHash = t.stored()!.hash;

    const refused = await t.change({ currentPassword: "not the passphrase", newPassword: NEW });
    const accepted = await t.change(change);

    const seen = refused.text + accepted.text + logs.flatMap((spy) => spy.mock.calls).join();
    for (const secret of [OLD, NEW, "not the passphrase", oldHash, t.stored()!.hash])
      expect(seen).not.toContain(secret);
  });
});

describe("replacing a forgotten password", () => {
  const used = new Date(NOW.getTime() - MINUTE).toISOString();

  /** Signs ANA in with their emailed link and returns that session's headers. */
  async function byLink(t: Awaited<ReturnType<typeof setup>>, at = used) {
    const id = "66666666-6666-4666-8666-666666666666";
    t.db.sqlite.exec(`update email_challenges set id = '${id}' where identity_id = '${ANA}'`);
    t.db.sqlite.exec(`update identity_passwords set updated_at = '${ago(60 * MINUTE)}'`);
    vi.setSystemTime(new Date(at));
    const response = await t.send("verify", JSON.stringify({ token: t.links[ANA] }));
    vi.setSystemTime(NOW);
    const { requestToken } = (await response.json()) as { requestToken: string };
    return {
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
      "x-eventforge-request-token": requestToken,
    };
  }

  it("needs no current password just after an emailed link, and closes other sessions", async () => {
    const t = await setup();
    const headers = await byLink(t);

    const result = await t.change({ newPassword: NEW }, headers);

    expect(result.status).toBe(200);
    await expect(verifyPassword(NEW, t.stored()!)).resolves.toBe(true);
    expect(t.sessions()).toHaveLength(1);
  });

  it("works once per emailed link", async () => {
    const t = await setup();
    const headers = await byLink(t);
    expect((await t.change({ newPassword: NEW }, headers)).status).toBe(200);
    const stored = t.stored();

    const again = await t.change({ newPassword: `${NEW} again` }, headers);

    expect(again.body.code).toBe("CURRENT_PASSWORD_REQUIRED");
    expect(t.stored()).toEqual(stored);
  });

  it("needs the current password once that sign-in is ten minutes old", async () => {
    const t = await setup();
    const headers = await byLink(t, ago(10 * MINUTE));

    const result = await t.change({ newPassword: NEW }, headers);

    expect(result.body.code).toBe("CURRENT_PASSWORD_REQUIRED");
  });

  it("still checks a current password that is sent", async () => {
    const t = await setup();
    const headers = await byLink(t);

    const result = await t.change(
      { currentPassword: "not the passphrase", newPassword: NEW },
      headers,
    );

    expect(result.body.code).toBe("INVALID_CURRENT_PASSWORD");
  });

  it("is not opened by a password session that shares a link's time of use", async () => {
    const t = await setup();
    // HERE is not a link session; a link stamped with its creation time changes nothing.
    t.db.sqlite.exec(
      `update email_challenges set used_at = '${used}' where identity_id = '${ANA}'`,
    );

    const result = await t.change({ newPassword: NEW });

    expect(result.body.code).toBe("CURRENT_PASSWORD_REQUIRED");
  });
});

describe("the password change notice", () => {
  const mail = (t: Awaited<ReturnType<typeof setup>>, setting?: string) => {
    const send = vi.fn(async (_message: { text: string; html: string }) => undefined);
    Object.assign(t.env, { EMAIL: { send }, SECURITY_NOTIFICATION_EMAILS: setting });
    return send;
  };

  it.each([undefined, "", "1", "TRUE", "false"])(
    "is not sent with the setting %j",
    async (value) => {
      const t = await setup();
      const send = mail(t, value);

      await t.change(change);
      await Promise.all(t.background);

      expect(send).not.toHaveBeenCalled();
    },
  );

  it("carries no link or code when the setting is on", async () => {
    const t = await setup();
    const send = mail(t, "true");

    await t.change(change);
    await Promise.all(t.background);

    expect(send).toHaveBeenCalledOnce();
    const { text, html } = send.mock.calls[0]![0];
    expect(text + html).not.toMatch(/https?:|href|token|[a-f0-9]{32}/);
  });

  it("never fails the change", async () => {
    const t = await setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mail(t, "true").mockRejectedValue(new Error("mail down"));

    const result = await t.change(change);

    expect(result.status).toBe(200);
    await expect(Promise.all(t.background)).resolves.toBeDefined();
  });
});

describe("setting a first password", () => {
  it("is allowed just after signing in", async () => {
    const t = await setup({ password: false, signedInAt: ago(10 * MINUTE - 1_000) });

    const result = await t.change({ newPassword: NEW });

    expect(result.status).toBe(200);
    await expect(verifyPassword(NEW, t.stored()!)).resolves.toBe(true);
    expect(t.sessions()).toEqual([HERE]);
    expect(t.linkUsed()).toBe(true);
  });

  it("needs a new sign-in once the session is ten minutes old", async () => {
    const t = await setup({ password: false, signedInAt: ago(10 * MINUTE) });

    const result = await t.change({ newPassword: NEW });

    expect(result.status).toBe(403);
    expect(result.body.code).toBe("RECENT_SIGN_IN_REQUIRED");
    expect(t.stored()).toBeUndefined();
    expect(t.sessions()).toHaveLength(2);
  });
});

describe("the password route's request checks", () => {
  it.each([null, [], "text", {}, { newPassword: 1 }, { newPassword: NEW, currentPassword: 1 }])(
    "answers 400 to the body %j",
    async (body) => {
      const t = await setup();

      const result = await t.change(body);

      expect(result.status).toBe(400);
      expect(result.body.code).toBe("INVALID_BODY");
    },
  );

  it.each([
    ["without a session", { cookie: "" }, 401],
    ["with a wrong request token", { "x-eventforge-request-token": "guess" }, 401],
    ["from a foreign origin", { origin: "https://attacker.example" }, 403],
    ["without a JSON content type", { "content-type": "text/plain" }, 415],
  ])("refuses a request %s", async (_name, headers, status) => {
    const t = await setup();
    const before = t.stored();

    const result = await t.change(change, headers);

    expect(result.status).toBe(status);
    if (status === 401)
      expect(result.response.headers.get("set-cookie")).toBe(clearedSessionCookie);
    expect(t.stored()).toEqual(before);
  });
});
