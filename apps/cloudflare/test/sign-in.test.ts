import { afterEach, describe, expect, it, vi } from "vitest";
import { signInWithPassword, type AuthEnv } from "../src/auth.js";
import {
  MAX_ATTEMPTS,
  PBKDF2_ITERATIONS,
  hashPassword,
  type PasswordRecord,
} from "../src/passwords.js";
import { authorityStorage } from "./session-storage.js";
import { sqliteD1 } from "./sqlite-d1.js";

const IDENTITY = "11111111-1111-4111-8111-111111111111";
const EMAIL = "owner@example.com";
const PASSWORD = "correct horse battery";
const NOW = new Date("2026-06-01T12:00:00.000Z");
const labels = { userAgentLabel: "test", ipLabel: "test" };

afterEach(() => vi.restoreAllMocks());

async function setup({ withPassword = true, member = true } = {}) {
  const db = sqliteD1("control");
  db.sqlite
    .prepare("insert into identities (id, normalized_email, created_at) values (?, ?, ?)")
    .run(IDENTITY, EMAIL, NOW.toISOString());
  if (withPassword) {
    const record: PasswordRecord = await hashPassword(PASSWORD);
    db.sqlite
      .prepare(
        "insert into identity_passwords (identity_id, algorithm, iterations, salt, hash, updated_at, created_at) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        IDENTITY,
        record.algorithm,
        record.iterations,
        record.salt,
        record.hash,
        NOW.toISOString(),
        NOW.toISOString(),
      );
  }
  const created = NOW.toISOString();
  db.sqlite.exec(`
    insert into workspaces (id, name, created_at) values ('workspace-1', 'One', '${created}');
  `);
  const join = () =>
    db.sqlite
      .prepare(
        "insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at) values ('workspace-1', ?, 'owner', ?, ?)",
      )
      .run(IDENTITY, created, created);
  if (member) join();
  const authority = authorityStorage().open();
  const env = {
    CONTROL_DB: db,
    IDENTITY_AUTHORITY: { getByName: () => authority },
  } as unknown as AuthEnv;
  const signIn = (password: string, email = EMAIL, now = NOW) =>
    signInWithPassword(env, email, password, labels, now);
  const attempts = () =>
    db.sqlite
      .prepare("select failed_count, first_failed_at, locked_until from identity_login_attempts")
      .get() as
      { failed_count: number; first_failed_at: string; locked_until: string | null } | undefined;
  return { db, signIn, attempts };
}

describe("sign-in lockout", () => {
  // Invariant: every failed verification is counted once, however many run at the
  // same time, and the failure that reaches the threshold sets the lock in the
  // same statement. A count computed from an earlier read cannot guarantee that.
  it("counts every concurrent failure and locks at the threshold", async () => {
    const { signIn, attempts } = await setup();
    await Promise.all(Array.from({ length: MAX_ATTEMPTS }, () => signIn("wrong password!!")));

    expect(attempts()?.failed_count).toBe(MAX_ATTEMPTS);
    expect(attempts()?.locked_until).not.toBeNull();
    await expect(signIn(PASSWORD)).resolves.toMatchObject({ ok: false, reason: "locked" });
  });

  it("locks on the last allowed failure and not before", async () => {
    const { signIn, attempts } = await setup();
    for (let failure = 1; failure < MAX_ATTEMPTS; failure += 1) await signIn("wrong password!!");
    expect(attempts()?.locked_until).toBeNull();

    await signIn("wrong password!!");
    expect(attempts()?.locked_until).toBe("2026-06-01T12:15:00.000Z");
  });

  it("restarts the count once the window has passed", async () => {
    const { db, signIn, attempts } = await setup();
    db.sqlite
      .prepare("insert into identity_login_attempts values (?, ?, ?, null)")
      .run(IDENTITY, MAX_ATTEMPTS - 1, "2026-06-01T10:00:00.000Z");
    await signIn("wrong password!!");

    expect(attempts()).toEqual({
      failed_count: 1,
      first_failed_at: NOW.toISOString(),
      locked_until: null,
    });
  });

  it("does not clear or extend a lock set while a verification was running", async () => {
    const { db, signIn, attempts } = await setup();
    const lockedUntil = "2026-06-01T12:10:00.000Z";
    const derive = crypto.subtle.deriveBits.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "deriveBits").mockImplementationOnce(async (...args) => {
      db.sqlite
        .prepare("insert or replace into identity_login_attempts values (?, ?, ?, ?)")
        .run(IDENTITY, MAX_ATTEMPTS, "2026-06-01T10:00:00.000Z", lockedUntil);
      return derive(...args);
    });
    await signIn("wrong password!!");

    expect(attempts()?.locked_until).toBe(lockedUntil);
  });
});

describe("sign-in attempt budget", () => {
  // Invariant: an attempt is reserved before its password is checked, so no more
  // than the threshold are ever checked before a lock, however many arrive at once.
  const wrong = (signIn: (password: string) => Promise<unknown>, count: number) =>
    Array.from({ length: count }, () => signIn("wrong password!!"));

  // Refused attempts derive too, against the all-zero stand-in salt. Only a
  // derivation with a real salt checks a password.
  const passwordChecks = () => {
    const spy = vi.spyOn(crypto.subtle, "deriveBits");
    return () =>
      spy.mock.calls.filter((call) =>
        new Uint8Array((call[0] as unknown as { salt: Uint8Array }).salt).some(
          (byte) => byte !== 0,
        ),
      ).length;
  };

  it("checks no more passwords than the threshold in a concurrent burst", async () => {
    const { signIn } = await setup();
    const checks = passwordChecks();
    await Promise.all(wrong(signIn, 3 * MAX_ATTEMPTS));

    expect(checks()).toBe(MAX_ATTEMPTS);
  });

  it("does the same PBKDF2 work for a refused attempt", async () => {
    const { signIn } = await setup();
    await Promise.all(wrong(signIn, MAX_ATTEMPTS));
    const deriveBits = vi.spyOn(crypto.subtle, "deriveBits");

    await expect(signIn(PASSWORD)).resolves.toMatchObject({ ok: false, reason: "locked" });
    expect(deriveBits).toHaveBeenCalledOnce();
    expect(deriveBits.mock.calls[0]![0]).toMatchObject({ iterations: PBKDF2_ITERATIONS });
  });

  it("refuses a correct password that arrives after the budget is spent", async () => {
    const { signIn } = await setup();
    const results = await Promise.all([...wrong(signIn, MAX_ATTEMPTS), signIn(PASSWORD)]);

    expect(results.at(-1)).toMatchObject({ ok: false, reason: "locked" });
  });

  it("treats an unreadable lock as live and leaves it in place", async () => {
    const { db, signIn, attempts } = await setup();
    db.sqlite
      .prepare("insert into identity_login_attempts values (?, ?, ?, ?)")
      .run(IDENTITY, 1, NOW.toISOString(), "whenever");
    const checks = passwordChecks();

    await expect(signIn(PASSWORD)).resolves.toMatchObject({ ok: false, reason: "locked" });
    expect(checks()).toBe(0);
    expect(attempts()).toEqual({
      failed_count: 1,
      first_failed_at: NOW.toISOString(),
      locked_until: "whenever",
    });
  });

  it("does not penalise a single correct sign-in", async () => {
    const { signIn, attempts } = await setup();

    await expect(signIn(PASSWORD)).resolves.toMatchObject({ ok: true });
    expect(attempts()).toBeUndefined();
  });

  it("accepts a correct password on the last attempt and clears the counter", async () => {
    const { signIn, attempts } = await setup();
    for (let failure = 1; failure < MAX_ATTEMPTS; failure += 1) await signIn("wrong password!!");

    await expect(signIn(PASSWORD)).resolves.toMatchObject({ ok: true });
    expect(attempts()).toBeUndefined();
  });

  it("accepts a correct password once a lock has expired", async () => {
    const { signIn, attempts } = await setup();
    await Promise.all(wrong(signIn, MAX_ATTEMPTS));
    const later = new Date(NOW.getTime() + 16 * 60_000);

    await expect(signIn(PASSWORD, EMAIL, later)).resolves.toMatchObject({ ok: true });
    expect(attempts()).toBeUndefined();
  });

  it("clears the counter for a correct password without a membership", async () => {
    const { signIn, attempts } = await setup({ member: false });
    await signIn("wrong password!!");

    await expect(signIn(PASSWORD)).resolves.toMatchObject({ reason: "no_membership" });
    expect(attempts()).toBeUndefined();
  });
});

describe("sign-in work factor", () => {
  // Invariant: a sign-in with no stored password does the same PBKDF2 work as one
  // with a stored password. Asserted on the derivation itself, not on a clock.
  it.each([
    ["a stored password", true, EMAIL],
    ["no stored password", false, EMAIL],
    ["no such account", true, "nobody@example.com"],
  ])("derives once at the production cost with %s", async (_name, withPassword, email) => {
    const { signIn } = await setup({ withPassword });
    const deriveBits = vi.spyOn(crypto.subtle, "deriveBits");

    await expect(signIn("wrong password!!", email)).resolves.toMatchObject({
      ok: false,
      reason: "invalid_credentials",
    });
    expect(deriveBits).toHaveBeenCalledOnce();
    expect(deriveBits.mock.calls[0]![0]).toMatchObject({ iterations: PBKDF2_ITERATIONS });
  });
});
