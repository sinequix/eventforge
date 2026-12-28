import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getRequestToken = vi.hoisted(() => vi.fn<() => string | undefined>());
vi.mock("../SignInPage", () => ({ getRequestToken }));

import { AccountDialog } from "./AccountDialog";

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();

const sessions = [
  {
    handle: "a".repeat(32),
    current: true,
    createdAt: "2026-07-19T12:00:00.000Z",
    lastUsedAt: "2026-07-20T12:00:00.000Z",
    device: "desktop",
  },
  {
    handle: "b".repeat(32),
    current: false,
    createdAt: "2026-07-18T12:00:00.000Z",
    lastUsedAt: "2026-07-18T13:00:00.000Z",
    device: "mobile",
  },
];

function reply(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function serve(post: () => Promise<Response>) {
  fetchMock.mockImplementation((_path, init) =>
    init.method === "POST" ? post() : reply({ sessions }),
  );
}

const flush = () => act(() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));

const onSignedOut = vi.fn();

async function open() {
  onSignedOut.mockReset();
  act(() => root.render(<AccountDialog onClose={vi.fn()} onSignedOut={onSignedOut} />));
  await flush();
}

function button(label: string): HTMLButtonElement {
  return Array.from(container.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(label),
  )!;
}

function field(autocomplete: string): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(`input[autocomplete="${autocomplete}"]`)!;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function save(next: string, current = "") {
  if (current) type(field("current-password"), current);
  type(field("new-password"), next);
  act(() => button("Save password").click());
  await flush();
}

const posts = () => fetchMock.mock.calls.filter(([, init]) => init.method === "POST");
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? "";

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  getRequestToken.mockReturnValue("request-token");
  fetchMock.mockReset();
  serve(() => reply({ ok: true, revoked: 1, otherSessionsClosed: true }));
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("account security", () => {
  it("lists sessions from the same origin with the request token", async () => {
    await open();
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/auth/sessions");
    expect(init.credentials).toBe("same-origin");
    expect(new Headers(init.headers).get("x-eventforge-request-token")).toBe("request-token");
    expect(container.textContent).toContain("This session");
    expect(container.textContent).toContain("Mobile");
    expect(container.textContent).toContain("Jul 18, 2026");
  });

  it("signs out the other sessions only after confirmation", async () => {
    await open();
    act(() => button("Sign out other sessions").click());
    expect(posts()).toHaveLength(0);
    act(() => button("Confirm sign out").click());
    await flush();

    const [path, init] = posts()[0]!;
    expect(path).toBe("/api/auth/sessions/revoke-all");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(container.textContent).toContain("Signed out 1 other session.");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("signs out one other session after confirmation", async () => {
    serve(() => reply({ ok: true, revoked: 1, current: false }));
    await open();
    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((item) => item.textContent === "Sign out")!
        .click(),
    );
    expect(posts()).toHaveLength(0);
    act(() => button("Confirm").click());
    await flush();
    const [path, init] = posts()[0]!;
    expect(path).toBe("/api/auth/sessions/revoke");
    expect(JSON.parse(String(init.body))).toEqual({ handle: "b".repeat(32) });
    expect(container.textContent).toContain("Signed out that session.");
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("reports the signed-out state after closing its own session", async () => {
    serve(() => reply({ ok: true, revoked: 1, current: true }));
    await open();
    act(() => button("Sign out this session").click());
    act(() => button("Confirm").click());
    await flush();
    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("saves a first password without a current one and clears the fields", async () => {
    await open();
    await save("correct horse battery");
    const [path, init] = posts()[0]!;
    expect(path).toBe("/api/auth/password");
    expect(JSON.parse(String(init.body))).toEqual({ newPassword: "correct horse battery" });
    expect(field("new-password").value).toBe("");
    expect(container.textContent).toContain("Password saved. Other sessions were signed out.");
  });

  it("sends the current password and reports sessions that stayed open", async () => {
    serve(() => reply({ ok: true, otherSessionsClosed: false }));
    await open();
    await save("correct horse battery", "the previous one");
    expect(JSON.parse(String(posts()[0]![1].body))).toEqual({
      currentPassword: "the previous one",
      newPassword: "correct horse battery",
    });
    expect(field("current-password").value).toBe("");
    expect(container.textContent).toContain("other sessions could not be signed out");
  });

  it("replaces a forgotten password without sending a current one", async () => {
    await open();
    type(field("current-password"), "a half-remembered one");
    act(() => button("I forgot my current password").click());
    expect(container.textContent).toContain("Ask for a reset link");
    expect(field("current-password")).toBeNull();
    await save("correct horse battery");
    expect(JSON.parse(String(posts()[0]![1].body))).toEqual({
      newPassword: "correct horse battery",
    });
  });

  it.each([
    ["WEAK_PASSWORD", 400, "Use at least 12 characters."],
    ["CURRENT_PASSWORD_REQUIRED", 400, "already has a password"],
    ["INVALID_CURRENT_PASSWORD", 403, "current password was not accepted"],
    ["RECENT_SIGN_IN_REQUIRED", 403, "Ask for a new reset link"],
    ["PASSWORD_CHANGED", 409, "changed while you were saving"],
    ["UNAUTHENTICATED", 401, "Reload this page"],
  ])("explains %s", async (code, status, expected) => {
    serve(() => reply({ code, detail: "Use at least 12 characters." }, status));
    await open();
    await save("short");
    expect(alertText()).toContain(expected);
    expect(field("new-password").value).toBe("short");
  });

  it("says what to do when the request token is gone", async () => {
    getRequestToken.mockReturnValue(undefined);
    await open();
    expect(alertText()).toContain("Reload this page and sign in again");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
