// Allowances counted per UTC day in CONTROL_DB, for what costs money or goodwill.

const NEW_FOR_MS = 7 * 24 * 60 * 60_000;

export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

/** Something created in the last seven days, or at a time that cannot be read. */
export const isNew = (createdAt: string | null | undefined, now = new Date()): boolean =>
  !(now.getTime() - Date.parse(createdAt ?? "") >= NEW_FOR_MS);

/** Takes one. False, counting nothing, when the day's allowance is used up. */
export async function takeDaily(
  db: D1Database,
  name: string,
  limit: number,
  now = new Date(),
): Promise<boolean> {
  if (limit <= 0) return false;
  const taken = await db
    .prepare(
      "insert into daily_usage (day, name, used) values (?, ?, 1) on conflict (day, name) do update set used = used + 1 where used < ?",
    )
    .bind(utcDay(now), name, limit)
    .run();
  return Number(taken.meta.changes ?? 0) > 0;
}

/**
 * Takes one from an allowance the whole service shares. New accounts together may use
 * only half of it, so opening many accounts cannot leave everyone else without.
 */
export async function takeShared(
  db: D1Database,
  name: string,
  limit: number,
  fromNew: boolean,
  now = new Date(),
): Promise<boolean> {
  if (fromNew && !(await takeDaily(db, `${name}:new`, Math.ceil(limit / 2), now))) return false;
  return takeDaily(db, name, limit, now);
}
