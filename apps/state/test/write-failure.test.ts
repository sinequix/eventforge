import { describe, expect, it } from "vitest";
import { writeFailure } from "../src/validation.js";

const answer = async (error: unknown) => {
  const response = writeFailure(error);
  return { status: response.status, body: (await response.json()) as { code?: string } };
};

describe("a write that threw", () => {
  it.each([
    new Error("Durable Object storage operation exceeded timeout"),
    new Error("Network connection lost."),
    new Error("database or disk is full: SQLITE_FULL"),
    "not an error",
  ])("is worth sending again: %s", async (error) => {
    expect(await answer(error)).toMatchObject({
      status: 503,
      body: { code: "STORAGE_UNAVAILABLE" },
    });
  });

  it("is final when the record is too large for the database", async () => {
    expect(await answer(new Error("string or blob too big: SQLITE_TOOBIG"))).toMatchObject({
      status: 422,
      body: { code: "RECORD_TOO_LARGE" },
    });
  });

  it("is final when the record cannot be serialized", async () => {
    expect(await answer(new RangeError("Maximum call stack size exceeded"))).toMatchObject({
      status: 422,
      body: { code: "RECORD_UNSERIALIZABLE" },
    });
  });
});
