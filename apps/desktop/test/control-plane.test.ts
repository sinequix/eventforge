import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createControlPlaneRequest } from "../src/control-plane.js";

const BASE = "http://127.0.0.1:4310";
const TOKEN = "sentinel-api-token-0123456789";

const servers: Server[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
});

async function listen(status: number, headers: Record<string, string> = {}, body = "{}") {
  const received: Array<{ url?: string; headers: IncomingHttpHeaders }> = [];
  const server = createServer((request, response) => {
    received.push({ url: request.url, headers: request.headers });
    response.writeHead(status, headers).end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

function spyFetch() {
  return vi.fn<typeof fetch>(async () => new Response("{}"));
}

/** Everything a caller can observe from one request, including a rejection. */
async function observed(promise: Promise<unknown>): Promise<string> {
  try {
    return JSON.stringify(await promise);
  } catch (error) {
    const { message, stack, cause } = error as Error;
    return `${message}\n${stack}\n${String(cause)}`;
  }
}

describe("control plane origin", () => {
  it.each([
    ["absolute URL", "http://evil.example/events"],
    ["protocol-relative path", "//evil.example/events"],
    ["leading backslash", "/\\evil.example/events"],
    ["double backslash", "\\\\evil.example/events"],
    ["tab before the second slash", "/\t/evil.example/events"],
    ["newline before a backslash", "/\n\\evil.example/events"],
    ["carriage return before the second slash", "/\r/evil.example/events"],
    ["relative path", "events"],
    ["non-string path", 42],
  ])("rejects a %s without sending anything", async (_name, path) => {
    const send = spyFetch();
    const request = createControlPlaneRequest({ baseUrl: BASE, token: TOKEN, fetch: send });
    await expect(request(path, {})).rejects.toThrow("Invalid EventForge API path.");
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    "/events",
    "/memory?q=CI",
    `/actions/${encodeURIComponent("a/b c")}/decision`,
    "/%2F%2Fevil.example/events",
    "/%5C%5Cevil.example/events",
    "/..//evil.example/events",
    "/@evil.example",
  ])("keeps %s on the configured origin", async (path) => {
    const send = spyFetch();
    await createControlPlaneRequest({ baseUrl: BASE, fetch: send })(path, {});
    expect(new URL(String(send.mock.calls[0]?.[0])).origin).toBe(BASE);
  });

  it.each(["file:///tmp/plane", "data:text/plain,x", "http://user:pw@127.0.0.1:4310", "nope"])(
    "refuses to start with the base URL %s",
    (baseUrl) => {
      expect(() => createControlPlaneRequest({ baseUrl })).toThrow(
        "EVENTFORGE_API_URL must be an http or https URL without credentials.",
      );
    },
  );

  it("never follows a redirect to another origin", async () => {
    const other = await listen(200);
    const plane = await listen(302, { location: `${other.url}/stolen` });
    const request = createControlPlaneRequest({ baseUrl: plane.url, token: TOKEN });
    const seen = await observed(request("/events", {}));
    expect(other.received).toHaveLength(0);
    expect(plane.received).toHaveLength(1);
    expect(seen).not.toContain(TOKEN);
    await expect(request("/events", {})).resolves.toMatchObject({ ok: false, status: 302 });
  });
});

describe("request methods", () => {
  it("sends PATCH to switch a workflow on or off", async () => {
    const send = spyFetch();
    const request = createControlPlaneRequest({ baseUrl: BASE, fetch: send });
    await request("/workflows/1c2d-3e4f/enabled", { method: "PATCH", body: '{"enabled":true}' });
    expect(send.mock.calls[0]?.[1]).toMatchObject({ method: "PATCH", body: '{"enabled":true}' });
  });

  it.each([
    ["PATCH", "/workflows/w1"],
    ["PATCH", "/workflows/w1/enabled/extra"],
    ["PATCH", "/workflows/w1/enabled?x=1"],
    ["PATCH", "/workflows/../enabled"],
    ["PATCH", "/actions/a1/decision"],
    ["PUT", "/workflows/w1/enabled"],
    ["DELETE", "/workflows/w1/enabled"],
  ])("refuses %s %s", async (method, path) => {
    const send = spyFetch();
    const request = createControlPlaneRequest({ baseUrl: BASE, fetch: send });
    await expect(request(path, { method })).rejects.toThrow("Unsupported EventForge API method.");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("plain HTTP with a token", () => {
  it.each([
    "http://plane.example:4310",
    "http://192.168.1.10:4310",
    "http://128.0.0.1:4310",
    "http://0.0.0.0:4310",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "http://[::2]:4310",
  ])("refuses to start with %s, without quoting the token", (baseUrl) => {
    let message = "";
    try {
      createControlPlaneRequest({ baseUrl, token: TOKEN });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(
      "EVENTFORGE_API_TOKEN is only sent over plain HTTP to a loopback host. Use https.",
    );
  });

  it.each([
    "http://127.0.0.1:4310",
    "http://127.255.0.9:4310",
    "http://localhost:4310",
    "http://LOCALHOST:4310",
    "http://[::1]:4310",
    "https://plane.example",
  ])("attaches the token for %s", async (baseUrl) => {
    const send = spyFetch();
    await createControlPlaneRequest({ baseUrl, token: TOKEN, fetch: send })("/events", {});
    expect(send.mock.calls[0]?.[1]?.headers).toEqual({ authorization: `Bearer ${TOKEN}` });
  });

  it.each([undefined, "  "])("is not restricted when the token is %j", async (token) => {
    const send = spyFetch();
    const request = createControlPlaneRequest({
      baseUrl: "http://plane.example",
      token,
      fetch: send,
    });
    await request("/events", {});
    expect(send.mock.calls[0]?.[1]?.headers).toEqual({});
  });
});

describe("control plane token", () => {
  it("is attached by the main process", async () => {
    const plane = await listen(200);
    await createControlPlaneRequest({ baseUrl: plane.url, token: TOKEN })("/events", {});
    expect(plane.received[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("ignores an authorization header supplied by the renderer", async () => {
    for (const token of [TOKEN, undefined]) {
      const plane = await listen(200);
      await createControlPlaneRequest({ baseUrl: plane.url, token })("/events", {
        headers: { authorization: "Bearer renderer", Authorization: "Bearer renderer" },
      });
      expect(plane.received[0]?.headers.authorization).toBe(token && `Bearer ${token}`);
    }
  });

  it("sends no header for a blank token", async () => {
    const plane = await listen(200);
    await createControlPlaneRequest({ baseUrl: plane.url, token: "  " })("/events", {});
    expect(plane.received[0]?.headers.authorization).toBeUndefined();
  });

  it("is rejected at startup, without being quoted, when it cannot be a header", () => {
    let message = "";
    try {
      createControlPlaneRequest({ baseUrl: BASE, token: `${TOKEN}\nsecond-line` });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("EVENTFORGE_API_TOKEN contains characters that are not allowed.");
  });

  it("does not rewrite response data when it is short", async () => {
    const plane = await listen(200, {}, '{"id":"x"}');
    const request = createControlPlaneRequest({ baseUrl: plane.url, token: "id" });
    await expect(request("/events", {})).resolves.toMatchObject({ body: '{"id":"x"}' });
  });

  it("stays out of responses, errors and logs", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const failing = createControlPlaneRequest({
      baseUrl: BASE,
      token: TOKEN,
      fetch: async () => {
        throw new TypeError(`bad header Bearer ${TOKEN}`, { cause: TOKEN });
      },
    });
    await expect(failing("/events", {})).rejects.toThrow(
      "Unable to reach the EventForge control plane.",
    );
    expect(await observed(failing("/events", {}))).not.toContain(TOKEN);

    const echo = await listen(401, {}, `{"error":"Bearer ${TOKEN} rejected"}`);
    const request = createControlPlaneRequest({ baseUrl: echo.url, token: TOKEN });
    await expect(request("/events", {})).resolves.toEqual({
      ok: false,
      status: 401,
      body: '{"error":"Bearer [redacted] rejected"}',
    });
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
