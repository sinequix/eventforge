// Tells the operator when a limit the whole service shares is nearly or fully used, which
// is what abuse of open sign-up looks like. Checked on the schedule rather than on each
// request, so a flood of refused requests costs nothing more here.

import { type AuthEnv, mailLimit } from "./auth.js";
import { takeDaily, utcDay } from "./daily-usage.js";
import { signupLimit } from "./signup.js";
import { limitOf } from "./workspace-plane.js";

const DAY_MS = 24 * 60 * 60_000;
/** Highest first: only the highest level reached is reported. */
const LEVELS = [100, 80] as const;

export type AlertEnv = Pick<
  AuthEnv,
  "CONTROL_DB" | "EMAIL" | "AUTH_MAIL_FROM" | "SIGNUP_DAILY_LIMIT" | "MAIL_DAILY_LIMIT"
> & {
  AI_DAILY_RUN_LIMIT?: string;
  /** Where alerts are sent. Unset, they are only logged. */
  OPERATOR_ALERT_EMAIL?: string;
};

type Usage = { name: string; label: string; used: number; limit: number };

async function readUsage(env: AlertEnv, now: Date): Promise<Usage[]> {
  const [daily, signups] = await Promise.all([
    env.CONTROL_DB.prepare(
      "select name, used from daily_usage where day = ? and name in ('runs', 'runs:new', 'mail', 'mail:new')",
    )
      .bind(utcDay(now))
      .all<{ name: string; used: number }>(),
    // Sign-ups are counted over the last 24 hours, as their limit is.
    env.CONTROL_DB.prepare("select count(*) as used from signup_attempts where created_at > ?")
      .bind(new Date(now.getTime() - DAY_MS).toISOString())
      .first<{ used: number }>(),
  ]);
  const used = (name: string) => Number(daily.results.find((row) => row.name === name)?.used ?? 0);
  const runs = limitOf(env.AI_DAILY_RUN_LIMIT);
  const mail = mailLimit(env);
  const half = (limit: number) => Math.ceil(limit / 2);
  return [
    {
      name: "signups",
      label: "Sign-up requests in 24 hours",
      used: Number(signups?.used ?? 0),
      limit: signupLimit(env),
    },
    { name: "runs", label: "Investigations today", used: used("runs"), limit: runs },
    {
      name: "runs:new",
      label: "Investigations today, new workspaces",
      used: used("runs:new"),
      limit: half(runs),
    },
    { name: "mail", label: "Sign-in links today", used: used("mail"), limit: mail },
    {
      name: "mail:new",
      label: "Sign-in links today, new accounts",
      used: used("mail:new"),
      limit: half(mail),
    },
  ];
}

/** Reports each limit once a UTC day at 80% and once when it is used up. */
export async function alertOnLimits(env: AlertEnv, now = new Date()): Promise<void> {
  const due: (Usage & { claim: string })[] = [];
  for (const usage of await readUsage(env, now)) {
    // A limit of zero is a switch someone turned off.
    if (usage.limit <= 0) continue;
    const level = LEVELS.find((percent) => usage.used * 100 >= usage.limit * percent);
    if (!level) continue;
    const claim = `alert:${usage.name}:${level}`;
    // The claim is what makes it once a day, also when two runs overlap.
    if (await takeDaily(env.CONTROL_DB, claim, 1, now)) due.push({ ...usage, claim });
  }
  if (due.length === 0) return;

  for (const { name, used, limit } of due)
    console.error(
      JSON.stringify({ event: "daily_limit_alert", limit: name, used, allowed: limit }),
    );

  const to = env.OPERATOR_ALERT_EMAIL?.trim();
  if (!to || !env.EMAIL) return;
  const lines = due.map(
    ({ label, used, limit }) =>
      `${label}: ${used} of ${limit}${used >= limit ? ". Further requests are refused." : "."}`,
  );
  try {
    await env.EMAIL.send({
      to,
      from: { email: env.AUTH_MAIL_FROM ?? "no-reply@mail.eventforge.dev", name: "EventForge" },
      subject: due.some(({ used, limit }) => used >= limit)
        ? "EventForge: a daily limit was reached"
        : "EventForge: a daily limit is nearly reached",
      text: `${lines.join("\n")}\n`,
      html: lines.map((line) => `<p>${line}</p>`).join(""),
    });
  } catch (error) {
    // Released, so the next scheduled run tries again.
    await env.CONTROL_DB.batch(
      due.map(({ claim }) =>
        env.CONTROL_DB.prepare("delete from daily_usage where day = ? and name = ?").bind(
          utcDay(now),
          claim,
        ),
      ),
    );
    throw error;
  }
}
