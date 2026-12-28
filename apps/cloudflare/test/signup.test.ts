import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAILY_LINKS } from "../src/auth.js";
import { handleAuth } from "../src/auth-routes.js";
import { ANA, EMAIL, accountEnv } from "./account-env.js";

vi.mock("../src/hosted-plane.js", () => ({ destroyWorkspace: vi.fn() }));

const NEW = "new@example.com";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

function setup(overrides: Parameters<typeof accountEnv>[0] = {}) {
  const app = accountEnv(overrides);
  const signup = (email = NEW, ip = "203.0.113.1", extra: Record<string, unknown> = {}) =>
    app.call("POST", "signup", {
      body: { email, turnstileToken: "token", acceptTerms: true, ...extra },
      headers: { "cf-connecting-ip": ip },
    });
  const verify = (token = app.mailedToken()) => app.call("POST", "verify", { body: { token } });
  return { ...app, signup, verify };
}

describe("a password reset request", () => {
  it("mails a link that opens the new-password form, and answers unknown addresses alike", async () => {
    const { call, identity, sent } = setup();
    identity(ANA, EMAIL);
    const ask = (email: string) => call("POST", "request", { body: { email, purpose: "reset" } });

    const known = await ask(EMAIL);
    expect(await ask("nobody@example.com")).toEqual(known);
    expect(known).toMatchObject({ status: 202, body: { accepted: true } });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: EMAIL, subject: "Reset your EventForge password" });
    expect(sent[0]!.text).toMatch(/\/console\?token=[a-f0-9]{64}&reset=1\n/);
  });
});

describe("sign-up", () => {
  it.each([undefined, "false", "TRUE", "1"])("is closed when set to %s", async (value) => {
    const { signup, count, call } = setup({ SIGNUP_ENABLED: value });
    // Closed comes before anything about the body.
    const answer = await call("POST", "signup", { body: {} });

    expect([answer.status, answer.body.code]).toEqual([403, "SIGNUP_CLOSED"]);
    expect((await signup()).status).toBe(403);
    expect((await call("GET", "config")).body.signupEnabled).toBe(false);
    expect(count("identities")).toBe(0);
    expect(count("signup_attempts")).toBe(0);
  });

  it("checks the body, the terms and the captcha in turn", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ success: false }));
    const { signup, call, count } = setup({
      AUTH_CAPTCHA_DISABLED: "false",
      TURNSTILE_SECRET: "secret",
    });
    const code = async (answer: ReturnType<typeof call>) => (await answer).body.code;

    expect(await code(call("POST", "signup", { body: {} }))).toBe("INVALID_BODY");
    expect(await code(signup("not-an-address"))).toBe("INVALID_BODY");
    expect(await code(signup(NEW, undefined, { acceptTerms: "true" }))).toBe("TERMS_REQUIRED");
    expect(await code(signup())).toBe("CAPTCHA_REQUIRED");
    expect(count("signup_attempts")).toBe(0);
    expect((await call("GET", "config")).body.signupEnabled).toBe(true);
  });

  it("answers the same for new, known and closed addresses", async () => {
    const { signup, identity, db, sent, count } = setup();
    identity(ANA, EMAIL);
    identity("closed-id", "closed@example.com");
    db.sqlite.exec("update identities set closed_at = verified_at where id = 'closed-id'");
    const fresh = await signup(NEW);
    const known = await signup(EMAIL);
    const closed = await signup("closed@example.com");

    expect(fresh).toEqual({ ...fresh, status: 202, body: { accepted: true } });
    expect(known).toEqual(fresh);
    expect(closed).toEqual(fresh);
    expect(sent.map((mail) => mail.to)).toEqual([NEW, EMAIL]);
    expect(count("identities")).toBe(3);
    // Only the identity made here can earn a workspace.
    expect(count("identity_signups")).toBe(1);
  });

  it("answers without waiting for the mail", async () => {
    const { env } = setup({ EMAIL: { send: () => new Promise(() => {}) } });
    const url = new URL("https://api.eventforge.dev/api/auth/signup");
    const request = new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: NEW, acceptTerms: true }),
    });
    const answer = await handleAuth(request, env, url, { waitUntil: () => {} });

    expect(answer.status).toBe(202);
  });

  it("sends an unconfirmed sign-up a new link, within the per-address limit", async () => {
    const { signup, sent, count } = setup();
    for (let request = 0; request < 4; request += 1) await signup();

    expect(sent).toHaveLength(3);
    expect(count("identities")).toBe(1);
    expect(count("identity_signups")).toBe(1);
  });

  it("limits the links one address gets in a day", async () => {
    const app = setup();
    await app.signup();
    for (let request = 0; request < DAILY_LINKS + 5; request += 1) {
      // As if each earlier link had expired, which frees the short-term limit.
      app.db.sqlite.exec("update email_challenges set expires_at = '2020-01-01'");
      await app.call("POST", "request", { body: { email: NEW } });
    }
    expect(app.sent).toHaveLength(DAILY_LINKS);
  });

  it("keeps half of the day's mail for accounts older than a week", async () => {
    const app = setup({ MAIL_DAILY_LIMIT: "2" });
    await app.signup("one@example.com");
    await app.signup("two@example.com");
    expect(app.sent.map(({ to }) => to)).toEqual(["one@example.com"]);

    app.identity(ANA, EMAIL);
    app.db.sqlite.exec(`update identities set created_at = '2020-01-01' where id = '${ANA}'`);
    await app.call("POST", "request", { body: { email: EMAIL } });
    expect(app.sent.at(-1)?.to).toBe(EMAIL);
  });

  it("limits each client to five an hour, counting known addresses", async () => {
    const { signup, identity, count } = setup();
    identity(ANA, EMAIL);
    const answers = await Promise.all(Array.from({ length: 8 }, () => signup(EMAIL)));

    expect(answers.filter((answer) => answer.status === 202)).toHaveLength(5);
    expect(answers.filter((answer) => answer.body.code === "RATE_LIMITED")).toHaveLength(3);
    expect(count("signup_attempts")).toBe(5);
    expect((await signup(NEW, "198.51.100.7")).status).toBe(202);
  });

  it.each([
    ["2", 2],
    ["0", 0],
    ["2OO", 0],
  ])("holds the daily limit %s over all clients", async (limit, allowed) => {
    const { signup, count } = setup({ SIGNUP_DAILY_LIMIT: limit });
    const answers = await Promise.all(
      Array.from({ length: 4 }, (_, i) => signup(`user${i}@example.com`, `192.0.2.${i}`)),
    );

    expect(answers.filter((answer) => answer.status === 202)).toHaveLength(allowed);
    expect(count("identities")).toBe(allowed);
  });

  it("keeps no client address", async () => {
    const { signup, rows } = setup();
    await signup();

    expect(JSON.stringify(rows("select * from signup_attempts"))).not.toContain("203.0.113.1");
    expect(JSON.stringify(rows("select * from identity_signups"))).not.toContain("203.0.113.1");
  });
});

describe("first confirmed sign-up link", () => {
  it("creates one workspace and its owner", async () => {
    const { signup, verify, rows, count } = setup();
    await signup();
    const answer = await verify();

    expect(answer.status).toBe(200);
    expect(rows("select name from workspaces")).toEqual([{ name: "My workspace" }]);
    expect(rows("select role from workspace_memberships")).toEqual([{ role: "owner" }]);
    await signup();
    expect((await verify()).status).toBe(200);
    expect(count("workspaces")).toBe(1);
  });

  it("creates one workspace when two links are confirmed together", async () => {
    const { signup, verify, sent, count } = setup();
    await signup();
    await signup();
    const tokens = sent.map((mail) => /token=([a-f0-9]{64})/.exec(mail.text)![1]!);
    const answers = await Promise.all(tokens.map((token) => verify(token)));

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(count("workspaces")).toBe(1);
    expect(count("workspace_memberships")).toBe(1);
  });

  it("does not bring a workspace back after the membership was removed", async () => {
    const { signup, verify, db, count } = setup();
    await signup();
    await verify();
    db.sqlite.exec("delete from workspace_memberships");
    await signup();
    const answer = await verify();

    expect([answer.status, answer.body.code]).toEqual([403, "NO_MEMBERSHIP"]);
    expect(count("workspaces")).toBe(1);
  });

  it("creates none for an identity that did not sign up", async () => {
    const { signup, verify, identity, count } = setup();
    identity(ANA, EMAIL);
    await signup(EMAIL);

    expect((await verify()).body.code).toBe("NO_MEMBERSHIP");
    expect(count("workspaces")).toBe(0);
  });
});
