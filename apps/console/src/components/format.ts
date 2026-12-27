const UNKNOWN = "unknown time";

/** "5 minutes ago", "3 hours ago", "2 days ago". */
export function relativeTime(value: string, now = Date.now()): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return UNKNOWN;
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const minutes = Math.round((time - now) / 60_000);
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, "hour");
  return format.format(Math.round(hours / 24), "day");
}

export function formatDate(value: string): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return UNKNOWN;
  return new Date(time).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
}
