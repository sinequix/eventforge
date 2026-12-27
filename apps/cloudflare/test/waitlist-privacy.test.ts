import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { sqliteD1 } from "./sqlite-d1.js";

const EMAIL = "person@example.com";
const SITE = "https://eventforge.dev";

afterEach(() => vi.restoreAllMocks());

function setup() {
  const db = sqliteD1("control");
  const env = { ENVIRONMENT: "production", CONTROL_DB: db } as unknown as Env;
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

  async function join({
    source = "landing",
    ip = "203.0.113.1",
    origin = SITE,
    email = EMAIL,
  } = {}) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "cf-connecting-ip": ip,
    };
    if (origin) headers.origin = origin;
    const response = await worker.fetch(
      new Request("https://api.eventforge.dev/v1/waitlist", {
        method: "POST",
        headers,
        body: JSON.stringify({ email, consent: true, source }),
      }),
      env,
      ctx,
    );
    return { response, body: await response.text() };
  }
  const rows = () => db.sqlite.prepare("select * from waitlist_signups").all();
  return { db, join, rows };
}

describe("waitlist privacy", () => {
  it("answers a repeated signup exactly like a new one", async () => {
    const { join } = setup();

    const first = await join();
    const second = await join();

    expect(second.response.status).toBe(first.response.status);
    expect(second.body).toBe(first.body);
    expect(JSON.parse(first.body)).toEqual({ accepted: true });
  });

  it("tells the caller when the signup could not be stored", async () => {
    const { db, join, rows } = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.sqlite.exec(
      "create trigger refuse before insert on waitlist_signups begin select raise(abort, 'refused'); end",
    );

    const { response, body } = await join();

    expect(response.status).toBe(500);
    expect(response.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(JSON.parse(body)).toMatchObject({ code: "INTERNAL_ERROR" });
    expect(body).not.toContain("refused");
    expect(rows()).toHaveLength(0);
  });

  it("keeps the first record when the address is submitted again", async () => {
    const { join, rows } = setup();
    await join();
    const original = rows();

    await join({ source: "someone-else", ip: "198.51.100.9" });

    expect(rows()).toEqual(original);
  });
});

describe("the hourly limit", () => {
  it("holds when the requests arrive together", async () => {
    const { join, rows } = setup();

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, n) => join({ email: `p${n}@example.com` })),
    );

    expect(rows()).toHaveLength(5);
    expect(results.filter(({ response }) => response.status === 429)).toHaveLength(3);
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
