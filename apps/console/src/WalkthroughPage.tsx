import { useEffect } from "react";
import { ArrowLeft } from "lucide-react";
import { captureEvent } from "./analytics";
import { CopyButton, SiteHeader } from "./LandingPage";

const GITHUB_REPOSITORY = "https://github.com/sinequix/eventforge";
const README_SETUP = `${GITHUB_REPOSITORY}#quick-start`;
export const DEMO_VIDEO = "https://youtu.be/pht3rrl--pE";

const INSTALL = "cp .env.example .env\npnpm install --frozen-lockfile";
const DEMO_COMMANDS = `${INSTALL}\npnpm dev`;
const GITHUB_COMMANDS = `${INSTALL}\npnpm dev:github`;
const CONSOLE_COMMAND = "pnpm dev:console";
const TRIGGER_COMMAND = 'gh workflow run "EventForge CI failure demo" --repo OWNER/REPOSITORY';
const CLEANUP_COMMAND = "pnpm relay:cleanup";

function Command({ text, label }: { text: string; label: string }) {
  return (
    <div className="ef-code-card">
      <pre>
        <code>{text}</code>
      </pre>
      <CopyButton text={text} label={label} />
    </div>
  );
}

export default function WalkthroughPage() {
  useEffect(() => {
    captureEvent("walkthrough_page_view");
  }, []);

  return (
    <main className="ef-landing ef-ai-info">
      <div className="ef-grain" aria-hidden="true" />

      <SiteHeader>
        <a href="/features">Features</a>
        <a href="/#pricing">Pricing</a>
        <a href="/#waitlist">Updates</a>
        <a href="/#install">Install</a>
        <a href={GITHUB_REPOSITORY} rel="noreferrer noopener" target="_blank">
          GitHub
        </a>
      </SiteHeader>

      <article className="ef-ai-info-doc">
        <a className="ef-back-link" href="/">
          <ArrowLeft size={14} /> Back to overview
        </a>
        <span className="ef-section-label">Walkthrough</span>
        <h1>From the first verified event to an approval</h1>
        <p className="ef-ai-info-lead">
          Everything here runs on your machine, from a checkout of the repository. You can also{" "}
          <a href={DEMO_VIDEO} rel="noreferrer noopener" target="_blank">
            watch the demo video on YouTube
          </a>
          .
        </p>

        <section>
          <h2>Before you start</h2>
          <p>
            You need Node.js 22.17 or newer and pnpm 11.5.1. The real GitHub path also needs the{" "}
            <code>gh</code> and Codex CLIs signed in, <code>cloudflared</code>, and permission to
            administer webhooks on your repository. The{" "}
            <a href={README_SETUP} rel="noreferrer noopener">
              README
            </a>{" "}
            has the details.
          </p>
        </section>

        <section>
          <h2>1. Practice with sample data (optional)</h2>
          <p>Start the control plane:</p>
          <Command text={DEMO_COMMANDS} label="Copy the demo control plane commands" />
          <p>In a second terminal, start the console:</p>
          <Command text={CONSOLE_COMMAND} label="Copy the console command" />
          <p>
            Open <code>http://localhost:5173</code> and select <strong>Run GitHub CI demo</strong>.
            This event is sample data: it is marked as a demo, not as verified.
          </p>
        </section>

        <section>
          <h2>2. Start the signed GitHub path</h2>
          <p>
            Stop the demo control plane first. Use a repository you administer that contains the{" "}
            <a
              href={`${GITHUB_REPOSITORY}/blob/master/.github/workflows/eventforge-ci-failure-demo.yml`}
              rel="noreferrer noopener"
            >
              CI failure demo workflow
            </a>
            , for example your fork.
          </p>
          <Command text={GITHUB_COMMANDS} label="Copy the GitHub control plane commands" />
          <p>
            This creates a local webhook secret, opens a relay through a Cloudflare Tunnel, and
            creates or reuses one webhook on the repository. Keep it running, and start the console
            in a second terminal with <code>pnpm dev:console</code>.
          </p>
        </section>

        <section>
          <h2>3. Send the first verified event</h2>
          <Command text={TRIGGER_COMMAND} label="Copy the workflow command" />
          <p>
            The workflow fails on purpose. GitHub signs the delivery, EventForge checks the
            signature, and the console shows the event as verified.
          </p>
        </section>

        <section>
          <h2>4. Read the investigation and decide</h2>
          <p>
            An agent investigates with read-only access and proposes a fix. Open the proposal, read
            it, and select <strong>Approve action</strong> or <strong>Reject</strong>. A proposal
            that nobody decides expires.
          </p>
          <p>
            Approving records your decision and your identity in the audit trail. It does not run or
            push anything: execution is not implemented.
          </p>
        </section>

        <section>
          <h2>Clean up</h2>
          <p>
            Stop both processes, then run this in a terminal. It shows the webhook and the local
            record it found, and asks before it removes them. It leaves a webhook that now points
            elsewhere, and your <code>.env</code>.
          </p>
          <Command text={CLEANUP_COMMAND} label="Copy the cleanup command" />
        </section>
      </article>

      <footer className="ef-footer">
        <span>EventForge · every hook, from receipt to verified outcome</span>
        <div className="ef-footer-links">
          <a href="/">Overview</a>
          <a href="/#pricing">Pricing</a>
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
