import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";

const SECRET_DETAIL = "D1_ERROR: no such table: internal_thing";

function env(): Env {
  return {
    ENVIRONMENT: "production",
    AUTH_CAPTCHA_DISABLED: "false",
    CONTROL_DB: {
      prepare: () => {
        throw new Error(SECRET_DETAIL);
      },
    },
  } as unknown as Env;
}

function post(path: string, body: string): Promise<Response> {
  return worker.fetch(
    new Request(`https://api.eventforge.dev${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
    env(),
    { waitUntil: () => {} } as unknown as ExecutionContext,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("a failure inside a route handler", () => {
  it.each([
    ["/v1/waitlist", { email: "person@example.com", consent: true }],
    ["/api/auth/verify", { token: "a".repeat(64) }],
  ])("answers %s with a JSON 500 that hides the cause", async (path, body) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await post(path, JSON.stringify(body));

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    const text = await response.text();
    expect(text).not.toContain("internal_thing");
    const { code, requestId } = JSON.parse(text) as { code: string; requestId: string };
    expect(code).toBe("INTERNAL_ERROR");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    // The same id is logged, so a report from a caller can be traced.
    expect(log.mock.calls.join()).toContain(requestId);
  });
});

describe("a JSON body that is not an object", () => {
  const routes = ["/v1/waitlist", "/api/auth/request", "/api/auth/login", "/api/auth/verify"];
  const bodies = ["null", "[]", "1", '"text"', "true"];

  it.each(routes.flatMap((path) => bodies.map((body) => [path, body] as const)))(
    "is a 400 on %s: %s",
    async (path, body) => {
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await post(path, body);

      expect(response.status).toBe(400);
    },
  );
});
