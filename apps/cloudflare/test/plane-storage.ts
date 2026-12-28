// Runs the real WorkspacePlane over an in-memory SQLite database.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { WorkspacePlane, type PlaneRequest } from "../src/workspace-plane.js";
import { sqliteD1 } from "./sqlite-d1.js";

export const WORKSPACE = "ws-one";

export const MODEL_ANSWER = {
  response: {
    summary: "The unit tests fail.",
    findings: ["One assertion fails."],
    risk: "low",
    requestedActions: ["Fix the assertion."],
    validation: ["Run the tests."],
  },
};

type Overrides = {
  ai?: (model: string, input: Record<string, unknown>) => Promise<unknown>;
  AI_WORKSPACE_RUN_LIMIT?: string;
  AI_DAILY_RUN_LIMIT?: string;
  WORKSPACE_EVENT_LIMIT?: string;
};

export function planeHarness({ ai = async () => MODEL_ANSWER, ...limits }: Overrides = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const d1 = sqliteD1("control");
  const state = {
    alarm: null as number | null,
    calls: [] as Record<string, unknown>[],
    failWrites: false,
  };
  const storage = {
    sql: {
      exec: (query: string, ...bindings: SQLInputValue[]) => {
        if (state.failWrites && query.startsWith("insert into records"))
          throw new Error("disk full");
        const rows = sqlite.prepare(query).all(...bindings);
        return { toArray: () => rows };
      },
    },
    transactionSync<T>(run: () => T): T {
      sqlite.exec("begin");
      try {
        const result = run();
        sqlite.exec("commit");
        return result;
      } catch (error) {
        sqlite.exec("rollback");
        throw error;
      }
    },
    getAlarm: async () => state.alarm,
    setAlarm: async (at: number) => void (state.alarm = at),
    deleteAlarm: async () => void (state.alarm = null),
    deleteAll: async () => {
      for (const { name } of sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
        .all())
        sqlite.exec(`drop table "${String(name)}"`);
    },
  };
  const env = {
    AI: {
      run: async (model: string, input: Record<string, unknown>) => {
        state.calls.push(input);
        return ai(model, input);
      },
    },
    AI_MODEL: "test-model",
    AI_WORKSPACE_RUN_LIMIT: "20",
    AI_DAILY_RUN_LIMIT: "500",
    WORKSPACE_EVENT_LIMIT: "1000",
    ...limits,
    CONTROL_DB: d1,
  };
  /** A new instance over the same storage, as after an eviction. */
  const open = async () => {
    let ready: Promise<void> | undefined;
    const ctx = {
      storage,
      blockConcurrencyWhile: (run: () => Promise<void>) => (ready = run()),
    };
    const plane = new WorkspacePlane(ctx as unknown as DurableObjectState, env as unknown as Env);
    await ready;
    return plane;
  };
  return { sqlite, d1, state, env, open };
}

export const call = async (
  plane: WorkspacePlane,
  route: string,
  body?: unknown,
  extra: Partial<PlaneRequest> = {},
) => {
  const [method, path] = route.split(" ") as [string, string];
  // The answer crosses to the Worker as a copy.
  return structuredClone(
    await plane.handle(WORKSPACE, {
      method,
      path,
      query: {},
      ...(body === undefined ? {} : { body }),
      actor: { id: "id-1", name: "ada@example.com", role: "owner" },
      ...extra,
    }),
  );
};

/** A failed GitHub check, as the provider sends it. */
export const failedCheck = (sha = "a".repeat(40), deliveryId: string = crypto.randomUUID()) => ({
  provider: "github" as const,
  topic: "check_run",
  deliveryId,
  payload: {
    action: "completed",
    check_run: { id: deliveryId, name: "test", conclusion: "failure", head_sha: sha },
    repository: { full_name: "acme/app" },
  },
});
