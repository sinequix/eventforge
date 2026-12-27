import { describe, expect, it } from "vitest";
import { describeFailure } from "./api";

describe("API errors", () => {
  it("words a validation error by field", () => {
    const body = JSON.stringify({
      error: {
        formErrors: [],
        fieldErrors: { prompt: ["String must contain at least 8 character(s)"] },
      },
    });
    expect(describeFailure(400, body)).toBe(
      "The request was not accepted. Prompt: String must contain at least 8 character(s).",
    );
  });

  it("never returns raw JSON or an HTML page", () => {
    expect(describeFailure(429, '{"error":"Agent-run quota exceeded."}')).toBe(
      "Agent-run quota exceeded. Wait a moment and try again.",
    );
    expect(
      describeFailure(500, '{"statusCode":500,"error":"Internal Server Error","message":"Boom"}'),
    ).toBe("Boom.");
    expect(describeFailure(502, "<html>Bad gateway</html>")).toBe(
      "The request failed with status 502.",
    );
    expect(describeFailure(503, '{"code":1}')).toBe("The request failed with status 503.");
  });
});
