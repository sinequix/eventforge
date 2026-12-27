// Runs the real SessionAuthority over an in-memory SQLite database.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { SessionAuthority } from "../src/session-authority.js";

export function authorityStorage() {
  const sqlite = new DatabaseSync(":memory:");
  const exec = (query: string, ...bindings: SQLInputValue[]) => {
    const rows = sqlite.prepare(query).all(...bindings);
    return {
      toArray: () => rows,
      // Like Durable Object storage, one() throws unless there is exactly one row.
      one: () => {
        if (rows.length !== 1) throw new Error(`Expected exactly one row, got ${rows.length}`);
        return rows[0];
      },
    };
  };
  const ctx = {
    storage: { sql: { exec }, transactionSync: <T>(run: () => T) => run() },
    blockConcurrencyWhile: (run: () => Promise<void>) => run(),
  };
  return {
    sqlite,
    /** A new instance over the same storage, as after an eviction. */
    open: () => new SessionAuthority(ctx as unknown as DurableObjectState, {} as Env),
  };
}
