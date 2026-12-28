import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { totpCode, totpStep, base32Decode } from "../src/totp.js";
import { ANA, BEN, EMAIL, accountEnv, type Session } from "./account-env.js";

const destroyWorkspace = vi.hoisted(() => vi.fn(async (_env: unknown, _id: string) => {}));
vi.mock("../src/hosted-plane.js", () => ({ destroyWorkspace }));

const MINUTE = 60_000;

beforeEach(() => {
  destroyWorkspace.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

async function setup({ role = "owner", others = [] as [string, string][] } = {}) {
  const app = accountEnv();
  app.identity(ANA, EMAIL);
  app.identity(BEN, "ben@example.com");
  // One workspace of her own, and one shared with Ben.
  app.workspace("own", [[ANA, "owner"]]);
  app.workspace("shared", [
    [ANA, role],
    ...(others.length ? others : [[BEN, "owner"] as const]),
  ] as [string, string][]);
  const now = new Date().toISOString();
  app.db.sqlite.exec(`
    insert into webhook_connections (id, workspace_id, provider, encrypted_secret, nonce, created_at)
      values ('hook', 'own', 'github', 'x', 'y', '${now}');
    insert into entitlements (workspace_id, effective_at) values ('own', '${now}');
    insert into workspace_invitations (id, workspace_id, normalized_email, role, inviter_identity_id, expires_at, created_at)
      values ('invite', 'shared', 'x@example.com', 'viewer', '${ANA}', '${now}', '${now}');
    insert into identity_signups values ('${ANA}', '${now}', 'hash', '${now}', '${now}');
    insert into identity_login_attempts values ('${ANA}', 1, '${now}', null);
    insert into email_challenges (id, identity_id, token_hash, expires_at, created_at)
      values ('link', '${ANA}', 'h', '${now}', '${now}');
    insert into governance_audit_events (id, workspace_id, actor_identity_id, kind, subject_id, created_at)
      values ('own-event', 'own', '${ANA}', 'k', 's', '${now}');
  `);
  const session = await app.signedIn();
  await app.signedIn();
  const remove = (email = EMAIL, as: Session = session) =>
    app.call("POST", "account/delete", { session: as, body: { email } });
  const identities = () =>
    app
      .rows("select normalized_email as email from identities order by id")
      .map((row) => row.email);
  return { ...app, session, remove, identities };
}

describe("account deletion", () => {
  it("removes the identity, its sessions and only the workspaces it alone belongs to", async () => {
    const app = await setup();
    const answer = await app.remove(" ANA@example.com ");

    expect(answer.body).toEqual({ ok: true });
    expect(answer.headers["set-cookie"]).toContain("Max-Age=0");
    expect(destroyWorkspace.mock.calls.map(([, id]) => id)).toEqual(["own"]);
    expect(app.identities()).toEqual(["ben@example.com"]);
    expect(app.rows("select id from workspaces")).toEqual([{ id: "shared" }]);
    expect(app.sessions(ANA)).toBe(0);
    for (const table of [
      "webhook_connections",
      "entitlements",
      "workspace_invitations",
      "identity_signups",
      "identity_login_attempts",
      "email_challenges",
      "governance_audit_events",
    ])
      expect(app.count(table), table).toBe(0);
  });

  it("keeps a shared workspace's audit trail without the address", async () => {
    const app = await setup();
    app.db.sqlite.exec(
      `insert into governance_audit_events (id, workspace_id, actor_identity_id, kind, subject_id, created_at) values ('kept', 'shared', '${ANA}', 'k', 's', 'now')`,
    );

    expect((await app.remove()).status).toBe(200);
    expect(app.rows("select id from governance_audit_events")).toEqual([{ id: "kept" }]);
    expect(app.identities()).toEqual([`deleted:${ANA}`, "ben@example.com"]);
  });

  it("changes nothing when a workspace cannot be destroyed, and can be retried", async () => {
    const app = await setup();
    destroyWorkspace.mockRejectedValueOnce(new Error("unavailable"));
    const failed = await app.remove();

    expect([failed.status, failed.body.code]).toEqual([503, "DELETE_FAILED"]);
    expect(app.count("identities")).toBe(2);
    expect(app.count("workspace_memberships")).toBe(3);
    expect(app.count("webhook_connections")).toBe(1);
    expect(app.sessions(ANA)).toBe(2);
    expect((await app.remove()).status).toBe(200);
  });

  it("refuses the only owner of a shared workspace", async () => {
    const app = await setup({ others: [[BEN, "admin"]] });
    const answer = await app.remove();

    expect([answer.status, answer.body.code]).toEqual([409, "SOLE_OWNER"]);
    expect(destroyWorkspace).not.toHaveBeenCalled();
    expect(app.count("workspace_memberships")).toBe(3);
  });

  it("lets a member who is not an owner leave a shared workspace", async () => {
    const app = await setup({ role: "viewer" });

    expect((await app.remove()).status).toBe(200);
  });

  it("changes nothing if the other owner goes while workspaces are being destroyed", async () => {
    const app = await setup();
    destroyWorkspace.mockImplementationOnce(async () => {
      app.db.sqlite.exec(
        `update workspace_memberships set role = 'viewer' where identity_id = '${BEN}'`,
      );
    });
    const answer = await app.remove();

    expect(answer.body.code).toBe("DELETE_FAILED");
    expect(app.count("identities")).toBe(2);
    expect(app.count("workspace_memberships")).toBe(3);
    expect((await app.remove()).body.code).toBe("SOLE_OWNER");
  });

  it("needs the typed address and a recent sign-in", async () => {
    const app = await setup();
    const wrong = await app.remove("ben@example.com");
    const old = await app.remove(EMAIL, await app.signedIn(ANA, 11 * MINUTE));

    expect(wrong.body.code).toBe("EMAIL_MISMATCH");
    expect(old.body.code).toBe("RECENT_SIGN_IN_REQUIRED");
    expect(app.count("identities")).toBe(2);
  });

  it("needs a recent code once enrolled, however fresh the sign-in", async () => {
    const app = await setup();
    const { session } = app;
    const { body } = await app.call("POST", "mfa/setup", { session });
    const code = await totpCode(base32Decode(body.secret), totpStep(Date.now()));
    await app.call("POST", "mfa/confirm", { session, body: { code } });

    const other = await app.remove(EMAIL, await app.signedIn());
    expect([other.status, other.body.code]).toEqual([403, "MFA_REQUIRED"]);
    expect((await app.remove()).status).toBe(200);
    for (const table of ["identity_totp", "session_mfa", "recovery_codes"])
      expect(app.count(table), table).toBe(0);
  });
});
