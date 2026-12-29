import { isLoopbackHost } from "../scripts/analytics-rules.mjs";
import { readConsent, saveConsent, type AnalyticsConsent } from "./consent";

type AnalyticsProperties = Record<string, string | number | boolean | undefined>;
type PublicAnalyticsConfig = {
  posthogKey?: string;
  posthogHost?: string;
  gaMeasurementId?: string;
};

type AnalyticsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
};

const fallbackConfig: Required<PublicAnalyticsConfig> = {
  posthogKey: import.meta.env.VITE_POSTHOG_KEY?.trim() || "",
  posthogHost: (import.meta.env.VITE_POSTHOG_HOST?.trim() || "https://us.i.posthog.com").replace(
    /\/$/,
    "",
  ),
  gaMeasurementId: import.meta.env.VITE_GA_MEASUREMENT_ID?.trim() || "",
};
let analyticsConfig = fallbackConfig;

let anonymousId: string | undefined;

const ANONYMOUS_ID_KEY = "eventforge-anonymous-id";
const FIRST_TOUCH_KEY = "eventforge-first-touch";
const DIRECT = "$direct";

// Events raised while the runtime config is still loading wait here.
const QUEUE_LIMIT = 20;
let loading = false;
let started = false;
const queue: Array<{ event: string; properties: AnalyticsProperties }> = [];

// No analytics on the signed-in console, in the desktop shell or on a developer
// machine. Checked at every send so a later route change is covered too.
export function isAnalyticsAllowed(
  location: Pick<Location, "hostname" | "pathname"> = window.location,
): boolean {
  if (window.eventforgeDesktop) return false;
  const { hostname, pathname } = location;
  if (isLoopbackHost(hostname)) return false;
  return pathname !== "/console" && !pathname.startsWith("/console/");
}

// Nothing is loaded, stored or sent before the visitor accepts.
function mayTrack(): boolean {
  return isAnalyticsAllowed() && readConsent() === "granted";
}

// URL parameters and fragments can carry tokens or addresses, so only the campaign
// names below are recorded, each cut to a bounded length.
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;
const UTM_MAX_LENGTH = 200;

function withoutParameters(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "";
  }
}

function boundedUtm(value: string): string {
  return value.trim().slice(0, UTM_MAX_LENGTH);
}

function campaignParameters(): Array<[(typeof UTM_KEYS)[number], string]> {
  const search = new URLSearchParams(window.location.search);
  return UTM_KEYS.flatMap((key) => {
    const value = boundedUtm(search.get(key) ?? "");
    return value ? [[key, value]] : [];
  });
}

// GA reads the campaign from the page address, so those names stay in it.
function campaignLocation(): string {
  const address = withoutParameters(window.location.href);
  const search = new URLSearchParams(campaignParameters()).toString();
  return search ? `${address}?${search}` : address;
}

type FirstTouchProperties = {
  $initial_referrer?: string;
  $initial_referring_domain?: string;
} & Partial<Record<`$initial_${(typeof UTM_KEYS)[number]}`, string>>;

function getAnonymousId(): string {
  if (anonymousId) return anonymousId;
  try {
    anonymousId = window.localStorage.getItem(ANONYMOUS_ID_KEY) ?? crypto.randomUUID();
    window.localStorage.setItem(ANONYMOUS_ID_KEY, anonymousId);
  } catch {
    anonymousId = crypto.randomUUID();
  }
  return anonymousId;
}

function referringDomain(referrer: string): string | undefined {
  try {
    return new URL(referrer).hostname || undefined;
  } catch {
    return undefined;
  }
}

function readStoredFirstTouch(): FirstTouchProperties | undefined {
  try {
    const raw = window.localStorage.getItem(FIRST_TOUCH_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const stored: FirstTouchProperties = {};
    const record = parsed as Record<string, unknown>;
    // Earlier releases stored whole addresses and unbounded values: clean them here.
    const referrer = record.$initial_referrer;
    if (typeof referrer === "string" && referrer) {
      stored.$initial_referrer = referrer === DIRECT ? DIRECT : withoutParameters(referrer);
    }
    const domain = record.$initial_referring_domain;
    if (typeof domain === "string" && domain) stored.$initial_referring_domain = domain;
    for (const key of UTM_KEYS) {
      const value = record[`$initial_${key}`];
      if (typeof value === "string" && value) stored[`$initial_${key}`] = boundedUtm(value);
    }
    return Object.keys(stored).length > 0 ? stored : undefined;
  } catch {
    return undefined;
  }
}

function firstTouchProperties(referrer: string, domain: string): FirstTouchProperties {
  const stored = readStoredFirstTouch();
  if (stored) return stored;
  const next: FirstTouchProperties = {
    $initial_referrer: referrer,
    $initial_referring_domain: domain,
  };
  for (const [key, value] of campaignParameters()) next[`$initial_${key}`] = value;
  try {
    window.localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify(next));
  } catch {
    // First-touch still goes on this event even if it cannot be persisted.
  }
  return next;
}

function attributionProperties(): Record<string, unknown> {
  const referrer = withoutParameters(document.referrer.trim()) || DIRECT;
  const domain = referrer === DIRECT ? DIRECT : (referringDomain(referrer) ?? DIRECT);
  return {
    $current_url: withoutParameters(window.location.href),
    $host: window.location.host,
    product: "eventforge",
    $referrer: referrer,
    $referring_domain: domain,
    $useragent: navigator.userAgent,
    ...Object.fromEntries(campaignParameters().map(([key, value]) => [`$${key}`, value])),
    $set_once: firstTouchProperties(referrer, domain),
  };
}

function initializeGoogleAnalytics(): void {
  if (!analyticsConfig.gaMeasurementId || document.querySelector("script[data-eventforge-ga]"))
    return;
  const analyticsWindow = window as AnalyticsWindow;
  analyticsWindow.dataLayer = analyticsWindow.dataLayer || [];
  analyticsWindow.gtag = function gtag() {
    // gtag.js requires its commands to be queued as the function's arguments object.
    // eslint-disable-next-line prefer-rest-params
    analyticsWindow.dataLayer?.push(arguments);
  };
  analyticsWindow.gtag("js", new Date());
  analyticsWindow.gtag("config", analyticsConfig.gaMeasurementId, {
    anonymize_ip: true,
    allow_google_signals: false,
    page_title: document.title,
    // Left to itself, gtag records the full address, every parameter included.
    page_location: campaignLocation(),
    page_referrer: withoutParameters(document.referrer),
    send_page_view: false,
  });
  const script = document.createElement("script");
  script.async = true;
  script.dataset.eventforgeGa = "true";
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(analyticsConfig.gaMeasurementId)}`;
  document.head.append(script);
}

// A public identifier: it only names the site in Ahrefs Web Analytics.
const AHREFS_KEY = "Tx2cmkaEeIcHdmDK4+P9Pw";

function initializeAhrefs(): void {
  const script = document.createElement("script");
  script.async = true;
  script.dataset.key = AHREFS_KEY;
  script.src = "https://analytics.ahrefs.com/analytics.js";
  document.head.append(script);
}

export function captureEvent(event: string, properties: AnalyticsProperties = {}): void {
  if (!mayTrack()) return;
  if (loading) {
    if (queue.length < QUEUE_LIMIT) queue.push({ event, properties });
    return;
  }
  const payload = {
    api_key: analyticsConfig.posthogKey,
    event,
    distinct_id: getAnonymousId(),
    properties: {
      ...properties,
      ...attributionProperties(),
    },
  };
  if (analyticsConfig.posthogKey) {
    void fetch(`${analyticsConfig.posthogHost}/capture/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => undefined);
  }

  const analyticsWindow = window as AnalyticsWindow;
  analyticsWindow.gtag?.("event", event, properties);
}

export function initializeAnalytics(): Promise<void> {
  if (typeof window === "undefined" || started || !mayTrack()) return Promise.resolve();
  started = true;
  loading = true;
  return fetch("/analytics-config.json", { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : undefined))
    .then((config: PublicAnalyticsConfig | undefined) => {
      if (config) {
        analyticsConfig = {
          posthogKey: config.posthogKey?.trim() || fallbackConfig.posthogKey,
          posthogHost: (config.posthogHost?.trim() || fallbackConfig.posthogHost).replace(
            /\/$/,
            "",
          ),
          gaMeasurementId: config.gaMeasurementId?.trim() || fallbackConfig.gaMeasurementId,
        };
      }
    })
    .catch(() => undefined)
    .finally(() => {
      loading = false;
      const waiting = queue.splice(0);
      if (!mayTrack()) return;
      initializeAhrefs();
      initializeGoogleAnalytics();
      captureEvent("page_view");
      for (const { event, properties } of waiting) captureEvent(event, properties);
    });
}

function removeAnalyticsData(): void {
  anonymousId = undefined;
  try {
    window.localStorage.removeItem(ANONYMOUS_ID_KEY);
    window.localStorage.removeItem(FIRST_TOUCH_KEY);
  } catch {
    // Without storage there is nothing to remove.
  }
  // Google Analytics sets its cookies on the widest domain it can.
  const domains = ["", `; domain=${window.location.hostname.split(".").slice(-2).join(".")}`];
  for (const cookie of document.cookie.split(";")) {
    const name = cookie.split("=")[0]!.trim();
    if (!/^_ga(_|$)/.test(name)) continue;
    for (const domain of domains) document.cookie = `${name}=; max-age=0; path=/${domain}`;
  }
}

export function chooseAnalytics(consent: AnalyticsConsent): void {
  saveConsent(consent);
  if (consent === "granted") {
    void initializeAnalytics();
    return;
  }
  removeAnalyticsData();
  // A third-party script that is already running can only be stopped by leaving the page.
  if (started) window.location.reload();
}
