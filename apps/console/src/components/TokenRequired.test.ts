import { describe, expect, it } from "vitest";
import { needsApiToken } from "./TokenRequired";

describe("a control plane with an API token", () => {
  it("is told apart from a remote plane that wants a session", () => {
    expect(needsApiToken([{ errorStatus: 401, error: "EventForge API token required." }])).toBe(
      true,
    );
    expect(
      needsApiToken([{ errorStatus: 401, error: "Authenticated MFA session required." }]),
    ).toBe(false);
    expect(needsApiToken([{}])).toBe(false);
  });
});
