// Default jsdom origin is http://localhost:3000.
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("loads and sends no analytics on a loopback host", async () => {
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST123456");
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetchMock);
  const { captureEvent, initializeAnalytics } = await import("./analytics");

  await initializeAnalytics();
  captureEvent("waitlist_submit_started");

  expect(window.location.hostname).toBe("localhost");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(document.querySelectorAll("script")).toHaveLength(0);
});

it.each(["localhost", "app.localhost", "127.0.0.1", "127.1.2.3", "[::1]"])(
  "treats %s as loopback",
  async (hostname) => {
    const { isAnalyticsAllowed } = await import("./analytics");

    expect(isAnalyticsAllowed({ hostname, pathname: "/" })).toBe(false);
  },
);

it("allows public pages only", async () => {
  const { isAnalyticsAllowed } = await import("./analytics");
  const hostname = "eventforge.dev";

  for (const pathname of ["/", "/waitlist", "/console-public"])
    expect(isAnalyticsAllowed({ hostname, pathname })).toBe(true);
  for (const pathname of ["/console", "/console/settings"])
    expect(isAnalyticsAllowed({ hostname, pathname })).toBe(false);
});
