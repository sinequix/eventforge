// @vitest-environment-options {"url": "https://eventforge.dev/console"}
import { afterEach, expect, it, vi } from "vitest";

const THIRD_PARTY_SCRIPTS = 'script[src^="https://"]';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

// A verifyStatus of 0 stands for a request that never reaches the server.
async function openSignInLink(...verifyStatuses: number[]) {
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
      if (url === "/api/auth/verify") {
        const status = verifyStatuses.shift();
        if (!status) throw new TypeError("Failed to fetch");
        return Response.json({ detail: "This link has expired." }, { status });
      }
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

it("offers a retry with the same token when verification cannot reach the server", async () => {
  const { root, requests } = await openSignInLink(0, 401);

  await vi.waitFor(() =>
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("could not be reached"),
  );
  expect(root.textContent).not.toContain("Verifying");
  const retry = [...root.querySelectorAll("button")].find(
    (button) => button.textContent === "Try the sign-in link again",
  )!;
  retry.click();

  await vi.waitFor(() => expect(root.textContent).toContain("This link has expired."));
  expect(
    requests.filter((request) => request.url === "/api/auth/verify").map((request) => request.body),
  ).toEqual(Array(2).fill(JSON.stringify({ token: "one-time-value" })));
  expect(root.textContent).not.toContain("Try the sign-in link again");
  expect(window.location.search).toBe("?view=all");
});
