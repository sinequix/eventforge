// @vitest-environment-options {"url": "https://eventforge.dev/"}
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const indexHtml = readFileSync(resolve("index.html"), "utf8");

type AnalyticsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
};

const memoryStorage = new Map<string, string>();

function installMemoryStorage() {
  const storage: Storage = {
    get length() {
      return memoryStorage.size;
    },
    clear() {
      memoryStorage.clear();
    },
    getItem(key) {
      return memoryStorage.has(key) ? (memoryStorage.get(key) ?? null) : null;
    },
    key(index) {
      return [...memoryStorage.keys()][index] ?? null;
    },
    removeItem(key) {
      memoryStorage.delete(key);
    },
    setItem(key, value) {
      memoryStorage.set(key, String(value));
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

beforeEach(() => {
  installMemoryStorage();
  // Most tests are about what is sent once the visitor has accepted.
  memoryStorage.set("eventforge-analytics-consent", "granted");
});

afterEach(() => {
  memoryStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.querySelectorAll("script").forEach((script) => script.remove());
  delete (window as AnalyticsWindow).dataLayer;
  delete (window as AnalyticsWindow).gtag;
});

describe("Google Analytics initialization", () => {
  it("queues commands using Google's supported arguments-object format", async () => {
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST123456");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("runtime config unavailable")));
    const { initializeAnalytics } = await import("./analytics");

    await initializeAnalytics();

    const analyticsWindow = window as AnalyticsWindow;
    const script = document.querySelector<HTMLScriptElement>("script[data-eventforge-ga]");
    expect(script?.src).toBe("https://www.googletagmanager.com/gtag/js?id=G-TEST123456");
    expect(analyticsWindow.dataLayer).toHaveLength(3);
    expect(Object.prototype.toString.call(analyticsWindow.dataLayer?.[0])).toBe(
      "[object Arguments]",
    );
    expect(Array.from(analyticsWindow.dataLayer?.[1] as ArrayLike<unknown>)).toEqual([
      "config",
      "G-TEST123456",
      expect.objectContaining({
        allow_google_signals: false,
        anonymize_ip: true,
        send_page_view: false,
      }),
    ]);
    expect(Array.from(analyticsWindow.dataLayer?.[2] as ArrayLike<unknown>)).toEqual([
      "event",
      "page_view",
      {},
    ]);
  });

  it("gives Google the page address with the campaign and nothing else", async () => {
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST123456");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("runtime config unavailable")));
    window.history.pushState({}, "", "/waitlist?token=secret&utm_source=hn#part");
    const { initializeAnalytics } = await import("./analytics");

    await initializeAnalytics();

    const config = (window as AnalyticsWindow).dataLayer?.[1] as ArrayLike<unknown>;
    expect(config[2]).toEqual(
      expect.objectContaining({
        page_location: "https://eventforge.dev/waitlist?utm_source=hn",
      }),
    );
  });
});

async function loadAnalytics() {
  return import("./analytics");
}

async function capturePayload(
  event: string,
  properties?: Record<string, string | number | boolean>,
) {
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  vi.stubEnv("VITE_POSTHOG_HOST", "https://us.i.posthog.com");
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const { captureEvent } = await loadAnalytics();
  captureEvent(event, properties);
  const posthogCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/capture/"));
  expect(posthogCalls).toHaveLength(1);
  return JSON.parse(String(posthogCalls[0]?.[1]?.body)) as {
    event: string;
    distinct_id: string;
    properties: Record<string, unknown>;
  };
}

describe("captureEvent attribution", () => {
  it("sends referrer, campaign, user agent and first-touch $set_once", async () => {
    Object.defineProperty(document, "referrer", {
      configurable: true,
      value: "https://news.ycombinator.com/item?id=1",
    });
    window.history.pushState(
      {},
      "",
      "/waitlist?utm_source=hn&utm_medium=social&utm_campaign=launch",
    );
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 EventForgeTest",
    });

    const payload = await capturePayload("waitlist_submit_started", { source: "landing" });

    expect(payload.event).toBe("waitlist_submit_started");
    expect(payload.properties).toEqual(
      expect.objectContaining({
        source: "landing",
        product: "eventforge",
        $host: window.location.host,
        $current_url: "https://eventforge.dev/waitlist",
        $referrer: "https://news.ycombinator.com/item",
        $referring_domain: "news.ycombinator.com",
        $useragent: "Mozilla/5.0 EventForgeTest",
        $utm_source: "hn",
        $utm_medium: "social",
        $utm_campaign: "launch",
        $set_once: {
          $initial_referrer: "https://news.ycombinator.com/item",
          $initial_referring_domain: "news.ycombinator.com",
          $initial_utm_source: "hn",
          $initial_utm_medium: "social",
          $initial_utm_campaign: "launch",
        },
      }),
    );
    expect(JSON.stringify(payload)).not.toContain("?");
  });

  it("records only the five campaign names, from the query, with bounded values", async () => {
    window.history.pushState(
      {},
      "",
      `/features?utm_term=${"a".repeat(500)}&utm_id=7&email=a%40b.test#utm_content=frag`,
    );
    memoryStorage.set(
      "eventforge-first-touch",
      JSON.stringify({ $initial_utm_source: "b".repeat(500), $initial_utm_id: "7" }),
    );

    const payload = await capturePayload("page_view");

    expect(payload.properties.$utm_term).toBe("a".repeat(200));
    expect(payload.properties.$set_once).toEqual({ $initial_utm_source: "b".repeat(200) });
    expect(JSON.stringify(payload)).not.toMatch(/utm_id|frag|b\.test/);
  });

  it("uses $direct when there is no referrer and keeps first-touch across later events", async () => {
    Object.defineProperty(document, "referrer", { configurable: true, value: "" });
    window.history.pushState({}, "", "/");
    const first = await capturePayload("page_view");
    expect(first.properties.$referrer).toBe("$direct");
    expect(first.properties.$referring_domain).toBe("$direct");
    expect(first.properties.$set_once).toEqual({
      $initial_referrer: "$direct",
      $initial_referring_domain: "$direct",
    });

    vi.resetModules();
    Object.defineProperty(document, "referrer", {
      configurable: true,
      value: "https://t.co/later",
    });
    window.history.pushState({}, "", "/waitlist?utm_source=twitter");
    const second = await capturePayload("waitlist_submit_started");
    expect(second.properties.$referrer).toBe("https://t.co/later");
    expect(second.properties.$current_url).toBe("https://eventforge.dev/waitlist");
    expect(second.properties.$utm_source).toBe("twitter");
    expect(second.properties.$set_once).toEqual({
      $initial_referrer: "$direct",
      $initial_referring_domain: "$direct",
    });
  });

  it("removes sign-in tokens from the page URL, referrer and stored first touch", async () => {
    Object.defineProperty(document, "referrer", {
      configurable: true,
      value: "https://eventforge.dev/console?token=in-referrer",
    });
    window.history.pushState({}, "", "/waitlist?token=in-address&utm_source=hn");
    memoryStorage.set(
      "eventforge-first-touch",
      JSON.stringify({ $initial_referrer: "https://eventforge.dev/console?token=stored" }),
    );

    const payload = await capturePayload("page_view");

    expect(JSON.stringify(payload)).not.toContain("token=");
    expect(payload.properties.$referrer).toBe("https://eventforge.dev/console");
    expect(payload.properties.$current_url).toBe("https://eventforge.dev/waitlist");
    expect(payload.properties.$set_once).toEqual({
      $initial_referrer: "https://eventforge.dev/console",
    });
  });
});

describe("events raised while the config loads", () => {
  const sent = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls
      .filter(([url]) => String(url).includes("/capture/"))
      .map(([, init]) => (JSON.parse(String(init.body)) as { event: string }).event);

  it("are kept, bounded, and sent once after the page view", async () => {
    let answer: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn().mockImplementation((url: string) =>
      url === "/analytics-config.json"
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(new Response(null)),
    );
    vi.stubGlobal("fetch", fetchMock);
    window.history.pushState({}, "", "/features");
    const { captureEvent, initializeAnalytics } = await loadAnalytics();

    const ready = initializeAnalytics();
    for (let index = 0; index < 30; index += 1) captureEvent(`event_${index}`);
    expect(sent(fetchMock)).toEqual([]);
    answer(Response.json({ posthogKey: "phc_test" }));
    await ready;

    expect(sent(fetchMock)).toEqual([
      "page_view",
      ...Array.from({ length: 20 }, (_, index) => `event_${index}`),
    ]);
    captureEvent("later");
    expect(sent(fetchMock).at(-1)).toBe("later");
  });
});

describe("analytics routes", () => {
  it("loads and sends nothing on the console, also after client-side navigation", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST123456");
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    window.history.pushState({}, "", "/console");
    const { captureEvent, initializeAnalytics } = await loadAnalytics();

    await initializeAnalytics();
    window.history.pushState({}, "", "/console/settings");
    captureEvent("page_view");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelectorAll("script")).toHaveLength(0);
  });
});

describe("consent", () => {
  function stubNetwork() {
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST123456");
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    window.history.pushState({}, "", "/");
    return fetchMock;
  }
  const scripts = () => [...document.querySelectorAll("script")].map((script) => script.src);

  it("ships no third-party script in the document", () => {
    const page = new DOMParser().parseFromString(indexHtml, "text/html");
    expect([...page.querySelectorAll("script")].map((item) => item.getAttribute("src"))).toEqual([
      "/forget-sign-in.js",
      "/src/main.tsx",
    ]);
  });

  it.each([undefined, "denied", "something else"])(
    "loads, stores and sends nothing when the answer is %s",
    async (stored) => {
      memoryStorage.clear();
      if (stored) memoryStorage.set("eventforge-analytics-consent", stored);
      const before = [...memoryStorage];
      const fetchMock = stubNetwork();
      const { captureEvent, initializeAnalytics } = await loadAnalytics();

      await initializeAnalytics();
      captureEvent("features_page_view");

      expect(fetchMock).not.toHaveBeenCalled();
      expect(scripts()).toEqual([]);
      expect([...memoryStorage]).toEqual(before);
    },
  );

  it("starts every tool once when the visitor accepts", async () => {
    memoryStorage.clear();
    const fetchMock = stubNetwork();
    const { chooseAnalytics } = await loadAnalytics();

    chooseAnalytics("granted");
    chooseAnalytics("granted");

    await vi.waitFor(() =>
      expect(scripts()).toEqual([
        "https://analytics.ahrefs.com/analytics.js",
        "https://www.googletagmanager.com/gtag/js?id=G-TEST123456",
      ]),
    );
    expect(document.querySelector<HTMLScriptElement>("script")!.dataset.key).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/capture/"))).toHaveLength(
      1,
    );
    expect(memoryStorage.get("eventforge-analytics-consent")).toBe("granted");
  });

  it("removes identifiers and cookies when the visitor rejects, and keeps the rest", async () => {
    const fetchMock = stubNetwork();
    memoryStorage.set("eventforge-anonymous-id", "id");
    memoryStorage.set("eventforge-first-touch", "{}");
    memoryStorage.set("eventforge-theme", "dark");
    document.cookie = "_ga=1; path=/; domain=eventforge.dev";
    document.cookie = "_ga_TEST=1; path=/";
    document.cookie = "other=1; path=/";
    const { captureEvent, chooseAnalytics } = await loadAnalytics();

    chooseAnalytics("denied");
    captureEvent("page_view");

    expect(document.cookie).toBe("other=1");
    expect([...memoryStorage]).toEqual([
      ["eventforge-analytics-consent", "denied"],
      ["eventforge-theme", "dark"],
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
