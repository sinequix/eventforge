export type AnalyticsConsent = "granted" | "denied";

const CONSENT_KEY = "eventforge-analytics-consent";

// Keeps the answer for this page when the browser blocks storage.
let answer: AnalyticsConsent | undefined;

// Undefined means the visitor has not been asked yet, which counts as no.
export function readConsent(): AnalyticsConsent | undefined {
  try {
    const stored = window.localStorage.getItem(CONSENT_KEY);
    if (stored === "granted" || stored === "denied") return stored;
  } catch {
    // Storage can be disabled.
  }
  return answer;
}

export function saveConsent(consent: AnalyticsConsent): void {
  answer = consent;
  try {
    window.localStorage.setItem(CONSENT_KEY, consent);
  } catch {
    // The answer still holds for this page.
  }
}
