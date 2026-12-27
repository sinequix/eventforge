import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAuth } from "../src/auth-routes.js";
import type { AuthEnv } from "../src/auth.js";
import { MAX_ATTEMPTS, hashPassword } from "../src/passwords.js";
import { sqliteD1 } from "./sqlite-d1.js";

const IDENTITY = "11111111-1111-4111-8111-111111111111";
const EMAIL = "owner@example.com";
const STRANGER = "nobody@example.com";
const API = "https://api.eventforge.dev";

afterEach(() => vi.restoreAllMocks());

type Mail = { to: string; text: string };

function setup({
  send,
  mail = true,
}: { send?: (message: Mail) => Promise<unknown>; mail?: boolean } = {}) {
  const db = sqliteD1("control");
  const created = new Date().toISOString();
  db.sqlite
    .prepare("insert into identities (id, normalized_email, created_at) values (?, ?, ?)")
    .run(IDENTITY, EMAIL, created);
  const sent: Mail[] = [];
  const env = {
    CONTROL_DB: db,
    ENVIRONMENT: "preview",
    AUTH_CAPTCHA_DISABLED: "true",
    AUTH_CONSOLE_ORIGIN: "https://eventforge.dev",
    ...(mail
      ? {
          EMAIL: {
            send: async (message: Mail) => {
              sent.push(message);
              return send?.(message);
            },
          },
        }
      : {}),
  } as unknown as AuthEnv;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => void pending.push(task) };

  const post = (
    route: string,
    body: unknown,
    headers: Record<string, string> = { "content-type": "application/json" },
  ) => {
    const url = new URL(`${API}/api/auth/${route}`);
    // A byte body, so no content type is added unless the test asks for one.
    const bytes = body === undefined ? undefined : new TextEncoder().encode(JSON.stringify(body));
    return handleAuth(new Request(url, { method: "POST", headers, body: bytes }), env, url, ctx);
  };
  const settle = () => Promise.all(pending);
  const challenges = () => db.sqlite.prepare("select id from email_challenges").all().length;
  return { db, sent, post, settle, challenges };
}

const view = async (response: Response) => ({
  status: response.status,
  headers: Object.fromEntries(response.headers),
  body: await response.text(),
});

describe("sign-in link limit per address", () => {
  it("sends no more than three links and answers the same afterwards", async () => {
    const { sent, post, settle } = setup();
    const answers = [];
    for (let request = 0; request < 4; request += 1) {
      answers.push(await view(await post("request", { email: EMAIL })));
      await settle();
    }

    expect(sent).toHaveLength(3);
    expect(answers[3]).toEqual(answers[0]);
  });

  it("holds the limit when the requests arrive together", async () => {
    const { sent, post, settle } = setup();
    await Promise.all(Array.from({ length: 6 }, () => post("request", { email: EMAIL })));
    await settle();

    expect(sent).toHaveLength(3);
  });

  // Links live 15 minutes; the limit counts those issued within the last hour.
  it.each([
    ["sends nothing while three expired links are still within the hour", 1, 3],
    ["sends again once those links are more than an hour old", 46, 4],
  ])("%s", async (_name, minutesSinceExpiry, total) => {
    const { db, sent, post, settle } = setup();
    for (let request = 0; request < 3; request += 1) await post("request", { email: EMAIL });
    await settle();
    db.sqlite
      .prepare("update email_challenges set expires_at = ?")
      .run(new Date(Date.now() - minutesSinceExpiry * 60_000).toISOString());
    await post("request", { email: EMAIL });
    await settle();

    expect(sent).toHaveLength(total);
  });

  it("does not count a link that could not be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { post, settle, challenges } = setup({
      send: async () => {
        throw new Error("unavailable");
      },
    });
    await post("request", { email: EMAIL });
    await settle();

    expect(challenges()).toBe(0);
  });
});

describe("sign-in link privacy", () => {
  // Invariant: nothing the caller can observe depends on the address.
  it("answers without waiting for the mail", async () => {
    const { post } = setup({ send: () => new Promise(() => {}) });
    const timer = new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 200));
    const answer = await Promise.race([post("request", { email: EMAIL }), timer]);

    expect(answer).toBeInstanceOf(Response);
    expect((answer as Response).status).toBe(202);
  });

  it("answers the same for a known address whose mail fails, and logs neither secret", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sent, post, settle } = setup({
      send: async (message) => {
        throw new Error(`rejected ${message.to}: ${message.text}`);
      },
    });
    const known = await view(await post("request", { email: EMAIL }));
    await settle();
    const unknown = await view(await post("request", { email: STRANGER }));

    expect(known).toEqual(unknown);
    const token = /token=([a-f0-9]{64})/.exec(sent[0]!.text)![1]!;
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("auth_request_failed");
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain(token);
  });

  it("answers the same for any address when mail is not configured", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { post, challenges } = setup({ mail: false });
    const known = await view(await post("request", { email: EMAIL }));
    const unknown = await view(await post("request", { email: STRANGER }));

    expect(known.status).toBe(503);
    expect(known).toEqual(unknown);
    expect(challenges()).toBe(0);
  });

  it("answers a locked account exactly like a wrong password", async () => {
    const { db, post } = setup();
    const record = await hashPassword("correct horse battery");
    const now = new Date().toISOString();
    db.sqlite
      .prepare("insert into identity_passwords values (?, ?, ?, ?, ?, ?, ?)")
      .run(IDENTITY, record.algorithm, record.iterations, record.salt, record.hash, now, now);
    const attempt = () => post("login", { email: EMAIL, password: "wrong password!!" });
    const wrong = await view(await attempt());
    for (let failure = 1; failure < MAX_ATTEMPTS; failure += 1) await attempt();
    const locked = await view(await attempt());

    expect(wrong.status).toBe(401);
    expect(locked).toEqual(wrong);
  });
});

describe("auth POST requests", () => {
  const json = { "content-type": "application/json" };

  it.each([
    ["request", "text/plain"],
    ["login", "application/x-www-form-urlencoded"],
    ["verify", "multipart/form-data; boundary=x"],
    ["logout", "text/plain"],
  ])("refuses /%s sent as %s", async (route, type) => {
    const { post } = setup();
    const response = await post(route, { email: EMAIL }, { "content-type": type });

    expect(response.status).toBe(415);
  });

  it("refuses a body with no content type", async () => {
    const { post } = setup();

    expect((await post("request", { email: EMAIL }, {})).status).toBe(415);
  });

  it("accepts JSON with parameters, and a bodiless logout with no content type", async () => {
    const { post } = setup();
    const type = { "content-type": "Application/JSON; charset=utf-8" };

    expect((await post("request", { email: EMAIL }, type)).status).toBe(202);
    expect((await post("logout", undefined, {})).status).toBe(200);
  });

  it.each(["https://evil.example", "https://eventforge.dev.evil.example", "null"])(
    "refuses the origin %s",
    async (origin) => {
      const { sent, post, settle } = setup();
      const response = await post("request", { email: EMAIL }, { ...json, origin });
      await settle();

      expect(response.status).toBe(403);
      expect(sent).toEqual([]);
    },
  );

  it.each([
    ["the console, directly or through its proxy", { origin: "https://eventforge.dev" }],
    ["the API itself", { origin: API }],
    ["a client that sends no origin", {}],
  ])("accepts %s", async (_name, headers) => {
    const { post } = setup();
    const response = await post("request", { email: EMAIL }, { ...json, ...headers });

    expect(response.status).toBe(202);
  });
});
