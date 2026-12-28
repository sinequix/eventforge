import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

declare const jsdom: { reconfigure: (options: { url: string }) => void };

const forgetScript = readFileSync("public/forget-sign-in.js", "utf8");
const answer = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

// A fresh module, as after a reload.
async function load(token?: string) {
  sessionStorage.clear();
  vi.resetModules();
  const { REQUEST_TOKEN_KEY } = await import("./SignInPage");
  if (token) sessionStorage.setItem(REQUEST_TOKEN_KEY, token);
  vi.resetModules();
  return { ...(await import("./SignInPage")), REQUEST_TOKEN_KEY };
}

beforeEach(() => {
  jsdom.reconfigure({ url: "https://eventforge.dev/console" });
  answer.mockReset();
  vi.stubGlobal("fetch", answer);
});

it("resumes the session with the token this tab kept", async () => {
  const page = await load("kept");
  answer.mockResolvedValue(Response.json({ identity: { id: "a" } }));
  expect(page.canResumeSession()).toBe(true);
  expect(await page.resumeSession()).toEqual({ identity: { id: "a" } });
  expect(answer.mock.calls[0]![1]!.headers).toEqual({ "x-eventforge-request-token": "kept" });
});

it("has nothing to resume without a token", async () => {
  expect((await load()).canResumeSession()).toBe(false);
});

it("lets a new sign-in link win over the kept token", async () => {
  const page = await load("kept");
  jsdom.reconfigure({ url: "https://eventforge.dev/console?token=abc" });
  page.captureSignInToken();
  expect(page.canResumeSession()).toBe(false);
});

it("drops the token of an ended session, and keeps it when the service fails", async () => {
  const page = await load("kept");
  answer.mockResolvedValue(new Response("", { status: 502 }));
  await expect(page.resumeSession()).rejects.toThrow();
  expect(sessionStorage.getItem(page.REQUEST_TOKEN_KEY)).toBe("kept");
  answer.mockResolvedValue(new Response("", { status: 401 }));
  expect(await page.resumeSession()).toBeUndefined();
  expect(sessionStorage.getItem(page.REQUEST_TOKEN_KEY)).toBeNull();
  expect(page.getRequestToken()).toBeUndefined();
});

it.each([
  ["/console", "kept"],
  ["/console/runs", "kept"],
  ["/", null],
  ["/privacy", null],
  ["/console-tour", null],
])("the first script of %s leaves the token as %s", async (path, expected) => {
  const { REQUEST_TOKEN_KEY } = await load("kept");
  jsdom.reconfigure({ url: `https://eventforge.dev${path}` });
  new Function(forgetScript)();
  expect(sessionStorage.getItem(REQUEST_TOKEN_KEY)).toBe(expected);
});

it("loads that script first, and lets nothing run before it", () => {
  const page = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
  const first = page.querySelector("script")!;
  // No async, defer or type: any of them would let a later script run before it.
  expect(first.outerHTML).toBe('<script src="/forget-sign-in.js"></script>');
});
