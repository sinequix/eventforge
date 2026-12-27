import { describe, expect, it } from "vitest";
import worker from "../src/index.js";

describe("an MCP body that is not one JSON-RPC message", () => {
  // Arrays are JSON-RPC batches, which protocol revision 2025-06-18 removed.
  it.each(["null", "[]", '[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]', "1", '"x"', "true"])(
    "is an invalid request: %s",
    async (body) => {
      const response = await worker.fetch(
        new Request("https://api.eventforge.dev/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
        { ENVIRONMENT: "production" } as unknown as Env,
        { waitUntil: () => {} } as unknown as ExecutionContext,
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid request." },
      });
    },
  );
});
