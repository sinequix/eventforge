import { DurableObject } from "cloudflare:workers";

/** How long a session lasts from its creation. Using it does not extend it. */
export const SESSION_TTL_MS = 12 * 60 * 60_000;

const AUTHORITY_SCHEMA_VERSION = "1";
const AUTHORITY_META_COLUMNS = ["key", "value"];
const AUTHORITY_SESSION_COLUMNS = [
  "id",
  "request_token",
  "membership_version",
  "created_at",
  "last_used_at",
  "user_agent_label",
  "ip_label",
];

export type AuthoritySession = {
  id: string;
  requestToken: string;
  membershipVersion: number;
  createdAt: string;
  lastUsedAt: string;
  userAgentLabel: string;
  ipLabel: string;
};

/** What an owner may see of their own session: no id and no request token. */
export type SessionSummary = {
  /** Names the session for revocation. See `sessionHandle`. */
  handle: string;
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
  device: string;
};

// Written this way round so an unreadable creation time counts as expired.
function isExpired(createdAt: string): boolean {
  return !(Date.now() - Date.parse(createdAt) < SESSION_TTL_MS);
}

/**
 * A one-way name for a session. The session id is half of a credential and cannot
 * be recovered from this, so it can be shown to the session's owner.
 */
export async function sessionHandle(sessionId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`eventforge-session-handle:${sessionId}`),
  );
  return Array.from(new Uint8Array(digest, 0, 16), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type AuthorityValidation =
  | { ok: true; session: AuthoritySession; epoch: number }
  | { ok: false; reason: "unknown" | "blocked" | "stale" | "quarantined" };

export type AuthorityStorageSnapshot = {
  tables: string[];
  metaColumns: string[];
  sessionColumns: string[];
  metadata: Record<string, string>;
};

export type AuthorityStorageDisposition = "initialize" | "ready" | "quarantine";

function hasExactColumns(actual: string[], expected: string[]): boolean {
  return actual.length === expected.length && expected.every((column) => actual.includes(column));
}

/** Pure schema decision used by startup and tests to keep corruption handling deterministic. */
export function authorityStorageDisposition(
  snapshot: AuthorityStorageSnapshot,
): AuthorityStorageDisposition {
  const expectedTables = ["authority_meta", "sessions"];
  if (snapshot.tables.length === 0) return "initialize";
  if (
    snapshot.tables.length !== expectedTables.length ||
    !expectedTables.every((table) => snapshot.tables.includes(table)) ||
    !hasExactColumns(snapshot.metaColumns, AUTHORITY_META_COLUMNS) ||
    !hasExactColumns(snapshot.sessionColumns, AUTHORITY_SESSION_COLUMNS)
  )
    return "quarantine";

  const epoch = Number(snapshot.metadata.epoch);
  if (
    snapshot.metadata.schema_version !== AUTHORITY_SCHEMA_VERSION ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    !["0", "1"].includes(snapshot.metadata.blocked ?? "") ||
    !["0", "1"].includes(snapshot.metadata.quarantined ?? "")
  )
    return "quarantine";
  return "ready";
}

export function authorityObjectName(canonicalUserId: string): string {
  if (
    canonicalUserId.length === 0 ||
    canonicalUserId.length > 128 ||
    canonicalUserId !== canonicalUserId.trim()
  )
    throw new Error("canonical user identifier is invalid");
  return `identity:${canonicalUserId}`;
}

/** Production wiring must always resolve the namespace through this one-user selector. */
export function sessionAuthorityFor<T>(
  env: { IDENTITY_AUTHORITY: { getByName(name: string): T } },
  canonicalUserId: string,
): T {
  return env.IDENTITY_AUTHORITY.getByName(authorityObjectName(canonicalUserId));
}

/** One deterministic object per canonical user. It never authorizes D1 membership itself. */
export class SessionAuthority extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => this.initializeStorage());
  }

  private tableColumns(table: "authority_meta" | "sessions"): string[] {
    return this.ctx.storage.sql
      .exec<{ name: string }>(`PRAGMA table_info(${table})`)
      .toArray()
      .map((column) => column.name);
  }

  private storageSnapshot(): AuthorityStorageSnapshot {
    const tables = this.ctx.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('authority_meta', 'sessions') ORDER BY name",
      )
      .toArray()
      .map((table) => table.name);
    if (!tables.includes("authority_meta") || !tables.includes("sessions"))
      return { tables, metaColumns: [], sessionColumns: [], metadata: {} };

    const metadata = Object.fromEntries(
      this.ctx.storage.sql
        .exec<{ key: string; value: string }>(
          "SELECT key, value FROM authority_meta WHERE key IN ('schema_version', 'epoch', 'blocked', 'quarantined')",
        )
        .toArray()
        .map((row) => [row.key, row.value]),
    );
    return {
      tables,
      metaColumns: this.tableColumns("authority_meta"),
      sessionColumns: this.tableColumns("sessions"),
      metadata,
    };
  }

  private initializeStorage(): void {
    const disposition = authorityStorageDisposition(this.storageSnapshot());
    if (disposition === "ready") return;

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS authority_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
      if (disposition === "quarantine") {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO authority_meta (key, value) VALUES ('quarantined', '1')",
        );
        return;
      }
      this.ctx.storage.sql.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY, request_token TEXT NOT NULL, membership_version INTEGER NOT NULL,
          created_at TEXT NOT NULL, last_used_at TEXT NOT NULL, user_agent_label TEXT NOT NULL,
          ip_label TEXT NOT NULL
        );
      `);
      this.ctx.storage.sql.exec(
        "INSERT INTO authority_meta (key, value) VALUES ('schema_version', ?), ('epoch', '0'), ('blocked', '0'), ('quarantined', '0')",
        AUTHORITY_SCHEMA_VERSION,
      );
    });

    if (
      disposition === "initialize" &&
      authorityStorageDisposition(this.storageSnapshot()) !== "ready"
    ) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO authority_meta (key, value) VALUES ('quarantined', '1')",
      );
    }
  }

  private meta(key: string): string {
    return (
      this.ctx.storage.sql
        .exec<{ value: string }>("SELECT value FROM authority_meta WHERE key = ?", key)
        .one()?.value ?? ""
    );
  }

  private assertHealthy(): void {
    if (this.meta("quarantined") === "1") throw new Error("session authority quarantined");
  }

  async create(session: AuthoritySession): Promise<number> {
    this.assertHealthy();
    if (this.meta("blocked") === "1") throw new Error("session authority blocked");
    this.ctx.storage.sql.exec(
      "INSERT INTO sessions (id,request_token,membership_version,created_at,last_used_at,user_agent_label,ip_label) VALUES (?,?,?,?,?,?,?)",
      session.id,
      session.requestToken,
      session.membershipVersion,
      session.createdAt,
      session.lastUsedAt,
      session.userAgentLabel,
      session.ipLabel,
    );
    return Number(this.meta("epoch"));
  }

  async validate(
    sessionId: string,
    requestToken: string,
    membershipVersion: number,
  ): Promise<AuthorityValidation> {
    if (this.meta("quarantined") === "1") return { ok: false, reason: "quarantined" };
    if (this.meta("blocked") === "1") return { ok: false, reason: "blocked" };
    const session = this.ctx.storage.sql
      .exec<{
        id: string;
        request_token: string;
        membership_version: number;
        created_at: string;
        last_used_at: string;
        user_agent_label: string;
        ip_label: string;
      }>("SELECT * FROM sessions WHERE id = ?", sessionId)
      // Not one(): a revoked or unknown session is an expected answer, not a fault.
      .toArray()[0];
    if (!session || session.request_token !== requestToken) return { ok: false, reason: "unknown" };
    if (isExpired(session.created_at)) {
      this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id = ?", sessionId);
      return { ok: false, reason: "unknown" };
    }
    if (session.membership_version !== membershipVersion) return { ok: false, reason: "stale" };
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec("UPDATE sessions SET last_used_at = ? WHERE id = ?", now, sessionId);
    return {
      ok: true,
      epoch: Number(this.meta("epoch")),
      session: {
        id: session.id,
        requestToken: session.request_token,
        membershipVersion: session.membership_version,
        createdAt: session.created_at,
        lastUsedAt: now,
        userAgentLabel: session.user_agent_label,
        ipLabel: session.ip_label,
      },
    };
  }

  /** Revoke-first: block and rotate before D1 changes. A failed D1 write intentionally stays blocked. */
  async beginRevocation(): Promise<number> {
    this.assertHealthy();
    const epoch = Number(this.meta("epoch")) + 1;
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO authority_meta (key, value) VALUES ('blocked', '1'), ('epoch', ?)",
      String(epoch),
    );
    return epoch;
  }

  async allowOnlyMembershipVersion(version: number): Promise<void> {
    this.assertHealthy();
    if (!Number.isSafeInteger(version) || version < 1)
      throw new Error("membership version is invalid");
    this.ctx.storage.sql.exec("DELETE FROM sessions WHERE membership_version <> ?", version);
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO authority_meta (key, value) VALUES ('blocked', '0')",
    );
  }

  async revoke(sessionId?: string): Promise<void> {
    this.assertHealthy();
    if (sessionId) this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id = ?", sessionId);
    else this.ctx.storage.sql.exec("DELETE FROM sessions");
  }

  /** The rows of the sessions that would still validate, newest first. */
  private usable(membershipVersion: number) {
    this.assertHealthy();
    return this.ctx.storage.sql
      .exec<{ id: string; created_at: string; last_used_at: string; user_agent_label: string }>(
        "SELECT id, created_at, last_used_at, user_agent_label FROM sessions WHERE membership_version = ? ORDER BY created_at DESC",
        membershipVersion,
      )
      .toArray()
      .filter((session) => !isExpired(session.created_at));
  }

  /** The sessions that would still validate, newest first. */
  async list(currentSessionId: string, membershipVersion: number): Promise<SessionSummary[]> {
    return Promise.all(
      this.usable(membershipVersion).map(async (session) => ({
        handle: await sessionHandle(session.id),
        current: session.id === currentSessionId,
        createdAt: session.created_at,
        lastUsedAt: session.last_used_at,
        device: session.user_agent_label,
      })),
    );
  }

  /** Closes the usable session with this handle, if there is one. */
  async revokeByHandle(
    handle: string,
    currentSessionId: string,
    membershipVersion: number,
  ): Promise<{ revoked: number; current: boolean }> {
    for (const session of this.usable(membershipVersion)) {
      if ((await sessionHandle(session.id)) !== handle) continue;
      this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id = ?", session.id);
      return { revoked: 1, current: session.id === currentSessionId };
    }
    return { revoked: 0, current: false };
  }

  /** Closes every session but one, and returns how many usable ones it closed. */
  async revokeOthers(keepSessionId: string, membershipVersion: number): Promise<number> {
    if (!keepSessionId) throw new Error("session to keep is required");
    // Nothing is awaited between the count and the delete, so no request intervenes.
    const others = this.usable(membershipVersion).filter((session) => session.id !== keepSessionId);
    this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id <> ?", keepSessionId);
    return others.length;
  }

  /**
   * Counts the expired sessions among the oldest `limit`, and deletes them when
   * `remove` is set. A quarantined authority is left as it is.
   */
  async purgeExpired(limit: number, remove: boolean): Promise<number> {
    if (this.meta("quarantined") === "1") return 0;
    const expired = this.ctx.storage.sql
      .exec<{ id: string; created_at: string }>(
        "SELECT id, created_at FROM sessions ORDER BY created_at LIMIT ?",
        limit,
      )
      .toArray()
      .filter((session) => isExpired(session.created_at));
    if (remove)
      for (const session of expired)
        this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id = ?", session.id);
    return expired.length;
  }

  /** Recovery must never resurrect credentials from restored storage. */
  async resetAfterRecovery(): Promise<number> {
    const epoch = Number(this.meta("epoch")) + 1;
    this.ctx.storage.sql.exec("DELETE FROM sessions");
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO authority_meta (key, value) VALUES ('epoch', ?), ('blocked', '0'), ('quarantined', '0'), ('schema_version', '1')",
      String(epoch),
    );
    return epoch;
  }
}
