// @vitest-environment-options {"url": "https://eventforge.dev/console"}
import { afterEach, expect, it, vi } from "vitest";

const THIRD_PARTY_SCRIPTS = 'script[src^="https://"]';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

async function openSignInLink(verifyStatus: number) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  window.history.replaceState({}, "", "/console?token=one-time-value&view=all#top");
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);

  const requests: Array<{ url: string; body: string; address: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: string }) => {
      requests.push({ url, body: init?.body ?? "", address: window.location.href });
      if (url === "/api/auth/config") return Response.json({ captchaRequired: false });
      if (url === "/api/auth/verify")
        return Response.json({ detail: "This link has expired." }, { status: verifyStatus });
      return Response.json({ posthogKey: "phc_test", gaMeasurementId: "G-TEST123456" });
    }),
  );

  await import("./main");
  return { root, requests };
}

it.each([
  ["fails", 401, "This link has expired."],
  ["succeeds", 200, "Signed in, but the session could not be read."],
])(
  "keeps the sign-in token out of the address bar when verification %s",
  async (_outcome, status, message) => {
    const { root, requests } = await openSignInLink(status);

    expect(window.location.hostname).toBe("eventforge.dev");
    expect(window.location.search).toBe("?view=all");
    expect(window.location.hash).toBe("#top");

    await vi.waitFor(() => expect(root.textContent).toContain(message));

    const verifications = requests.filter((request) => request.url === "/api/auth/verify");
    expect(verifications.map((request) => request.body)).toEqual([
      JSON.stringify({ token: "one-time-value" }),
    ]);
    expect(requests.filter((request) => request.address.includes("token="))).toEqual([]);
    expect(requests.every((request) => request.url.startsWith("/api/auth/"))).toBe(true);
    expect(document.querySelectorAll(THIRD_PARTY_SCRIPTS)).toHaveLength(0);
  },
);
