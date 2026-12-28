import { afterEach, describe, expect, it, vi } from "vitest";
import { runRetention, SIGNUP_BATCH } from "../src/retention.js";
import { SESSION_TTL_MS } from "../src/session-authority.js";
import { sqliteD1 } from "./sqlite-d1.js";

const DAY = 24 * 60 * 60_000;
const ago = (milliseconds: number) => new Date(Date.now() - milliseconds).toISOString();

afterEach(() => vi.restoreAllMocks());

function setup() {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const control = sqliteD1("control");
  const run = (mode?: "report" | "delete") =>
    runRetention(
      {
        CONTROL_DB: control,
        EVENTS_DB: sqliteD1("events"),
        IDENTITY_AUTHORITY: { getByName: () => ({ purgeExpired: async () => 0 }) },
      } as unknown as Env,
      mode,
      Date.now(),
    );
  const signup = (id: string, age: number, verified = false) => {
    control.sqlite
      .prepare(
        "insert into identities (id, normalized_email, verified_at, created_at) values (?, ?, ?, ?)",
      )
      .run(id, `${id}@example.com`, verified ? ago(age) : null, ago(age));
    control.sqlite
      .prepare("insert into identity_signups values (?, ?, 'hash', ?, null)")
      .run(id, ago(age), ago(age));
    control.sqlite
      .prepare("insert into identity_login_attempts values (?, 1, ?, null)")
      .run(id, ago(age));
    control.sqlite
      .prepare(
        "insert into email_challenges (id, identity_id, token_hash, expires_at, created_at) values (?, ?, ?, ?, ?)",
      )
      .run(`link-${id}`, id, id, ago(-DAY), ago(age));
  };
  const ids = (sql: string) =>
    control.sqlite
      .prepare(sql)
      .all()
      .map((row) => row.id);
  return { control, run, signup, ids };
}

describe("account retention", () => {
  it.each([undefined, "delete"] as const)("removes what sign-up left, set to %s", async (mode) => {
    const { control, run, signup, ids } = setup();
    signup("stale", 8 * DAY);
    signup("fresh", 6 * DAY);
    signup("confirmed", 8 * DAY, true);
    signup("member", 8 * DAY);
    control.sqlite.exec(`
      insert into workspaces (id, name, created_at) values ('w', 'w', '${ago(0)}');
      insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at)
        values ('w', 'member', 'owner', '${ago(0)}', '${ago(0)}');
      insert into session_mfa values ('old', 'confirmed', '${ago(SESSION_TTL_MS + 1000)}');
      insert into session_mfa values ('live', 'confirmed', '${ago(1000)}');
      insert into signup_attempts values ('old', 'h', '${ago(2 * DAY + 1000)}');
      insert into signup_attempts values ('recent', 'h', '${ago(DAY)}');
    `);
    const all = () => [
      ids("select id from identities order by id"),
      ids("select session_hash as id from session_mfa order by 1"),
      ids("select id from signup_attempts order by id"),
    ];
    const before = all();
    await run("report");
    expect(all()).toEqual(before);

    await run(mode);
    expect(all()).toEqual([["confirmed", "fresh", "member"], ["live"], ["recent"]]);
  });

  it("removes never-confirmed sign-ups in bounded batches", async () => {
    const { run, signup, ids } = setup();
    for (let i = 0; i <= SIGNUP_BATCH; i += 1) signup(`s${i}`, 8 * DAY);
    await run("delete");

    expect(ids("select id from identities")).toHaveLength(1);
  });
});
