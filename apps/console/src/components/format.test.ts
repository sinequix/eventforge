import { describe, expect, it } from "vitest";
import { formatDate, relativeTime } from "./format";

const now = Date.parse("2026-07-18T12:00:00.000Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

describe("time formatting", () => {
  it("moves from minutes to hours and days", () => {
    expect(relativeTime(ago(5), now)).toBe("5 minutes ago");
    expect(relativeTime(ago(180), now)).toBe("3 hours ago");
    expect(relativeTime(ago(2 * 24 * 60), now)).toBe("2 days ago");
  });

  it("does not throw on an invalid date", () => {
    expect(relativeTime("not a date", now)).toBe("unknown time");
    expect(formatDate("")).toBe("unknown time");
  });
});
