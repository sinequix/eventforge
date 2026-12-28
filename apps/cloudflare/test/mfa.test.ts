import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticate } from "../src/auth.js";
import { MFA_MAX_ATTEMPTS, requireRecentMfa } from "../src/mfa.js";
import { hashPassword } from "../src/passwords.js";
import { base32Decode, base32Encode, totpCode, totpStep } from "../src/totp.js";
import { ANA, EMAIL, accountEnv, type Session } from "./account-env.js";

vi.mock("../src/hosted-plane.js", () => ({ destroyWorkspace: vi.fn() }));

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup() {
  const app = accountEnv();
  app.identity(ANA, EMAIL);
  app.workspace("workspace-1", [[ANA, "owner"]]);
  const session = await app.signedIn();
  const post = (route: string, body?: unknown, as: Session = session) =>
    app.call("POST", route, { session: as, body });
  const codeFor = (secret: string, offset = 0) =>
    totpCode(base32Decode(secret), totpStep(Date.now()) + offset);
  /** A code that matches none of the three accepted steps. */
  const wrongCode = async (secret: string) => {
    const valid = await Promise.all([-1, 0, 1].map((offset) => codeFor(secret, offset)));
    return ["000000", "111111", "222222", "333333"].find((code) => !valid.includes(code))!;
  };
  const enrol = async () => {
    const { body } = await post("mfa/setup");
    const secret = body.secret as string;
    const confirmed = await post("mfa/confirm", { code: await codeFor(secret) });
    expect(confirmed.status).toBe(200);
    // Past the confirming step and its neighbours, so fresh codes are unused.
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    return { secret, recovery: confirmed.body.recoveryCodes as string[] };
  };
  const caller = async (as: Session = session) =>
    (await authenticate(
      app.env,
      new Request("https://api.eventforge.dev/", {
        headers: { cookie: `ef_session=${as.identityId}.${as.sessionId}` },
      }),
      as.requestToken,
    ))!;
  return { ...app, session, post, codeFor, wrongCode, enrol, caller };
}

describe("TOTP", () => {
  // RFC 6238 appendix B, SHA-1, eight digits.
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("matches the RFC vector at %i seconds", async (seconds, expected) => {
    const secret = new TextEncoder().encode("12345678901234567890");

    expect(await totpCode(secret, totpStep(seconds * 1000), 8)).toBe(expected);
  });

  it("round-trips base32", () => {
    const secret = new TextEncoder().encode("12345678901234567890");

    expect(base32Encode(secret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(base32Encode(secret))).toEqual(secret);
  });
});

describe("authenticator setup", () => {
  it("needs a recent sign-in", async () => {
    const { post, signedIn } = await setup();
    const old = await signedIn(ANA, 11 * MINUTE);
    const answer = await post("mfa/setup", undefined, old);

    expect([answer.status, answer.body.code]).toEqual([403, "RECENT_SIGN_IN_REQUIRED"]);
  });

  it("replaces an unconfirmed secret, then refuses once confirmed", async () => {
    const { post, codeFor, rows } = await setup();
    const first = (await post("mfa/setup")).body;
    const second = (await post("mfa/setup")).body;

    expect(second.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(second.secret).not.toBe(first.secret);
    expect(second.otpauthUrl).toContain("issuer=EventForge");
    expect(JSON.stringify(rows("select * from identity_totp"))).not.toContain(second.secret);
    const stale = await post("mfa/confirm", { code: await codeFor(first.secret) });
    expect(stale.body.code).toBe("INVALID_CODE");
    expect((await post("mfa/confirm", { code: await codeFor(second.secret) })).status).toBe(200);
    const again = await post("mfa/setup");
    expect([again.status, again.body.code]).toEqual([409, "ALREADY_ENROLLED"]);
  });

  it("stores ten recovery codes only as hashes, and reports the session", async () => {
    const { post, codeFor, rows, call, session, signedIn } = await setup();
    const before = await call("GET", "session", { session });
    expect(before.body.mfa).toEqual({ enrolled: false, recoveryCodesLeft: 0 });
    const { secret } = (await post("mfa/setup")).body;
    const { body } = await post("mfa/confirm", { code: await codeFor(secret) });

    expect(new Set(body.recoveryCodes).size).toBe(10);
    expect(body.recoveryCodes[0]).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    const stored = JSON.stringify(rows("select * from recovery_codes"));
    for (const code of body.recoveryCodes) expect(stored).not.toContain(code);
    expect((await call("GET", "session", { session })).body.mfa).toEqual({
      enrolled: true,
      verifiedAt: new Date(NOW).toISOString(),
      recoveryCodesLeft: 10,
    });
    // The proof belongs to that session alone.
    const other = await call("GET", "session", { session: await signedIn() });
    expect(other.body.mfa).toEqual({ enrolled: true, recoveryCodesLeft: 10 });
  });

  it("confirms once when two confirmations arrive together", async () => {
    const { post, codeFor, count } = await setup();
    const { secret } = (await post("mfa/setup")).body;
    const code = await codeFor(secret);
    const answers = await Promise.all([
      post("mfa/confirm", { code }),
      post("mfa/confirm", { code }),
    ]);

    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    expect(count("recovery_codes")).toBe(10);
  });

  it("is refused without the encryption key", async () => {
    const app = accountEnv({ PAYLOAD_MASTER_KEY: undefined });
    app.identity(ANA, EMAIL);
    app.workspace("workspace-1", [[ANA, "owner"]]);
    const session = await app.signedIn();
    const answer = await app.call("POST", "mfa/setup", { session });

    expect([answer.status, answer.body.code]).toEqual([503, "MFA_UNAVAILABLE"]);
  });
});

describe("codes", () => {
  it("accepts a code once, also when sent twice together", async () => {
    const { post, codeFor, enrol } = await setup();
    const { secret } = await enrol();
    const code = await codeFor(secret);
    const answers = await Promise.all([post("mfa/verify", { code }), post("mfa/verify", { code })]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 403]);
    expect((await post("mfa/verify", { code })).body.code).toBe("INVALID_CODE");
    // An earlier step is spent too, once a later one has been used.
    const earlier = await post("mfa/verify", { code: await codeFor(secret, -1) });
    expect(earlier.body.code).toBe("INVALID_CODE");
  });

  it("accepts one step of drift and no more", async () => {
    const { post, codeFor, enrol } = await setup();
    const { secret } = await enrol();

    expect((await post("mfa/verify", { code: await codeFor(secret, -2) })).status).toBe(403);
    expect((await post("mfa/verify", { code: await codeFor(secret, -1) })).status).toBe(200);
    expect((await post("mfa/verify", { code: await codeFor(secret, 2) })).status).toBe(403);
    expect((await post("mfa/verify", { code: await codeFor(secret, 1) })).status).toBe(200);
  });

  it("accepts a recovery code once, however it is typed", async () => {
    const { post, enrol, call, session } = await setup();
    const { recovery } = await enrol();
    const typed = recovery[3]!.toLowerCase().replaceAll("-", " ");
    const answers = await Promise.all([
      post("mfa/verify", { code: typed }),
      post("mfa/verify", { code: recovery[3] }),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 403]);
    expect((await call("GET", "session", { session })).body.mfa.recoveryCodesLeft).toBe(9);
  });

  it("checks no more than the limit in a concurrent burst, then locks", async () => {
    const { post, enrol, codeFor, wrongCode, rows } = await setup();
    const { secret, recovery } = await enrol();
    const code = await wrongCode(secret);
    const answers = await Promise.all(
      Array.from({ length: 3 * MFA_MAX_ATTEMPTS }, () => post("mfa/verify", { code })),
    );

    expect(answers.filter((answer) => answer.status === 403)).toHaveLength(MFA_MAX_ATTEMPTS);
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(2 * MFA_MAX_ATTEMPTS);
    expect(rows("select failed_count from identity_totp")).toEqual([
      { failed_count: MFA_MAX_ATTEMPTS },
    ]);
    // Right codes of either kind, and disabling, wait too.
    for (const [route, value] of [
      ["mfa/verify", await codeFor(secret)],
      ["mfa/verify", recovery[0]],
      ["mfa/disable", recovery[1]],
    ] as const)
      expect((await post(route, { code: value })).body.code).toBe("RATE_LIMITED");

    vi.setSystemTime(Date.now() + 16 * MINUTE);
    expect((await post("mfa/verify", { code: await codeFor(secret) })).status).toBe(200);
    expect(rows("select failed_count from identity_totp")).toEqual([{ failed_count: 0 }]);
  });

  it("counts failed confirmations, and setting up again does not reset them", async () => {
    const { post, wrongCode, codeFor } = await setup();
    const { secret } = (await post("mfa/setup")).body;
    const code = await wrongCode(secret);
    for (let attempt = 0; attempt < MFA_MAX_ATTEMPTS; attempt += 1)
      await post("mfa/confirm", { code });
    const next = (await post("mfa/setup")).body;
    const answer = await post("mfa/confirm", { code: await codeFor(next.secret) });

    expect([answer.status, answer.body.code]).toEqual([429, "RATE_LIMITED"]);
  });
});

describe("recent second factor", () => {
  it("asks for enrolment, then for a code every fifteen minutes, per session", async () => {
    const { env, enrol, post, codeFor, caller, signedIn } = await setup();
    expect(await requireRecentMfa(env, await caller())).toEqual({
      ok: false,
      code: "MFA_ENROLLMENT_REQUIRED",
    });
    const { secret } = await enrol();
    await post("mfa/verify", { code: await codeFor(secret) });
    const verified = Date.now();

    expect(await requireRecentMfa(env, await caller())).toEqual({ ok: true });
    expect(await requireRecentMfa(env, await caller(await signedIn()))).toEqual({
      ok: false,
      code: "MFA_REQUIRED",
    });
    const later = new Date(verified + 15 * MINUTE + 1);
    expect((await requireRecentMfa(env, await caller(), later)).ok).toBe(false);
  });

  it.each(["whenever", "2099-01-01T00:00:00.000Z"])(
    "does not count a proof dated %s",
    async (at) => {
      const { env, db, enrol, caller, call, session } = await setup();
      await enrol();
      db.sqlite.prepare("update session_mfa set verified_at = ?").run(at);

      expect((await requireRecentMfa(env, await caller())).ok).toBe(false);
      expect((await call("GET", "session", { session })).body.mfa.verifiedAt).toBeUndefined();
    },
  );
});

describe("removing the second factor", () => {
  it("needs a code in the request, and removes secret, codes and proofs", async () => {
    const { post, enrol, codeFor, count } = await setup();
    const { secret, recovery } = await enrol();
    await post("mfa/verify", { code: recovery[0] });
    // A recent proof is not enough.
    expect((await post("mfa/disable", {})).status).toBe(400);
    expect((await post("mfa/disable", { code: await codeFor(secret) })).body).toEqual({ ok: true });

    expect(count("identity_totp")).toBe(0);
    expect(count("session_mfa")).toBe(0);
    // Only the spent code is left, as a record.
    expect(count("recovery_codes")).toBe(1);
    expect((await post("mfa/verify", { code: recovery[1] })).body.code).toBe(
      "MFA_ENROLLMENT_REQUIRED",
    );
  });

  it("does not let an emailed link replace a password without a code", async () => {
    const { db, call, sent, mailedToken, enrol, rows } = await setup();
    const record = await hashPassword("the old passphrase");
    const then = new Date(NOW - MINUTE).toISOString();
    db.sqlite
      .prepare("insert into identity_passwords values (?, ?, ?, ?, ?, ?, ?)")
      .run(ANA, record.algorithm, record.iterations, record.salt, record.hash, then, then);
    const { recovery } = await enrol();
    await call("POST", "request", { body: { email: EMAIL } });
    expect(sent).toHaveLength(1);
    const verify = await call("POST", "verify", { body: { token: mailedToken() } });
    const [identityId, sessionId] = verify.headers["set-cookie"]!.split(";")[0]!
      .split("=")[1]!
      .split(".") as [string, string];
    const linked = { identityId, sessionId, requestToken: verify.body.requestToken as string };
    const change = () =>
      call("POST", "password", {
        session: linked,
        body: { newPassword: "a brand new passphrase" },
      });

    const refused = await change();
    expect([refused.status, refused.body.code]).toEqual([403, "MFA_REQUIRED"]);
    expect(rows("select hash from identity_passwords")).toEqual([{ hash: record.hash }]);
    await call("POST", "mfa/verify", { session: linked, body: { code: recovery[0] } });
    expect((await change()).status).toBe(200);
  });
});
