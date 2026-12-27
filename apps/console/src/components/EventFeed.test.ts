import { describe, expect, it } from "vitest";
import type { EventItem } from "../api";
import { filterEvents } from "./EventFeed";

const event = (id: string, provider: string, signatureStatus: string): EventItem => ({
  id,
  provider,
  topic: "check_run",
  signatureStatus,
  receivedAt: "2026-07-18T00:00:00.000Z",
  payload: { title: `payload of ${id}` },
});

describe("event filters", () => {
  const events = [event("a", "github", "verified"), event("b", "linear", "unverified")];

  it("combines search, provider and trust", () => {
    expect(filterEvents(events, "", "", "")).toEqual(events);
    expect(filterEvents(events, "PAYLOAD OF B", "", "")).toEqual([events[1]]);
    expect(filterEvents(events, "", "github", "")).toEqual([events[0]]);
    expect(filterEvents(events, "", "github", "unverified")).toEqual([]);
  });
});
