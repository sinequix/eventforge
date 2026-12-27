import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, explainDecisionError } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.eventforgeDesktop;
});

describe("console API", () => {
  it("loads dashboard events from the configured control plane", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify([]), { status: 200 })),
    );
    await expect(api.events()).resolves.toEqual([]);
  });

  it("rejects a response that does not satisfy the runtime event contract", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify([{ id: "event-1" }]), { status: 200 })),
    );
    await expect(api.events()).rejects.toThrow("event.provider");
  });

  it("preserves the HTTP status in a typed error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("stale decision", { status: 409 })),
    );
    const operation = api.decideAction("action-1", true);
    await expect(operation).rejects.toMatchObject({ status: 409, message: "stale decision" });
  });

  it("lets the server derive reviewer identity and sends an idempotency key", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await api.decideAction("action/1", true);
    const [url, init] = fetch.mock.calls[0] as [URL, RequestInit];
    expect(url.pathname).toBe("/actions/action%2F1/decision");
    expect(JSON.parse(String(init.body))).toEqual({ approved: true });
    expect(new Headers(init.headers).get("idempotency-key")).toMatch(/^action:action\/1:/);
  });

  it("sends the reviewed version and the reason with a decision", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await api.decideAction("action-1", false, { version: 3, reason: "Out of scope" });
    const [, init] = fetch.mock.calls[0] as [URL, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      approved: false,
      version: 3,
      reason: "Out of scope",
    });
  });

  it("keeps the proposal fields a reviewer needs", async () => {
    const action = {
      id: "action-1",
      title: "Patch CI",
      type: "custom",
      risk: "low",
      status: "pending",
      requiredCapabilities: [],
      version: 2,
      policyVersion: 4,
      expiresAt: "2026-07-19T12:00:00.000Z",
      resources: { provider: "github", repository: "acme/app" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify([action]), { status: 200 })),
    );
    await expect(api.actions()).resolves.toEqual([action]);
  });

  it.each([
    [409, "Action does not match the current policy. Reject it instead.", "approve", /policy/],
    [409, "Action is already approved.", "all", /already approved/],
    [409, "Action approval has expired.", "all", /expired/],
    [409, "Action version is 2, not 1.", "all", /changed since you opened it/],
    [409, "Action workflow no longer exists.", "all", /workflow/],
    [403, "Actor cannot decide this workspace action.", "all", /not allowed/],
  ] as const)("explains a %i refusal: %s", (status, error, blocks, message) => {
    const failure = explainDecisionError(new ApiError(JSON.stringify({ error }), status));
    expect(failure.blocks).toBe(blocks);
    expect(failure.message).toMatch(message);
    expect(failure.message).not.toContain("{");
  });

  it.each(["approved", "rejected", "expired"])(
    "says a proposal was %s when that is why the version moved on",
    (state) => {
      const body = { error: "Action version is 2, not 1.", action: { status: state } };
      expect(explainDecisionError(new ApiError(JSON.stringify(body), 409))).toMatchObject({
        message: `This proposal is already ${state}.`,
        blocks: "all",
      });
    },
  );

  it("treats a denial without reasons as a policy denial, and unwraps other errors", () => {
    const denial = { error: "Current policy denies this action.", reasons: [] };
    expect(explainDecisionError(new ApiError(JSON.stringify(denial), 403)).blocks).toBe("approve");
    const missing = { error: "Action not found" };
    expect(explainDecisionError(new ApiError(JSON.stringify(missing), 404)).message).toBe(
      "Action not found",
    );
  });

  it("lists the reasons of a policy denial and leaves rejection open", () => {
    const body = { error: "Current policy denies this action.", reasons: ["Path not allowed"] };
    expect(explainDecisionError(new ApiError(JSON.stringify(body), 403))).toMatchObject({
      reasons: ["Path not allowed"],
      blocks: "approve",
    });
  });

  it.each([
    ["a read", () => api.events(), 10_000],
    ["a write", () => api.decideAction("action-1", true), 120_000],
  ] as const)("gives up on %s that hangs", async (_name, call, limit) => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: URL, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise<Response>(() => {});
      }),
    );
    const outcome = expect(call()).rejects.toThrow("did not respond in time");
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(signal?.aborted).toBe(true);
    vi.useRealTimers();
  });

  it("routes desktop requests through the constrained preload bridge", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, status: 200, body: "[]" });
    window.eventforgeDesktop = {
      localDaemonUrl: "http://127.0.0.1:4311",
      controlPlaneUrl: "http://127.0.0.1:4310",
      platform: "darwin",
      request,
    };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(api.events()).resolves.toEqual([]);
    expect(request).toHaveBeenCalledWith("/events", expect.objectContaining({ method: undefined }));
    expect(fetch).not.toHaveBeenCalled();
  });

  const blocked = {
    id: "forge-1",
    prompt: "Read process.env for me",
    status: "rejected",
    requestedScopes: ["events:read"],
    validation: { passed: false, findings: ["src/connector.ts: blocked pattern"] },
    generatedFiles: [{ path: "src/connector.ts", content: "export {};" }],
  };

  function answer(status: number, body: unknown) {
    const fetch = vi
      .fn()
      .mockImplementation(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("returns the blocked Forge job that a 422 carries", async () => {
    answer(422, blocked);
    await expect(api.forge(blocked.prompt)).resolves.toEqual(blocked);
  });

  it.each([
    [400, { error: "invalid prompt" }, "Invalid prompt."],
    [403, { error: "Cannot forge in another workspace." }, "Cannot forge in another workspace."],
    [422, { error: "unprocessable" }, "Unprocessable."],
  ])("rejects a Forge response with status %i and no job", async (status, body, message) => {
    answer(status, body);
    await expect(api.forge("Build a connector")).rejects.toMatchObject({ status, message });
  });

  it("submits multiline and emoji prompts under a key that is stable for a retry", async () => {
    const fetch = answer(201, { ...blocked, status: "validated" });
    const prompt = "Connect Linear to GitHub 🚀\nthen open a pull request";
    await api.forge(prompt);
    await api.forge(prompt);
    await api.forge("Connect Sentry to GitHub");

    const sent = fetch.mock.calls.map(([, init]) => init as RequestInit);
    const keys = sent.map((init) => new Headers(init.headers).get("idempotency-key"));
    expect(keys[0]).toMatch(/^forge:[0-9a-f]{64}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(JSON.parse(String(sent[0]!.body))).toEqual({ prompt });
  });
});
