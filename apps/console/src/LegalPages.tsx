import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { SiteHeader } from "./LandingPage";

const GITHUB_REPOSITORY = "https://github.com/sinequix/eventforge";
const ISSUES = `${GITHUB_REPOSITORY}/issues`;
// Published in workfiles/SECURITY.md for vulnerability reports.
const SECURITY_CONTACT = "jorge@pox.me";
const UPDATED = "December 27, 2026";

function LegalPage({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="ef-landing ef-ai-info">
      <div className="ef-grain" aria-hidden="true" />
      <SiteHeader>
        <a href="/features">Features</a>
        <a href="/walkthrough">Walkthrough</a>
        <a href={GITHUB_REPOSITORY} rel="noreferrer noopener" target="_blank">
          GitHub
        </a>
      </SiteHeader>
      <article className="ef-ai-info-doc">
        <a className="ef-back-link" href="/">
          <ArrowLeft size={14} /> Back to overview
        </a>
        <span className="ef-section-label">{eyebrow}</span>
        <h1>{title}</h1>
        <p>Last updated {UPDATED}.</p>
        {children}
      </article>
      <footer className="ef-footer">
        <span>EventForge · every hook, from receipt to verified outcome</span>
        <div className="ef-footer-links">
          <a href="/">Overview</a>
          <a href="/walkthrough">Walkthrough</a>
          <a href="/ai-info">AI Info</a>
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
          <a href={GITHUB_REPOSITORY} rel="noreferrer noopener" target="_blank">
            GitHub
          </a>
        </div>
      </footer>
    </main>
  );
}

function Contact() {
  return (
    <section>
      <h2>Questions</h2>
      <p>
        For general questions, open an issue in the{" "}
        <a href={ISSUES} rel="noreferrer noopener">
          GitHub repository
        </a>
        . Issues are public, so leave out personal data and secrets. To report a security problem,
        write to <a href={`mailto:${SECURITY_CONTACT}`}>{SECURITY_CONTACT}</a>.
      </p>
    </section>
  );
}

export function PrivacyPage() {
  return (
    <LegalPage eyebrow="Privacy" title="Privacy notice">
      <p>
        This notice covers the website eventforge.dev and the hosted EventForge service. Software
        that you run yourself keeps its data on your machine and is not covered here.
      </p>

      <section>
        <h2>Your account</h2>
        <ul>
          <li>Your email address, and when you accepted the terms.</li>
          <li>A hash of your password, if you set one. The password itself is not stored.</li>
          <li>Your authenticator secret, encrypted, if you set up an authenticator app.</li>
          <li>Its recovery codes, of which only salted hashes are stored.</li>
          <li>
            A count of recent failed password and authenticator code attempts, and the times needed
            to pause further attempts for a while.
          </li>
          <li>
            Your sessions, with when they started and were last used, a coarse device type (desktop
            or mobile) and the country the request came from.
          </li>
          <li>
            To limit sign-ups, a keyed hash of your IP address. The address itself is not stored for
            this. These sign-up attempts and the daily sign-up counts are removed after about 2
            days.
          </li>
          <li>A sign-up that is never confirmed is removed after about 7 days.</li>
        </ul>
        <p>
          We send email for sign-in links and for notices about your account. Signing in sets a
          session cookie and keeps a sign-in token in that browser tab. Your light or dark theme
          choice is kept in your browser.
        </p>
        <p>No fixed deletion period is set for account data while the account exists.</p>
      </section>

      <section>
        <h2>Workspace data</h2>
        <ul>
          <li>
            Webhook events that GitHub, Linear or Sentry send to your connections. Fields that look
            like secrets are removed before the event is stored. This removal is automatic and can
            miss some, so do not send secrets in webhook content. Events can contain names, email
            addresses and text written by people who use those services.
          </li>
          <li>
            Investigations, proposals, decisions, memories and the audit trail made from them.
          </li>
          <li>The signing secrets of your connections, encrypted.</li>
        </ul>
        <p>
          To investigate an event, its content is sent to AI models on Cloudflare Workers AI. These
          records are kept for 30 days. Older records are removed earlier when a workspace holds
          more than 16 MB.
        </p>
      </section>

      <section>
        <h2>Where it is processed</h2>
        <p>
          The hosted service runs on Cloudflare, including storage, the AI models, email sending and
          the bot check (Turnstile) on the sign-in page.
        </p>
      </section>

      <section>
        <h2>Deleting your account</h2>
        <p>
          In the console, open Account and choose Delete account. This deletes your account, its
          sessions, and every workspace that only you belong to, with its data. Workspaces shared
          with other people stay, and their audit trail can keep a reference to your closed account
          without your email address, along with entries already recorded there. If you are the only
          owner of a shared workspace, make someone else an owner first. Deleting your account also
          removes its email address from the waitlist.
        </p>
      </section>

      <section>
        <h2>Product updates (waitlist)</h2>
        <p>
          If you join the waitlist we store your email address, when you consented, which form you
          used and a hash of your IP address for rate limiting. No automatic deletion period is set
          for waitlist entries.
        </p>
      </section>

      <section>
        <h2>Analytics</h2>
        <p>The signed-in console runs no analytics. The public pages can use:</p>
        <ul>
          <li>Ahrefs Web Analytics.</li>
          <li>
            PostHog, when configured: page views and actions on the page under a random identifier
            kept in your browser’s local storage, with the page address, the referring page,
            campaign tags and your browser’s user agent. The referrer and campaign tags of your
            first visit are kept in local storage too.
          </li>
          <li>
            Google Analytics, when configured, with IP anonymisation requested and Google signals
            turned off. It can set cookies.
          </li>
        </ul>
        <p>
          The home page also asks GitHub for public information about the repository, so GitHub
          receives that request from your browser.
        </p>
      </section>

      <Contact />
    </LegalPage>
  );
}

export function TermsPage() {
  return (
    <LegalPage eyebrow="Terms" title="Terms of use">
      <p>
        These terms cover the hosted EventForge service. The software itself is open source and
        comes with its own license in the repository. By creating an account you accept these terms.
      </p>

      <section>
        <h2>As is</h2>
        <p>
          The service is provided as is and as available, without warranties. It can change, lose
          data, be unavailable or stop. To the extent the law allows, we are not liable for loss
          caused by using it. Keep your own copy of anything you need.
        </p>
      </section>

      <section>
        <h2>Acceptable use</h2>
        <ul>
          <li>Connect only sources that you are allowed to connect.</li>
          <li>Do not send content that you have no right to share, or that is unlawful.</li>
          <li>
            Do not attack, overload or probe the service, or try to reach another workspace’s data.
          </li>
          <li>Do not get around its limits, for example with many accounts.</li>
        </ul>
        <p>Accounts that break these rules can be suspended or removed.</p>
      </section>

      <section>
        <h2>Limits</h2>
        <p>
          The service limits new accounts, events and investigations each day, the size of a webhook
          and how long records are kept. Limits can change.
        </p>
      </section>

      <section>
        <h2>Approvals and AI output</h2>
        <p>
          Approving a proposal records your decision. It executes nothing by itself. Investigations
          and proposals are written by AI models and can be wrong or incomplete. Check them before
          you act on them.
        </p>
      </section>

      <section>
        <h2>Ending</h2>
        <p>
          You can stop at any time and delete your account from the console. See the{" "}
          <a href="/privacy">privacy notice</a> for what deletion removes.
        </p>
      </section>

      <Contact />
    </LegalPage>
  );
}
