import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { sqliteD1 } from "./sqlite-d1.js";

const EMAIL = "person@example.com";
const SITE = "https://eventforge.dev";

afterEach(() => vi.restoreAllMocks());

function setup() {
  const db = sqliteD1("control");
  const env = { ENVIRONMENT: "production", CONTROL_DB: db } as unknown as Env;
  const deferred: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (work: Promise<unknown>) => void deferred.push(work),
  } as unknown as ExecutionContext;

  async function join({ source = "landing", ip = "203.0.113.1", origin = SITE } = {}) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "cf-connecting-ip": ip,
    };
    if (origin) headers.origin = origin;
    const response = await worker.fetch(
      new Request("https://api.eventforge.dev/v1/waitlist", {
        method: "POST",
        headers,
        body: JSON.stringify({ email: EMAIL, consent: true, source }),
      }),
      env,
      ctx,
    );
    return { response, body: await response.text() };
  }
  const settle = () => Promise.all(deferred);
  const rows = () => db.sqlite.prepare("select * from waitlist_signups").all();
  return { db, join, settle, rows };
}

describe("waitlist privacy", () => {
  it("answers a repeated signup exactly like a new one", async () => {
    const { join, settle } = setup();

    const first = await join();
    await settle();
    const second = await join();

    expect(second.response.status).toBe(first.response.status);
    expect(second.body).toBe(first.body);
    expect(JSON.parse(first.body)).toEqual({ accepted: true });
  });

  it("answers before the address is written", async () => {
    const { db, join, settle, rows } = setup();
    const prepare = db.prepare.bind(db);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith("insert")) return statement;
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: Parameters<typeof bind>) => {
        const bound = bind(...values);
        const run = bound.run.bind(bound);
        bound.run = async () => (await held, run());
        return bound;
      };
      return statement;
    });

    const pending = join();
    const answered = await Promise.race([
      pending.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
    ]);
    release();
    await pending;
    await settle();

    expect(answered).toBe(true);
    expect(rows()).toHaveLength(1);
  });

  it("logs a failed write without the address", async () => {
    const { db, join, settle } = setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    db.sqlite.exec(
      `create trigger refuse before insert on waitlist_signups begin select raise(abort, '${EMAIL}'); end`,
    );

    const { response } = await join();
    await settle();

    expect(response.status).toBe(202);
    expect(log.mock.calls.join()).toContain("waitlist_write_failed");
    expect(log.mock.calls.join()).not.toContain(EMAIL);
  });

  it("keeps the first record when the address is submitted again", async () => {
    const { join, settle, rows } = setup();
    await join();
    await settle();
    const original = rows();

    await join({ source: "someone-else", ip: "198.51.100.9" });
    await settle();

    expect(rows()).toEqual(original);
  });
});

describe("a failed waitlist request", () => {
  it.each([
    [SITE, SITE],
    ["", null],
  ])("sent from %j allows that origin only", async (origin, allowed) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, join } = setup();
    db.sqlite.exec("drop table waitlist_signups");

    const { response } = await join({ origin });

    expect(response.status).toBe(500);
    expect(response.headers.get("access-control-allow-origin")).toBe(allowed);
    expect(response.headers.get("vary")).toBe("Origin");
  });
});
