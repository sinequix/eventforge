// @vitest-environment-options {"url": "https://eventforge.dev/console"}
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, explainDecisionError } from "./api";
import { createHostedApi } from "./hosted-api";

const TOKEN_HEADER = "x-eventforge-request-token";

afterEach(() => vi.unstubAllGlobals());

function serve(...answers: Array<() => Response>) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    return answer();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const ok =
  (body: unknown = [], status = 200) =>
  () =>
    Response.json(body, { status });
const refused = (code: string, status = 403) => ok({ error: "Refused.", code }, status);

function hosted(answer = true, token: string | undefined = "request-token") {
  const onUnauthenticated = vi.fn();
  const requireSecondFactor = vi.fn(async () => answer);
  const client = createHostedApi({
    getToken: () => token,
    onUnauthenticated,
    requireSecondFactor,
  });
  return { client, onUnauthenticated, requireSecondFactor };
}

const sent = (fetchMock: ReturnType<typeof serve>, call = 0) =>
  new Headers(fetchMock.mock.calls[call]![1].headers);

describe("the request token", () => {
  it("goes only to the same origin's data API", async () => {
    const fetchMock = serve(ok());
    const { client } = hosted();
    await client.events();
    await client.memory("https://evil.example/?a=1");

    for (const [url, init] of fetchMock.mock.calls) {
      // Paths only, so there is no host to choose.
      expect(url).toMatch(/^\/api\/v1\//);
      expect(init.credentials).toBe("same-origin");
      expect(init.redirect).toBe("error");
    }
    expect(sent(fetchMock).get(TOKEN_HEADER)).toBe("request-token");
  });

  it("keeps an identifier from leaving the API's paths", async () => {
    const fetchMock = serve(ok({ ok: true }));
    const { client } = hosted();
    await expect(client.deleteConnection("..")).rejects.toThrow("not part of the hosted API");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is not sent by the local client, which keeps its own address", async () => {
    const fetchMock = serve(ok());
    await api.events();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("http://127.0.0.1:4310/events");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).has(TOKEN_HEADER)).toBe(false);
  });

  it("sends an idempotency key with a decision, as the local client does", async () => {
    const fetchMock = serve(ok({ ok: true }));
    await hosted().client.decideAction("action-1", true);
    expect(sent(fetchMock).get("idempotency-key")).toMatch(/^action:action-1:/);
  });
});

describe("a lost session", () => {
  it("is reported once for any number of 401 answers", async () => {
    serve(refused("UNAUTHENTICATED", 401));
    const { client, onUnauthenticated, requireSecondFactor } = hosted();
    await expect(client.events()).rejects.toMatchObject({ status: 401 });
    await expect(client.decideForge("f", true)).rejects.toMatchObject({ status: 401 });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
    expect(requireSecondFactor).not.toHaveBeenCalled();
  });

  it("is reported without a request when the page no longer holds the token", async () => {
    const fetchMock = serve(ok());
    const { client, onUnauthenticated } = hosted(true, "");
    await expect(client.events()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the second factor", () => {
  it.each([
    ["MFA_ENROLLMENT_REQUIRED", "enroll"],
    ["MFA_REQUIRED", "verify"],
  ])("answers %s and repeats the action once", async (code, kind) => {
    const fetchMock = serve(refused(code), ok({ ok: true }));
    const { client, requireSecondFactor } = hosted();
    await expect(client.decideAction("action-1", true)).resolves.toEqual({ ok: true });
    expect(requireSecondFactor).toHaveBeenCalledExactlyOnceWith(kind);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not ask twice when the repeated action is refused again", async () => {
    const fetchMock = serve(refused("MFA_REQUIRED"));
    const { client, requireSecondFactor } = hosted();
    const failure = await client.decideAction("action-1", true).catch((error: unknown) => error);
    expect(requireSecondFactor).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(explainDecisionError(failure)).toMatchObject({
      message: expect.stringContaining("authenticator code"),
      blocks: undefined,
    });
  });

  it("leaves the action undone and says so when cancelled", async () => {
    const fetchMock = serve(refused("MFA_REQUIRED"));
    const failure = await hosted(false)
      .client.decideAction("action-1", true)
      .catch((error: unknown) => error);
    expect(fetchMock).toHaveBeenCalledOnce();
    const explained = explainDecisionError(failure);
    expect(explained.message).toContain("Nothing was changed");
    expect(explained.message).not.toContain("not allowed");
    expect(explained.blocks).toBeUndefined();
  });

  it("is not asked for when the role is what refuses", async () => {
    serve(refused("FORBIDDEN"));
    const { client, requireSecondFactor } = hosted();
    const failure = await client.decideAction("action-1", true).catch((error: unknown) => error);
    expect(requireSecondFactor).not.toHaveBeenCalled();
    expect(explainDecisionError(failure).blocks).toBe("all");
  });
});
