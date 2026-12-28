// Hosted accounts over the real SQL and the real SessionAuthority.
import { handleAuth } from "../src/auth-routes.js";
import { hashToken, sessionCookieValue, type AuthEnv } from "../src/auth.js";
import { authorityStorage } from "./session-storage.js";
import { sqliteD1 } from "./sqlite-d1.js";

export const ANA = "11111111-1111-4111-8111-111111111111";
export const BEN = "33333333-3333-4333-8333-333333333333";
export const EMAIL = "ana@example.com";
export const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const API = "https://api.eventforge.dev";

export type Session = { identityId: string; sessionId: string; requestToken: string };

/** The fields the account routes answer with that tests read. */
type Body = {
  code?: string;
  secret: string;
  otpauthUrl: string;
  recoveryCodes: string[];
  requestToken: string;
  signupEnabled?: boolean;
  mfa: { enrolled: boolean; verifiedAt?: string; recoveryCodesLeft: number };
};

export function accountEnv(overrides: Partial<AuthEnv> = {}) {
  const db = sqliteD1("control");
  const authorities = new Map<string, ReturnType<ReturnType<typeof authorityStorage>["open"]>>();
  const storages = new Map<string, ReturnType<typeof authorityStorage>>();
  const authority = (name: string) => {
    if (!authorities.has(name)) {
      storages.set(name, authorityStorage());
      authorities.set(name, storages.get(name)!.open());
    }
    return authorities.get(name)!;
  };
  const sent: { to: string; text: string }[] = [];
  const env = {
    CONTROL_DB: db,
    ENVIRONMENT: "preview",
    AUTH_CAPTCHA_DISABLED: "true",
    AUTH_CONSOLE_ORIGIN: "https://eventforge.dev",
    SIGNUP_ENABLED: "true",
    PAYLOAD_MASTER_KEY: MASTER_KEY,
    IDENTITY_AUTHORITY: { getByName: authority },
    EMAIL: {
      send: async (message: { to: string; text: string }) => {
        sent.push(message);
      },
    },
    ...overrides,
  } as unknown as AuthEnv;

  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => void pending.push(task) };
  const settle = () => Promise.all(pending);

  const call = async (
    method: "GET" | "POST",
    route: string,
    {
      body,
      session,
      headers = {},
    }: { body?: unknown; session?: Session; headers?: Record<string, string> } = {},
  ) => {
    const url = new URL(`${API}/api/auth/${route}`);
    const response = await handleAuth(
      new Request(url, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(session
            ? {
                cookie: `ef_session=${sessionCookieValue(session.identityId, session.sessionId)}`,
                "x-eventforge-request-token": session.requestToken,
              }
            : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      url,
      ctx,
    );
    await settle();
    const text = await response.text();
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: JSON.parse(text) as Body,
    };
  };

  const rows = <T = Record<string, unknown>>(sql: string, ...values: string[]) =>
    db.sqlite.prepare(sql).all(...values) as T[];
  const count = (table: string) =>
    Number(rows<{ n: number }>(`select count(*) as n from ${table}`)[0]!.n);

  const identity = (id: string, email: string) => {
    const now = new Date().toISOString();
    db.sqlite
      .prepare(
        "insert into identities (id, normalized_email, verified_at, created_at) values (?, ?, ?, ?)",
      )
      .run(id, email, now, now);
  };
  const workspace = (id: string, members: [string, string][]) => {
    const now = new Date().toISOString();
    db.sqlite
      .prepare("insert into workspaces (id, name, created_at) values (?, ?, ?)")
      .run(id, id, now);
    for (const [identityId, role] of members)
      db.sqlite
        .prepare(
          "insert into workspace_memberships (workspace_id, identity_id, role, created_at, updated_at) values (?, ?, ?, ?, ?)",
        )
        .run(id, identityId, role, now, now);
  };
  /** A session as sign-in would leave it, `age` milliseconds old. */
  const signedIn = async (identityId = ANA, age = 0): Promise<Session> => {
    const session = {
      identityId,
      sessionId: crypto.randomUUID(),
      requestToken: crypto.randomUUID(),
    };
    const at = new Date(Date.now() - age).toISOString();
    await authority(`identity:${identityId}`).create({
      id: session.sessionId,
      requestToken: session.requestToken,
      membershipVersion: 1,
      createdAt: at,
      lastUsedAt: at,
      userAgentLabel: "desktop",
      ipLabel: "AR",
    });
    return session;
  };
  const sessions = (identityId: string) =>
    storages.get(`identity:${identityId}`)!.sqlite.prepare("select id from sessions").all().length;
  /** The token of the newest mailed link. */
  const mailedToken = () => /token=([a-f0-9]{64})/.exec(sent.at(-1)!.text)![1]!;

  return {
    env,
    db,
    sent,
    call,
    settle,
    rows,
    count,
    identity,
    workspace,
    signedIn,
    sessions,
    mailedToken,
    hashToken,
  };
}
