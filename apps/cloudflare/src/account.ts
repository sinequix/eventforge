// Deleting an account: the identity, its sessions, and every workspace it alone
// belongs to.

import { type AuthEnv, type AuthenticatedCaller, RECENT_SIGN_IN_MS } from "./auth.js";
import { normalizeIdentityEmail } from "./identity.js";
import { mfaState, requireRecentMfa } from "./mfa.js";
import { sessionAuthorityFor } from "./session-authority.js";

export type DestroyWorkspace = (env: AuthEnv, workspaceId: string) => Promise<void>;

export type AccountDeletion =
  | { ok: true }
  | {
      ok: false;
      reason: "email_mismatch" | "mfa_required" | "sign_in_again" | "sole_owner" | "failed";
    };

const OTHER_MEMBER =
  "exists (select 1 from workspace_memberships o where o.workspace_id = m.workspace_id and o.identity_id <> m.identity_id)";
const OTHER_OWNER =
  "exists (select 1 from workspace_memberships o where o.workspace_id = m.workspace_id and o.identity_id <> m.identity_id and o.role = 'owner')";
/** A shared workspace that would be left without an owner. */
const WOULD_ORPHAN = `m.role = 'owner' and ${OTHER_MEMBER} and not ${OTHER_OWNER}`;

/** Everything a workspace owns in this database, in foreign-key order. */
const WORKSPACE_TABLES = [
  "webhook_connections",
  "integrations",
  "entitlements",
  "delivery_installations",
  "workspace_invitations",
  "governance_audit_events",
];

/** Everything that belongs to an identity alone, in foreign-key order. */
const IDENTITY_TABLES = [
  "session_mfa",
  "identity_totp",
  "identity_factors",
  "recovery_codes",
  "identity_passwords",
  "identity_login_attempts",
  "email_challenges",
  "identity_signups",
];

/**
 * `destroyWorkspace` runs before any row is deleted. If it throws, this database
 * is unchanged and the caller, still signed in, can try again; it may therefore be
 * called again for a workspace it already destroyed.
 */
export async function deleteAccount(
  env: AuthEnv,
  caller: AuthenticatedCaller,
  typedEmail: string,
  destroyWorkspace: DestroyWorkspace,
  now = new Date(),
): Promise<AccountDeletion> {
  const identityId = caller.identity.id;
  if (normalizeIdentityEmail(typedEmail) !== caller.identity.normalizedEmail)
    return { ok: false, reason: "email_mismatch" };
  if ((await mfaState(env, caller)).enrolled) {
    if (!(await requireRecentMfa(env, caller, now)).ok)
      return { ok: false, reason: "mfa_required" };
  } else if (!(now.getTime() - Date.parse(caller.session.createdAt) < RECENT_SIGN_IN_MS)) {
    return { ok: false, reason: "sign_in_again" };
  }

  const db = env.CONTROL_DB;
  const orphaned = await db
    .prepare(
      `select 1 as found from workspace_memberships m where m.identity_id = ? and ${WOULD_ORPHAN} limit 1`,
    )
    .bind(identityId)
    .first();
  if (orphaned) return { ok: false, reason: "sole_owner" };
  const { results: alone } = await db
    .prepare(
      `select m.workspace_id as id from workspace_memberships m where m.identity_id = ? and not ${OTHER_MEMBER}`,
    )
    .bind(identityId)
    .all<{ id: string }>();

  try {
    for (const workspace of alone) await destroyWorkspace(env, workspace.id);
    await deleteRows(
      db,
      identityId,
      alone.map((workspace) => workspace.id),
      now.toISOString(),
    );
  } catch (error) {
    // Name only: a message can quote stored values.
    console.error(
      JSON.stringify({
        event: "account_deletion_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
    return { ok: false, reason: "failed" };
  }

  // The identity is gone, so its sessions no longer authenticate even if this fails.
  try {
    await sessionAuthorityFor<{ revoke(): Promise<void> }>(env, identityId).revoke();
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "account_session_revocation_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
  return { ok: true };
}

/** One transaction: all of it goes, or none. */
async function deleteRows(
  db: D1Database,
  identityId: string,
  workspaceIds: string[],
  now: string,
): Promise<void> {
  const empty = "not exists (select 1 from workspace_memberships where workspace_id = ?)";
  const audited =
    "exists (select 1 from governance_audit_events where actor_identity_id = identities.id)";
  await db.batch([
    // Another owner may have left since the check. A role cannot be null, so this
    // fails the whole batch rather than leave a shared workspace without one.
    db
      .prepare(
        `update workspace_memberships as m set role = null where m.identity_id = ? and ${WOULD_ORPHAN}`,
      )
      .bind(identityId),
    db.prepare("delete from workspace_memberships where identity_id = ?").bind(identityId),
    ...workspaceIds.flatMap((id) => [
      ...WORKSPACE_TABLES.map((table) =>
        db.prepare(`delete from ${table} where workspace_id = ? and ${empty}`).bind(id, id),
      ),
      db.prepare(`delete from workspaces where id = ? and ${empty}`).bind(id, id),
    ]),
    db
      .prepare(
        "delete from workspace_invitations where inviter_identity_id = ? or normalized_email = (select normalized_email from identities where id = ?)",
      )
      .bind(identityId, identityId),
    db
      .prepare(
        "delete from waitlist_signups where email = (select normalized_email from identities where id = ?)",
      )
      .bind(identityId),
    db.prepare("delete from daily_usage where name = ?").bind(`mail:${identityId}`),
    ...IDENTITY_TABLES.map((table) =>
      db.prepare(`delete from ${table} where identity_id = ?`).bind(identityId),
    ),
    // A surviving workspace keeps its audit trail, which must point at a row. That
    // row stays, closed and without the address.
    db
      .prepare(
        `update identities set normalized_email = 'deleted:' || id, verified_at = null, closed_at = ? where id = ? and ${audited}`,
      )
      .bind(now, identityId),
    db.prepare(`delete from identities where id = ? and not ${audited}`).bind(identityId),
  ]);
}
