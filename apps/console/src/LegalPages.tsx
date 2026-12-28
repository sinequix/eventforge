import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { openAnalyticsChoices } from "./ConsentBanner";
import { SiteHeader } from "./LandingPage";

const GITHUB_REPOSITORY = "https://github.com/sinequix/eventforge";
const ISSUES = `${GITHUB_REPOSITORY}/issues`;
// Published in workfiles/SECURITY.md for vulnerability reports.
const SECURITY_CONTACT = "jorge@pox.me";
const LEGAL_CONTACT = "legal@sinequix.com";
const OPERATOR = "The Hipster Cloud S.A.";
const ADDRESS = "Italia 1031, Tandil, Buenos Aires Province, Argentina";
const UPDATED = "December 28, 2026";

function LegalContact() {
  return <a href={`mailto:${LEGAL_CONTACT}`}>{LEGAL_CONTACT}</a>;
}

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
        For questions about these pages or your personal data, write to <LegalContact />. For
        general questions, open an issue in the{" "}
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
        <h2>Who is responsible</h2>
        <p>
          {OPERATOR}, which uses the brand Sinequix, runs EventForge and is responsible for the
          personal data described here. Address: {ADDRESS}. Contact: <LegalContact />.
        </p>
        <p>
          The people who run a workspace decide which webhook events are sent to it. We process the
          personal data in those events for them, to provide the service.
        </p>
      </section>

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
        <h2>Why we use it</h2>
        <ul>
          <li>
            Account and workspace data: to provide the service you signed up for, under the{" "}
            <a href="/terms">terms</a>.
          </li>
          <li>
            Sign-up limits, failed attempts, sessions and technical logs: to keep the service secure
            and prevent abuse, which is our legitimate interest.
          </li>
          <li>Waitlist and analytics: only with your consent, which you can withdraw.</li>
        </ul>
        <p>
          Giving us your data is optional. Without a working email address you cannot have an
          account, and everything else works without analytics.
        </p>
      </section>

      <section>
        <h2>Who receives it and where</h2>
        <p>
          The hosted service runs on Cloudflare, including storage, the AI models, email sending and
          the bot check (Turnstile) on the sign-in page. Technical logs of requests, which can
          include your IP address and browser type, are kept there for up to 7 days.
        </p>
        <p>
          If you accept analytics, the providers listed under Analytics also receive data about your
          visit.
        </p>
        <p>
          These providers can process data outside Argentina and outside your country, including in
          the United States, where the law may protect personal data less.
        </p>
      </section>

      <section>
        <h2>Your rights</h2>
        <p>
          You can ask to see your personal data, correct it, update it or delete it. Where your law
          provides for it, you can also object to its use, restrict it or receive a copy to take
          elsewhere. Write to <LegalContact /> from the address on your account, so that we can tell
          the request is yours.
        </p>
        <p>
          Under Argentine Law 25.326, access is free at intervals of at least six months, or sooner
          if you show a legitimate interest. We answer access requests within 10 calendar days and
          correct, update or delete data within 5 business days.
        </p>
        <p>
          You can complain to the Argentine data protection authority, the Agencia de Acceso a la
          Información Pública, or to the authority where you live. Argentine rules require this
          notice in Spanish:
        </p>
        <p lang="es">
          La Agencia de Acceso a la Información Pública, en su carácter de Órgano de Control de la
          Ley N° 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan
          quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en
          materia de protección de datos personales.
        </p>
      </section>

      <section>
        <h2>Age</h2>
        <p>
          Accounts are only for people aged 18 or older. If you think a minor has an account, write
          to <LegalContact /> and we will remove it.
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
          for waitlist entries. To leave the waitlist, write to <LegalContact />.
        </p>
      </section>

      <section id="analytics">
        <h2>Analytics</h2>
        <p>
          The console, including its sign-in page, runs no analytics. The other pages load analytics
          only if you accept. Your answer is kept in your browser’s local storage. If you accept,
          these pages can use:
        </p>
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
          You can change your answer at any time. Rejecting stops analytics in this browser and
          removes the identifiers and cookies above.
        </p>
        <button className="ef-choices-button" onClick={openAnalyticsChoices} type="button">
          Change analytics choice
        </button>
        <p>
          The home page also asks GitHub for public information about the repository, so GitHub
          receives that request from your browser. This does not depend on your answer.
        </p>
      </section>

      <section>
        <h2>Changes</h2>
        <p>
          When this notice changes, we publish the new version here and update the date at the top.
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
        <h2>Who we are</h2>
        <p>
          The service is provided by {OPERATOR}, which uses the brand Sinequix. Address: {ADDRESS}.
          Contact: <LegalContact />.
        </p>
      </section>

      <section>
        <h2>Who can use it</h2>
        <p>
          You must be 18 or older. If you use the service for a company or another organization, you
          confirm that you are allowed to accept these terms for it.
        </p>
      </section>

      <section>
        <h2>Your content</h2>
        <p>
          What you send to the service stays yours. You allow us to store and process it only as
          needed to provide the service, as the <a href="/privacy">privacy notice</a> explains. If
          it contains other people’s personal data, you are responsible for being allowed to send
          it.
        </p>
      </section>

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

      <section>
        <h2>Changes to these terms</h2>
        <p>
          When these terms change, we publish the new version here and update the date at the top.
          If you do not agree with a change, stop using the service and delete your account.
        </p>
      </section>

      <section>
        <h2>Law and courts</h2>
        <p>
          These terms are governed by the laws of Argentina. Disputes go to the courts of Tandil,
          Buenos Aires Province. If you are a consumer, this does not take away the rights or the
          courts that the law where you live gives you.
        </p>
      </section>

      <Contact />
    </LegalPage>
  );
}
