import { useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowLeft, ArrowUpRight, Check, Mail, ShieldCheck } from "lucide-react";
import { captureEvent } from "./analytics";

type SubmissionState = "idle" | "submitting" | "success" | "error";

const WAITLIST_API_URL =
  import.meta.env.VITE_WAITLIST_API_URL?.trim() || "https://api.eventforge.dev/v1/waitlist";

function isValidWaitlistEmail(value: string): boolean {
  const email = value.trim().toLowerCase();
  return email.length > 0 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function WaitlistForm({ source, idPrefix }: { source: string; idPrefix: string }) {
  const [state, setState] = useState<SubmissionState>("idle");
  const [message, setMessage] = useState("");
  const emailId = `${idPrefix}-email`;
  // The prerendered form must not submit natively before this code runs: that
  // would put the address in the URL.
  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const email = String(form.get("email") ?? "").trim();
    const consent = form.get("consent") === "on";
    const website = String(form.get("website") ?? "");
    if (!isValidWaitlistEmail(email) || !consent) {
      setState("error");
      setMessage(
        !isValidWaitlistEmail(email)
          ? "Enter a valid email address."
          : "Consent is required to join the waitlist.",
      );
      return;
    }
    captureEvent("waitlist_submit_started", { source });
    setState("submitting");
    setMessage("");
    let status: number | undefined;
    let code: string | undefined;
    try {
      const response = await fetch(WAITLIST_API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, consent, website, source }),
      });
      status = response.status;
      const body = (await response.json().catch(() => ({}))) as {
        accepted?: boolean;
        detail?: string;
        code?: string;
      };
      if (typeof body.code === "string" && body.code) code = body.code;
      if (!response.ok || !body.accepted)
        throw new Error(body.detail || "The waitlist is unavailable.");
      setState("success");
      setMessage(
        "You are on the list. We will send the next useful update, not a noisy newsletter.",
      );
      captureEvent("waitlist_submitted");
      formElement.reset();
    } catch (error) {
      const failure =
        error instanceof Error ? error.message : "The waitlist is unavailable. Try again soon.";
      setState("error");
      setMessage(failure);
      captureEvent("waitlist_submit_failed", {
        error: failure,
        ...(status !== undefined ? { status } : {}),
        ...(code ? { code } : {}),
      });
    }
  };

  return (
    <form className="ef-waitlist-form" onSubmit={submit}>
      <label htmlFor={emailId}>Work email</label>
      <input
        id={emailId}
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@company.com"
        required
        maxLength={254}
        disabled={state === "submitting"}
      />
      <label className="ef-waitlist-consent">
        <input name="consent" type="checkbox" required disabled={state === "submitting"} />
        <span>I want launch updates when hosted access opens for new teams.</span>
      </label>
      <label className="ef-honeypot" aria-hidden="true">
        Website
        <input name="website" tabIndex={-1} autoComplete="off" />
      </label>
      <button type="submit" disabled={!ready || state === "submitting"}>
        {state === "submitting" ? "Joining…" : "Join the waitlist"}
        <ArrowUpRight size={16} />
      </button>
      <noscript>
        <p>Joining the waitlist needs JavaScript.</p>
      </noscript>
      <p className={`ef-waitlist-message ef-waitlist-message--${state}`} role="status">
        {message}
      </p>
    </form>
  );
}

export default function WaitlistPage() {
  return (
    <main className="ef-waitlist-page">
      <div className="ef-grain" aria-hidden="true" />
      <header className="ef-waitlist-header">
        <a className="ef-brand" href="/" aria-label="Return to EventForge home">
          <img className="ef-mark" src="/eventforge-mark.svg" alt="" aria-hidden="true" />
          <span>EventForge</span>
        </a>
        <a className="ef-waitlist-back" href="/">
          <ArrowLeft size={15} /> Back home
        </a>
      </header>
      <section className="ef-waitlist-card" aria-labelledby="waitlist-title">
        <div className="ef-eyebrow">
          <Mail size={14} /> Waitlist
        </div>
        <h1 id="waitlist-title">
          Bring your event stream
          <br />
          <em>under one roof.</em>
        </h1>
        <p>
          Sign-in is live for invited workspaces. New accounts are closed. Leave a work email and we
          will send the next useful update, not a noisy newsletter.
        </p>
        <WaitlistForm idPrefix="waitlist" source="direct" />
        <div className="ef-waitlist-trust">
          <ShieldCheck size={17} /> No password. No payloads. We store your email address, when you
          consented, which page you used and a hash of your IP address.
        </div>
        <a
          className="ef-waitlist-local"
          href="https://github.com/sinequix/eventforge"
          target="_blank"
          rel="noreferrer"
        >
          Prefer local-first? Install EventForge now <Check size={15} />
        </a>
      </section>
    </main>
  );
}
