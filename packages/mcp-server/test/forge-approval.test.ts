import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventForgeApi } from "../src/client.js";
import { createEventForgeServer } from "../src/server.js";

const forgeId = "00000000-0000-4000-8000-000000000004";
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function connect() {
  const bodies: unknown[] = [];
  const fetchImpl = vi.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  const server = createEventForgeServer(new EventForgeApi({ fetchImpl }));
  const client = new Client({ name: "forge-approval-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return { client, bodies };
}

describe("approve_forge", () => {
  it("refuses an approval that names no reviewed source", async () => {
    const { client, bodies } = await connect();
    const result = await client.callTool({
      name: "approve_forge",
      arguments: { forgeId, approved: true },
    });
    expect(result.isError).toBe(true);
    expect(bodies).toEqual([]);
  });

  it("sends the digest of the reviewed source", async () => {
    const { client, bodies } = await connect();
    const filesDigest = "a".repeat(64);
    await client.callTool({
      name: "approve_forge",
      arguments: { forgeId, approved: true, filesDigest },
    });
    expect(bodies).toEqual([{ approved: true, filesDigest }]);
  });

  it("rejects without a digest", async () => {
    const { client, bodies } = await connect();
    const result = await client.callTool({
      name: "approve_forge",
      arguments: { forgeId, approved: false },
    });
    expect(result.isError).not.toBe(true);
    expect(bodies).toEqual([{ approved: false }]);
  });
});
