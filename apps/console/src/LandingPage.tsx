import { useEffect, useRef, useState, type ReactNode } from "react";
import { Mark } from "./Mark";
import {
  ArrowUpRight,
  BellRing,
  Braces,
  Check,
  ChevronDown,
  CircleCheck,
  CircleDotDashed,
  CornerDownRight,
  DatabaseZap,
  FileCheck2,
  Fingerprint,
  Flame,
  Github,
  Gauge,
  GitPullRequest,
  Globe2,
  LockKeyhole,
  Mail,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Star,
  Terminal,
  Waves,
  Workflow,
} from "lucide-react";
import { MCP_TOOLS } from "virtual:eventforge-mcp-tools";
import { WaitlistForm } from "./WaitlistPage";
import { CODEX_INSTALL_COMMAND } from "../scripts/install-command.mjs";

const GITHUB_REPOSITORY = "https://github.com/sinequix/eventforge";
const CONFIGURATION_GUIDE = `${GITHUB_REPOSITORY}/blob/master/workfiles/CONFIGURATION.md`;
const GITHUB_API = "https://api.github.com/repos/sinequix/eventforge";
const HERMES_CATALOG_PR = "https://github.com/NousResearch/hermes-agent/pull/149194";
const HERMES_INSTALL =
  'ln -s "$PWD/plugins/hermes-eventforge" ~/.hermes/plugins/eventforge\nhermes plugins enable eventforge';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      // Missing outside a secure context, which throws here too.
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };

  return (
    <div className="ef-copy">
      <button type="button" aria-label={label} onClick={() => void copy()}>
        Copy
      </button>
      <span role="status">
        {state === "copied" && "Copied"}
        {state === "failed" && "Copy failed. Select the text instead."}
      </span>
    </div>
  );
}

// The header of the public pages. On a narrow screen the links sit behind a
// button; without scripting they stay visible.
export function SiteHeader({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const links = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const nav = links.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    // An in-page anchor does not reload, so close the menu here.
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element).closest("a")) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    nav?.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      nav?.removeEventListener("click", onClick);
    };
  }, [open]);

  return (
    <header className="ef-site-header">
      <a className="ef-brand" href="/" aria-label="EventForge home">
        <Mark />
        <span>EventForge</span>
      </a>
      <button
        type="button"
        className="ef-nav-toggle"
        ref={toggle}
        aria-expanded={open}
        aria-controls="ef-site-nav"
        onClick={() => setOpen(!open)}
      >
        Menu
      </button>
      <nav id="ef-site-nav" aria-label="Primary navigation" data-open={open} ref={links}>
        {children}
      </nav>
    </header>
  );
}

const SIGNATURE_PREFIX = "sha256=";
const HMAC = { name: "HMAC", hash: "SHA-256" };
const SAMPLE_DELIVERY = '{"action":"completed","check_run":{"name":"CI","conclusion":"failure"}}';

function hmacKey(secret: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), HMAC, false, [usage]);
}

export async function signDelivery(secret: string, body: string): Promise<string> {
  const mac = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign"),
    new TextEncoder().encode(body),
  );
  const hex = Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, "0"));
  return SIGNATURE_PREFIX + hex.join("");
}

export async function verifyDelivery(
  secret: string,
  body: string,
  signature: string,
): Promise<boolean> {
  const hex = signature.slice(SIGNATURE_PREFIX.length);
  if (!signature.startsWith(SIGNATURE_PREFIX) || !/^[0-9a-f]{64}$/.test(hex)) return false;
  const mac = Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
  // subtle.verify compares the two codes itself.
  return crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret, "verify"),
    mac,
    new TextEncoder().encode(body),
  );
}

function madeUpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `made-up-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

type DemoDelivery = { body: string; signature: string };
type DemoResult = DemoDelivery & {
  sender: string;
  outcome: "accepted" | "rejected" | "duplicate";
};

// packages/core also recognises a signed delivery by its content, taken from the
// parsed JSON, because the signature does not cover the delivery id.
function contentKey(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body));
  } catch {
    return body;
  }
}

function changedInTransit(body: string): string {
  return body.includes("failure") ? body.replace("failure", "success") : `${body} `;
}

// A simulation for the page only: nothing here is sent or stored.
export function WebhookDemo() {
  const [body, setBody] = useState(SAMPLE_DELIVERY);
  const [result, setResult] = useState<DemoResult | "unsupported" | null>(null);
  const [secret, setSecret] = useState("");

  // What this page has accepted so far, and the last delivery it accepted.
  const received = useRef(new Set<string>());
  const [last, setLast] = useState<DemoDelivery | null>(null);

  const send = async (kind: "signed" | "forged" | "changed" | "repeated") => {
    try {
      // One made-up secret per visit, generated on first use.
      const shared = secret || madeUpSecret();
      setSecret(shared);
      const delivery: DemoDelivery =
        kind === "repeated" && last
          ? last
          : {
              body: kind === "changed" ? changedInTransit(body) : body,
              signature: await signDelivery(kind === "forged" ? madeUpSecret() : shared, body),
            };
      let outcome: DemoResult["outcome"] = "rejected";
      if (await verifyDelivery(shared, delivery.body, delivery.signature)) {
        const key = contentKey(delivery.body);
        outcome = received.current.has(key) ? "duplicate" : "accepted";
        received.current.add(key);
        setLast(delivery);
      }
      const sender = kind === "forged" ? "Someone guessing the secret" : "The provider";
      setResult({ ...delivery, sender, outcome });
    } catch {
      // Web Crypto only exists in secure contexts.
      setResult("unsupported");
    }
  };

  return (
    <section className="ef-demo" id="simulation" aria-labelledby="ef-demo-title">
      <div className="ef-section-heading">
        <span className="ef-section-label">Simulation</span>
        <h2 id="ef-demo-title">Forged or signed?</h2>
        <p>
          This is a simulation that runs in your browser with a made-up secret. Nothing is sent
          anywhere, and it is not the EventForge server.
        </p>
      </div>
      <noscript>
        <p>The simulation needs JavaScript.</p>
      </noscript>
      <label htmlFor="ef-demo-body">Webhook body</label>
      <textarea
        id="ef-demo-body"
        rows={3}
        spellCheck={false}
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
          setResult(null);
        }}
      />
      <div className="ef-demo-actions">
        <button type="button" onClick={() => void send("signed")}>
          Send it signed
        </button>
        <button type="button" onClick={() => void send("forged")}>
          Send it forged
        </button>
        <button type="button" onClick={() => void send("changed")}>
          Change it after signing
        </button>
        <button type="button" disabled={!last} onClick={() => void send("repeated")}>
          Deliver it again
        </button>
      </div>
      <div className="ef-demo-result" role="status">
        {result === "unsupported" && <p>This browser cannot run the simulation.</p>}
        {result && result !== "unsupported" && (
          <>
            <p className={result.outcome === "accepted" ? "ef-demo-accepted" : "ef-demo-rejected"}>
              {result.outcome === "accepted" && "Accepted: the signature matches the secret."}
              {result.outcome === "rejected" &&
                "Rejected: the signature does not match this body and the secret."}
              {result.outcome === "duplicate" &&
                "Duplicate: this signed content already arrived, so nothing new starts, even under another delivery id."}
            </p>
            <p>This body arrived:</p>
            <code>{result.body}</code>
            <p>{result.sender} sent it with this signature:</p>
            <code>x-hub-signature-256: {result.signature}</code>
            <p>
              The receiver&apos;s made-up secret: <code>{secret}</code>
            </p>
          </>
        )}
      </div>
    </section>
  );
}

const howItWorks = [
  {
    marker: "01",
    text: "Point your GitHub, Linear or Sentry webhook at EventForge.",
    icon: Waves,
  },
  {
    marker: "02",
    text: "EventForge checks the signature. Forged events are rejected, unsigned ones are flagged, and only verified events get injected into your agent's context.",
    icon: Fingerprint,
  },
  {
    marker: "03",
    text: "Your agent reads the event and proposes what to do. Anything that writes waits until you approve it.",
    icon: ShieldCheck,
  },
];

const capabilities = [
  {
    label: "01 / Receive",
    title: "Verified ingress",
    text: "Accept signed GitHub, Linear and Sentry webhooks, check each signature against the raw request body, and keep provider identity attached from the first byte.",
    icon: Fingerprint,
    tone: "mint",
    status: "Available self-hosted",
  },
  {
    label: "02 / Understand",
    title: "Operational context",
    text: "In the self-hosted control plane, follow an event through agent investigation, approval, and audit so operators see what happened before choosing what happens next.",
    icon: DatabaseZap,
    tone: "signal",
    status: "Available self-hosted",
  },
  {
    label: "03 / Recover",
    title: "Replay without guesswork",
    text: "Keep delivery history, issue context, evidence, and the approval trail together. Recover a cohort deliberately instead of clicking retry until it works.",
    icon: RotateCcw,
    tone: "violet",
    status: "Foundation shipped",
  },
  {
    label: "04 / React",
    title: "Bounded automation",
    text: "Let diagnostic agents investigate first. Promote reversible reactions only through versioned policy, explicit approval, budgets, and post-action verification.",
    icon: ShieldCheck,
    tone: "orange",
    status: "Foundation shipped",
  },
];

const pricingPlans = [
  {
    name: "Free",
    price: "$0",
    cadence: "forever",
    description: "A complete low-volume reliability loop for developers.",
    volume: "25,000 routed deliveries / month",
    features: [
      "1 seat · 1 production project + dev",
      "3 routes · 3-day payloads",
      "30-day metadata · 1 alert destination",
      "Manual replay · CLI/MCP read",
    ],
  },
  {
    name: "Team",
    price: "$39",
    cadence: "/ month",
    description: "Shared operations for a growing engineering team.",
    volume: "250,000 routed deliveries / month",
    features: [
      "5 seats · unlimited routes",
      "14-day payloads · 90-day metadata",
      "Transforms and issue grouping",
      "Batch replay · 5 alert destinations",
    ],
  },
  {
    name: "Pro",
    price: "$149",
    cadence: "/ month",
    description: "Outcome-aware operations for production systems.",
    volume: "2 million routed deliveries / month",
    features: [
      "15 seats · SLOs and burn-rate policies",
      "30-day payload retention",
      "Schema drift · OpenTelemetry export",
      "Diagnostics · 1,000 reaction runs",
    ],
    featured: true,
  },
  {
    name: "Business",
    price: "$499",
    cadence: "/ month",
    description: "Governance, approvals, and private execution.",
    volume: "10 million routed deliveries / month",
    features: [
      "RBAC · approval workflows · audit export",
      "Private agents · static egress",
      "90-day metadata retention",
      "Support SLA and operating guardrails",
    ],
  },
  {
    name: "Enterprise",
    price: "Custom",
    cadence: "annual",
    description: "Regional, private, and compliance-ready operations.",
    volume: "Contracted delivery bands",
    features: [
      "BYO storage and KMS",
      "Residency · private networking · private edge",
      "Custom retention and audit export",
      "SLA, support, and usage entitlement APIs",
    ],
  },
];

const roadmap = [
  {
    stage: "Gateway",
    title: "Every hook, in and out",
    text: "Signing, rotation, routing, transforms, fan-out, retries, rate limits, circuit breakers, DLQs, and outbound SDKs in one control plane.",
    icon: Globe2,
  },
  {
    stage: "Operations",
    title: "Know when a 2xx still failed",
    text: "Semantic outcome verification, issue grouping, SLOs, anomaly detection, alert compression, blast-radius views, and portable evidence bundles.",
    icon: Gauge,
  },
  {
    stage: "Reactions",
    title: "Act carefully, with proof",
    text: "Read-only diagnosis first; then approval-gated, reversible runbooks with idempotency keys, caps, rollback instructions, and verification.",
    icon: BellRing,
  },
];

type GitHubStats = { stars: number | null; forks: number | null };

const NO_STATS: GitHubStats = { stars: null, forks: null };
const GITHUB_CACHE_KEY = "eventforge-github-stats";
const GITHUB_CACHE_MS = 60 * 60 * 1000;

async function loadGitHubStats(): Promise<GitHubStats> {
  try {
    const cached = JSON.parse(sessionStorage.getItem(GITHUB_CACHE_KEY) ?? "null") as
      (GitHubStats & { at: number }) | null;
    if (cached && Date.now() - cached.at < GITHUB_CACHE_MS) {
      return { stars: cached.stars, forks: cached.forks };
    }
  } catch {
    // Storage can be blocked. Ask GitHub instead.
  }

  let stats = NO_STATS;
  try {
    const response = await fetch(GITHUB_API, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (response.ok) {
      const data = (await response.json()) as { stargazers_count?: number; forks_count?: number };
      stats = { stars: data.stargazers_count ?? 0, forks: data.forks_count ?? 0 };
    }
  } catch {
    // The counts stay blank.
  }

  try {
    // A failure is kept too: the API's limit for anonymous callers is low.
    sessionStorage.setItem(GITHUB_CACHE_KEY, JSON.stringify({ ...stats, at: Date.now() }));
  } catch {
    // Without storage the in-memory promise still limits this page to one request.
  }
  return stats;
}

// Shared by every link on the page. It is never aborted, because one link going
// away must not cancel the answer for the others.
let githubStats: Promise<GitHubStats> | undefined;

function useGitHubStats() {
  const [stats, setStats] = useState(NO_STATS);

  useEffect(() => {
    let active = true;
    githubStats ??= loadGitHubStats();
    void githubStats.then((next) => {
      if (active) setStats(next);
    });
    return () => {
      active = false;
    };
  }, []);

  return stats;
}

function GitHubLink({ compact = false }: { compact?: boolean }) {
  const { stars, forks } = useGitHubStats();
  return (
    <a
      className={compact ? "ef-github-link ef-github-link--compact" : "ef-github-link"}
      href={GITHUB_REPOSITORY}
      target="_blank"
      rel="noreferrer"
    >
      <Github size={compact ? 15 : 17} />
      <span>GitHub</span>
      <span className="ef-github-stat">
        <Star size={12} fill="currentColor" /> {stars === null ? "—" : stars.toLocaleString()}
      </span>
      {!compact && (
        <span className="ef-github-forks">
          {forks === null ? "—" : forks.toLocaleString()} forks
        </span>
      )}
    </a>
  );
}

const principles = [
  {
    marker: "01",
    title: "One event inbox",
    text: "Bring GitHub, Linear and Sentry webhooks into one place instead of asking your team to keep a tab open for each.",
    icon: Waves,
  },
  {
    marker: "02",
    title: "Less noise, more signal",
    text: "Use policies to surface the events that need attention and keep the routine chatter out of your team’s way.",
    icon: CircleDotDashed,
  },
  {
    marker: "03",
    title: "Agents start with context",
    text: "When something matters, an agent can investigate and prepare the next step — so people start with an answer, not a blank page.",
    icon: LockKeyhole,
  },
];

function TraceBoard() {
  return (
    <div className="ef-trace-board" aria-label="A sample EventForge event inbox">
      <div className="ef-trace-header">
        <span>One event inbox</span>
        <span>What deserves attention</span>
      </div>
      <svg className="ef-trace-wire" viewBox="0 0 500 430" aria-hidden="true">
        <path d="M55 72 C160 72, 142 178, 252 178 S328 278, 438 278" />
        <path className="ef-trace-dash" d="M55 72 C160 72, 142 178, 252 178 S328 278, 438 278" />
        <circle cx="55" cy="72" r="7" />
        <circle cx="252" cy="178" r="7" />
        <circle cx="438" cy="278" r="7" />
      </svg>
      <article className="ef-trace-card ef-trace-card--signal">
        <span className="ef-card-kicker">
          <Waves size={13} /> Event received
        </span>
        <strong>CI failed on main</strong>
        <p>GitHub · verified · high impact</p>
      </article>
      <article className="ef-trace-card ef-trace-card--read">
        <span className="ef-card-kicker">
          <Sparkles size={13} /> Worth a closer look
        </span>
        <strong>Context gathered</strong>
        <p>What changed · what failed · what to do next</p>
      </article>
      <article className="ef-trace-card ef-trace-card--decision">
        <span className="ef-card-kicker">
          <ShieldCheck size={13} /> Ready for your team
        </span>
        <strong>A clear next step</strong>
        <p>Review only when a decision is needed</p>
        <span className="ef-review-stamp">USEFUL</span>
      </article>
      <span className="ef-trace-caption">The events matter. The rest can stay quiet.</span>
    </div>
  );
}

function DecisionLedger() {
  return (
    <div className="ef-ledger" aria-label="EventForge value summary">
      <div className="ef-ledger-topline">
        <span>What EventForge gives you</span>
        <span>One useful view</span>
      </div>
      <div className="ef-ledger-row">
        <span className="ef-ledger-index">A</span>
        <span>Sources</span>
        <strong>GitHub, Linear and Sentry</strong>
        <Check size={16} />
      </div>
      <div className="ef-ledger-row">
        <span className="ef-ledger-index">B</span>
        <span>Priority</span>
        <strong>Only events that match your rules</strong>
        <Check size={16} />
      </div>
      <div className="ef-ledger-row">
        <span className="ef-ledger-index">C</span>
        <span>Context</span>
        <strong>What happened and what changed</strong>
        <Check size={16} />
      </div>
      <div className="ef-ledger-row ef-ledger-row--verdict">
        <span className="ef-ledger-index">D</span>
        <span>Outcome</span>
        <strong>A next step your team can use</strong>
        <span className="ef-pulse" />
      </div>
      <div className="ef-ledger-foot">
        <Fingerprint size={17} /> Start with the signal, not the alert fatigue.
      </div>
    </div>
  );
}

export default function LandingPage() {
  return (
    <main className="ef-landing">
      <div className="ef-grain" aria-hidden="true" />
      <SiteHeader>
        <a href="#product">Product</a>
        <a href="/features">Features</a>
        <a href="#pricing">Pricing</a>
        <a href="#waitlist">Updates</a>
        <a href={CONFIGURATION_GUIDE} target="_blank" rel="noreferrer">
          Docs
        </a>
        <GitHubLink compact />
        <a className="ef-nav-console" href="/console">
          Sign in <ArrowUpRight size={15} />
        </a>
      </SiteHeader>

      <section className="ef-hero">
        <div className="ef-hero-copy">
          <h1>
            Let your agent react to <em>real webhooks.</em>
          </h1>
          <p className="ef-hero-intro">
            EventForge checks GitHub, Linear and Sentry signatures before an event reaches your
            model. It runs on your machine, and any action that writes waits for your OK.
          </p>
          <div className="ef-hero-actions">
            <a className="ef-primary-cta" href={GITHUB_REPOSITORY} target="_blank" rel="noreferrer">
              View on GitHub <Github size={17} />
            </a>
            <a className="ef-secondary-cta" href="#hermes">
              Hermes plugin <ArrowUpRight size={16} />
            </a>
          </div>
        </div>
        <TraceBoard />
      </section>

      <section className="ef-install" id="hermes">
        <div className="ef-install-copy">
          <span className="ef-eyebrow">
            <Terminal size={14} /> Hermes Agent plugin
          </span>
          <h2>
            EventForge for
            <br />
            <em>Hermes Agent.</em>
          </h2>
          <p>
            EventForge now ships as a plugin for Hermes Agent, built for the Nous Research plugin
            hackathon. Install it from a checkout of sinequix/eventforge.
          </p>
          <p>
            We&apos;ve submitted it to the Hermes plugin catalog (
            <a href={HERMES_CATALOG_PR} target="_blank" rel="noreferrer">
              NousResearch/hermes-agent#149194
            </a>
            ).
          </p>
        </div>
        <div className="ef-code-card">
          <div className="ef-code-header">
            <span>
              <span className="ef-code-dot" /> Hermes Agent
            </span>
            <span>from a checkout of sinequix/eventforge</span>
          </div>
          <pre>
            <code>{HERMES_INSTALL}</code>
          </pre>
          <CopyButton text={HERMES_INSTALL} label="Copy the Hermes plugin commands" />
          <div className="ef-code-footer">
            <CircleCheck size={15} /> Talks to the control plane at 127.0.0.1:4310
          </div>
        </div>
      </section>

      <section className="ef-principles" id="how-it-works">
        <div className="ef-section-heading">
          <span className="ef-section-label">How it works</span>
          <h2>
            Signed events in.
            <br />
            Your OK before writes.
          </h2>
        </div>
        <ol className="ef-principle-grid">
          {howItWorks.map(({ marker, text, icon: Icon }) => (
            <li className="ef-principle" key={marker}>
              <div className="ef-principle-head">
                <span>{marker}</span>
                <Icon size={20} />
              </div>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <WebhookDemo />

      <section className="ef-proof-strip" aria-label="EventForge product facts">
        <div>
          <strong>{MCP_TOOLS.length}</strong>
          <span>
            <a href="/features#mcp-tools">MCP tools: what each one does</a>
          </span>
        </div>
        <div>
          <strong>3</strong>
          <span>signed webhook providers</span>
        </div>
        <div>
          <strong>0</strong>
          <span>credentials for local demo</span>
        </div>
        <div>
          <strong>1</strong>
          <span>audit trail from event to decision</span>
        </div>
        <GitHubLink />
      </section>

      <section className="ef-manifesto" id="problem">
        <div className="ef-section-label">
          <span>The problem</span>
          <span>Your tools are busy. Your team should not be.</span>
        </div>
        <div className="ef-manifesto-copy">
          <p className="ef-manifesto-lead">
            Your tools are talking.
            <br />
            <i>EventForge helps you hear the right things.</i>
          </p>
          <p>
            GitHub alerts, Linear updates and Sentry issues create a constant stream of activity.
            EventForge collects that stream, applies your rules, and gives your team a calmer queue
            of events that are actually worth acting on.
          </p>
        </div>
        <div className="ef-side-annotation">
          <CornerDownRight size={18} />
          <span>
            One overlay
            <br />
            for every signal.
          </span>
        </div>
      </section>

      <section className="ef-principles" id="principles">
        <div className="ef-section-heading">
          <span className="ef-section-label">The value</span>
          <h2>
            More clarity around
            <br />
            the work that matters.
          </h2>
        </div>
        <div className="ef-principle-grid">
          {principles.map(({ marker, title, text, icon: Icon }) => (
            <article className="ef-principle" key={marker}>
              <div className="ef-principle-head">
                <span>{marker}</span>
                <Icon size={20} />
              </div>
              <h3>{title}</h3>
              <p>{text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="ef-capabilities" id="product">
        <div className="ef-capabilities-heading">
          <div>
            <span className="ef-section-label">The control plane</span>
            <h2>
              From receipt to
              <br />
              <em>verified outcome.</em>
            </h2>
          </div>
          <p>
            Keep the fast path deterministic. Put context, decisions, and bounded automation around
            it.
          </p>
        </div>
        <div className="ef-capability-grid">
          {capabilities.map(({ label, title, text, icon: Icon, tone, status }) => (
            <article className={`ef-capability ef-capability--${tone}`} key={label}>
              <div className="ef-capability-topline">
                <span>{label}</span>
                <Icon size={18} />
              </div>
              <h3>{title}</h3>
              <p>{text}</p>
              <span className="ef-capability-status">
                <CircleCheck size={14} /> {status}
              </span>
            </article>
          ))}
        </div>
        <p className="ef-capabilities-note">
          &ldquo;Foundation shipped&rdquo; means the contracts and fail-closed gates are implemented
          and tested, but the capability is not offered yet.{" "}
          <a href="/features">See all 24 capabilities and their status →</a>
        </p>
        <div className="ef-surface-row">
          <span>Operating surfaces</span>
          <strong>API</strong>
          <strong>MCP</strong>
          <strong>Console</strong>
        </div>
      </section>

      <section className="ef-roadmap" id="roadmap">
        <div className="ef-roadmap-intro">
          <span className="ef-eyebrow">
            <Sparkles size={14} /> The roadmap
          </span>
          <h2>
            Start with delivery.
            <br />
            <em>Earn autonomy.</em>
          </h2>
          <p>
            EventForge integrates with durable runtimes instead of replacing them. The control plane
            grows in three deliberate layers.
          </p>
        </div>
        <div className="ef-roadmap-list">
          {roadmap.map(({ stage, title, text, icon: Icon }, index) => (
            <article className="ef-roadmap-item" key={stage}>
              <span className="ef-roadmap-index">0{index + 1}</span>
              <Icon size={21} />
              <div>
                <span>{stage}</span>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="ef-pricing" id="pricing">
        <div className="ef-pricing-heading">
          <div>
            <span className="ef-section-label">Land and expand</span>
            <h2>
              Free to prove.
              <br />
              <em>Priced to grow.</em>
            </h2>
          </div>
          <p>
            Planned hosted packaging: nothing here is on sale yet. The plan is to keep retries,
            filtering, monitoring, alerts, and manual diagnosis free, and to charge for retention,
            collaboration, governance, private execution, and bounded reactions.
          </p>
        </div>
        <div className="ef-pricing-grid">
          {pricingPlans.map(({ name, price, cadence, description, volume, features, featured }) => (
            <article
              className={`ef-price-card${featured ? " ef-price-card--featured" : ""}`}
              key={name}
            >
              <span className="ef-price-badge">Planned</span>
              <div className="ef-price-card-head">
                <h3>{name}</h3>
                <span>{volume}</span>
              </div>
              <div className="ef-price">
                <strong>{price}</strong>
                <span>{cadence}</span>
              </div>
              <p>{description}</p>
              <ul>
                {features.map((feature) => (
                  <li key={feature}>
                    <Check size={15} /> {feature}
                  </li>
                ))}
              </ul>
              <a
                href={name === "Free" ? "#install" : "#waitlist"}
                className={featured ? "ef-price-cta ef-price-cta--active" : "ef-price-cta"}
              >
                {name === "Enterprise"
                  ? "Talk to EventForge"
                  : name === "Free"
                    ? "Run it locally"
                    : "Get updates"}
                <ArrowUpRight size={15} />
              </a>
            </article>
          ))}
        </div>
        <div className="ef-pricing-note">
          <Braces size={16} /> Planned hosted packaging, not an offer. One billable unit would be
          the first external attempt for an event-destination pair; retries, filters, alerts, and
          failed internal processing would be free. Team overage is planned at $0.50 / 100k, Pro at
          $0.30 / 100k. Final prices are validated with design partners before public billing.
        </div>
      </section>

      <section className="ef-landing-waitlist" id="waitlist">
        <div className="ef-landing-waitlist-copy">
          <span className="ef-eyebrow">
            <Mail size={14} /> Hosted console
          </span>
          <h2>
            Accounts are open.
            <br />
            <em>Updates are optional.</em>
          </h2>
          <p>
            Anyone can <a href="/console">create a hosted account</a>. There, investigations of real
            events are read-only and approving executes nothing. The hosted MCP endpoint is still a
            demo. Leave a work email if you want product updates.
          </p>
        </div>
        <div className="ef-landing-waitlist-card">
          <WaitlistForm idPrefix="landing-waitlist" source="landing" />
        </div>
      </section>

      <section className="ef-install" id="install">
        <div className="ef-install-copy">
          <span className="ef-eyebrow">
            <Terminal size={14} /> Start in one command
          </span>
          <h2>
            Your first useful event
            <br />
            <em>is five minutes away.</em>
          </h2>
          <p>EventForge starts locally with no account, no password, and no cloud setup.</p>
          <div className="ef-install-links">
            <a href="/walkthrough">
              From a verified event to an approval <ArrowUpRight size={15} />
            </a>
            <a href={CONFIGURATION_GUIDE} target="_blank" rel="noreferrer">
              Read configuration docs <ArrowUpRight size={15} />
            </a>
            <GitHubLink compact />
          </div>
        </div>
        <div className="ef-code-card">
          <div className="ef-code-header">
            <span>
              <span className="ef-code-dot" /> Codex MCP
            </span>
            <span>local / passwordless</span>
          </div>
          <pre>
            <code>{CODEX_INSTALL_COMMAND}</code>
          </pre>
          <CopyButton text={CODEX_INSTALL_COMMAND} label="Copy the Codex install command" />
          <div className="ef-code-footer">
            <CircleCheck size={15} /> Starts a loopback control plane at 127.0.0.1:4310
          </div>
        </div>
      </section>

      <section className="ef-proof">
        <div className="ef-proof-copy">
          <div className="ef-eyebrow">
            <Flame size={14} /> An overlay, not another replacement
          </div>
          <h2>
            Keep your stack.
            <br />
            Make it <em>quieter.</em>
          </h2>
          <p>
            EventForge sits above the tools and automations you already run. It gives their events a
            shared inbox, a common set of rules, and agents that can take the first pass when
            something deserves attention.
          </p>
          <ul>
            <li>
              <GitPullRequest size={17} /> Stop chasing alerts across every tool.
            </li>
            <li>
              <FileCheck2 size={17} /> See the context behind an event before you act.
            </li>
            <li>
              <Workflow size={17} /> Let agents help with the follow-up, not the noise.
            </li>
          </ul>
        </div>
        <DecisionLedger />
      </section>

      <section className="ef-close">
        <div className="ef-close-meta">
          <span>EventForge</span>
          <span>Bring your event stream under one roof.</span>
        </div>
        <h2>
          Turn webhook noise
          <br />
          into <em>useful work.</em>
        </h2>
        <a className="ef-close-link" href="#install">
          Run your event inbox locally <ArrowUpRight size={23} />
        </a>
        <p className="ef-close-note">
          The <a href="/console">hosted console</a> is open to new accounts.
        </p>
        <ChevronDown className="ef-close-arrow" size={23} aria-hidden="true" />
      </section>

      <footer className="ef-footer">
        <a className="ef-brand" href="/">
          <Mark />
          <span>EventForge</span>
        </a>
        <span>Open source. Made by Sinequix in Tandil, Argentina.</span>
        <div className="ef-footer-links">
          <a href="#waitlist">Updates</a>
          <a href="/walkthrough">Walkthrough</a>
          <a href="/ai-info">AI Info</a>
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
          <a href={CONFIGURATION_GUIDE} target="_blank" rel="noreferrer">
            Docs
          </a>
          <a href={GITHUB_REPOSITORY} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <span>© 2026</span>
        </div>
      </footer>
    </main>
  );
}
