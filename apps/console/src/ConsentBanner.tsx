import { useEffect, useRef, useState } from "react";
import { chooseAnalytics, isAnalyticsAllowed } from "./analytics";
import { readConsent, type AnalyticsConsent } from "./consent";

const OPEN_EVENT = "eventforge:analytics-choices";

// Opens the banner again from the privacy notice, so an answer can be changed.
export function openAnalyticsChoices(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export default function ConsentBanner() {
  const [open, setOpen] = useState(() => isAnalyticsAllowed() && readConsent() === undefined);
  const [timesReopened, setTimesReopened] = useState(0);
  const firstButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const reopen = () => {
      setTimesReopened((times) => times + 1);
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, reopen);
    return () => window.removeEventListener(OPEN_EVENT, reopen);
  }, []);

  // Only when the visitor asked for it: on arrival the focus stays on the page.
  useEffect(() => {
    if (timesReopened > 0) firstButton.current?.focus();
  }, [timesReopened]);

  if (!open) return null;

  const choose = (consent: AnalyticsConsent) => {
    setOpen(false);
    chooseAnalytics(consent);
  };

  return (
    <section aria-label="Analytics choices" className="ef-consent">
      <p>
        May we use analytics on these pages to see how they are used? PostHog, Google Analytics and
        Ahrefs would receive data about your visit. Nothing loads unless you accept.{" "}
        <a href="/privacy#analytics">Details</a>
      </p>
      <div className="ef-consent-actions">
        {/* Same weight on both buttons: refusing must be as easy as accepting. */}
        <button onClick={() => choose("denied")} ref={firstButton} type="button">
          Reject
        </button>
        <button onClick={() => choose("granted")} type="button">
          Accept
        </button>
      </div>
    </section>
  );
}
