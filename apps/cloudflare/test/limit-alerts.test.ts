import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertOnLimits, type AlertEnv } from "../src/limit-alerts.js";
import { sqliteD1 } from "./sqlite-d1.js";

const NOW = new Date("2026-12-28T10:00:00.000Z");
const logged = vi.spyOn(console, "error");

beforeEach(() => void logged.mockReset().mockImplementation(() => undefined));
afterEach(() => void logged.mockReset());

function setup(overrides: Partial<AlertEnv> = {}) {
  const db = sqliteD1("control");
  const send = vi.fn<(message: { to: string; subject: string; text: string }) => Promise<void>>(
    async () => undefined,
  );
  const env = {
    CONTROL_DB: db,
    EMAIL: { send },
    OPERATOR_ALERT_EMAIL: "ops@example.com",
    SIGNUP_DAILY_LIMIT: "10",
    MAIL_DAILY_LIMIT: "100",
    AI_DAILY_RUN_LIMIT: "100",
    ...overrides,
  } as unknown as AlertEnv;
  const use = (name: string, used: number, day = "2026-12-28") =>
    db.sqlite.prepare("insert or replace into daily_usage values (?, ?, ?)").run(day, name, used);
  const signups = (count: number, at: string) => {
    for (let i = 0; i < count; i += 1)
      db.sqlite
        .prepare("insert into signup_attempts values (?, 'h', ?)")
        .run(crypto.randomUUID(), at);
  };
  return { env, send, use, signups };
}

it("says nothing below 80%, or about another day", async () => {
  const { env, send, use, signups } = setup();
  use("mail", 79);
  use("runs", 100, "2026-12-27");
  signups(10, "2026-12-27T09:00:00.000Z");
  await alertOnLimits(env, NOW);
  expect(send).not.toHaveBeenCalled();
  expect(logged).not.toHaveBeenCalled();
});

it("reports each level once a day", async () => {
  const { env, send, use } = setup();
  use("mail", 80);
  for (let i = 0; i < 2; i += 1) await alertOnLimits(env, NOW);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![0]).toMatchObject({
    to: "ops@example.com",
    subject: "EventForge: a daily limit is nearly reached",
    text: "Sign-in links today: 80 of 100.\n",
  });

  use("mail", 100);
  for (let i = 0; i < 2; i += 1) await alertOnLimits(env, NOW);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0].subject).toBe("EventForge: a daily limit was reached");

  use("mail", 100, "2026-12-29");
  await alertOnLimits(env, new Date("2026-12-29T10:00:00.000Z"));
  expect(send).toHaveBeenCalledTimes(3);
});

it("covers sign-ups, investigations and the half that new accounts may use, in one email", async () => {
  const { env, send, use, signups } = setup();
  signups(10, "2026-12-28T09:00:00.000Z");
  use("runs", 85);
  use("mail:new", 50);
  await alertOnLimits(env, NOW);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![0].text).toBe(
    [
      "Sign-up requests in 24 hours: 10 of 10. Further requests are refused.",
      "Investigations today: 85 of 100.",
      "Sign-in links today, new accounts: 50 of 50. Further requests are refused.",
      "",
    ].join("\n"),
  );
  expect(logged).toHaveBeenCalledTimes(3);
});

it("only logs when no address is set", async () => {
  const { env, send, use } = setup({ OPERATOR_ALERT_EMAIL: undefined });
  use("runs", 100);
  await alertOnLimits(env, NOW);
  expect(send).not.toHaveBeenCalled();
  expect(JSON.parse(logged.mock.calls[0]![0] as string)).toEqual({
    event: "daily_limit_alert",
    limit: "runs",
    used: 100,
    allowed: 100,
  });
});

it("tries again on the next run when the email does not leave", async () => {
  const { env, send, use } = setup();
  use("runs", 100);
  send.mockRejectedValueOnce(new Error("mail down"));
  await expect(alertOnLimits(env, NOW)).rejects.toThrow("mail down");
  await alertOnLimits(env, NOW);
  expect(send).toHaveBeenCalledTimes(2);
});

it("ignores a limit that is switched off", async () => {
  const { env, send } = setup({ AI_DAILY_RUN_LIMIT: "0" });
  await alertOnLimits(env, NOW);
  expect(send).not.toHaveBeenCalled();
});
