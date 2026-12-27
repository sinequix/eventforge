import { afterEach, describe, expect, it, vi } from "vitest";
import { signInWithPassword, type AuthEnv } from "../src/auth.js";
import {
  MAX_ATTEMPTS,
  PBKDF2_ITERATIONS,
  hashPassword,
  type PasswordRecord,
} from "../src/passwords.js";
import { sqliteD1 } from "./sqlite-d1.js";

const IDENTITY = "11111111-1111-4111-8111-111111111111";
const EMAIL = "owner@example.com";
const PASSWORD = "correct horse battery";
const NOW = new Date("2026-06-01T12:00:00.000Z");
const labels = { userAgentLabel: "test", ipLabel: "test" };

afterEach(() => vi.restoreAllMocks());

async function setup({ withPassword = true } = {}) {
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
  const env = { CONTROL_DB: db } as unknown as AuthEnv;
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
        .prepare("insert into identity_login_attempts values (?, ?, ?, ?)")
        .run(IDENTITY, MAX_ATTEMPTS, "2026-06-01T10:00:00.000Z", lockedUntil);
      return derive(...args);
    });
    await signIn("wrong password!!");

    expect(attempts()?.locked_until).toBe(lockedUntil);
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
