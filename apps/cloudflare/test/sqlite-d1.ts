// A D1 stand-in that runs the real SQL against the real migrations, so tests can
// assert on stored rows. A mock that ignores SQL cannot prove a WHERE clause.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export function sqliteD1(migrations: "control" | "events") {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL(`../migrations/${migrations}/`, import.meta.url);
  for (const file of readdirSync(directory).sort())
    sqlite.exec(readFileSync(new URL(file, directory), "utf8"));

  function statement(sql: string, bindings: SQLInputValue[]) {
    const execute = () => ({
      meta: { changes: Number(sqlite.prepare(sql).run(...bindings).changes) },
    });
    return {
      bind: (...values: SQLInputValue[]) => statement(sql, values),
      first: async () => sqlite.prepare(sql).get(...bindings) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...bindings) }),
      run: async () => execute(),
      execute,
    };
  }

  return {
    sqlite,
    prepare: (sql: string) => statement(sql, []),
    // Like D1, a batch is one transaction.
    async batch(statements: ReturnType<typeof statement>[]) {
      sqlite.exec("begin");
      try {
        const results = statements.map((entry) => entry.execute());
        sqlite.exec("commit");
        return results;
      } catch (error) {
        sqlite.exec("rollback");
        throw error;
      }
    },
  };
}
