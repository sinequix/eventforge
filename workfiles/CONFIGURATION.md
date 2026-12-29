# EventForge configuration

This is the canonical configuration guide for EventForge. Choose one operating
mode first; do not combine the local package, checkout daemon, and remote MCP
configurations unless you are deliberately testing a migration.

## Choose an operating mode

| Mode                   | Best for                                                                | What you configure                    |
| ---------------------- | ----------------------------------------------------------------------- | ------------------------------------- |
| Zero-checkout stdio    | A developer who wants EventForge available in Codex immediately         | One `codex mcp add` command           |
| Repository development | Maintainers, provider relay testing, and console work                   | `.env`, pnpm, and local processes     |
| Native Codex plugin    | Users who want skills, the bundled server, and the optional health hook | Plugin marketplace plus trust review  |
| Remote Streamable HTTP | A hosted/private EventForge MCP endpoint                                | A remote HTTPS URL and OAuth settings |
| Local Streamable HTTP  | A local MCP HTTP client or integration test                             | The loopback HTTP launcher settings   |

The default package and plugin modes are credential-free, use the deterministic
demo runner, and listen only on loopback. Production or hosted operation must
provide authentication, TLS, workspace scoping, and a separately managed
provider secret boundary.

## Hosted GitHub App boundary

Hosted GitHub App ingress is disabled by default. Enabling the bounded hosted
path requires all of the following:

- `EVENTFORGE_GITHUB_APP_ENABLED=true`
- `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, and `GITHUB_WEBHOOK_SECRET`
- a server-side installation registry injected into the control plane

The boundary accepts only signed GitHub Cloud `check_run`, `issues`, and
`pull_request` deliveries with a delivery identifier. Installation and
repository claims are checked against the attested server-side mapping before
tenant data is created.

Installations require:

- an Owner/Admin MFA session and ten-minute single-use state nonce
- explicit confirmation after every installation or reinstallation
- exact read-only Checks, Issues, and Pull requests permissions
- a workspace retention-policy link that remains after uninstall

Suspended, removed, unconfirmed, out-of-scope, and archived repositories cannot
create an investigation. GitHub text and logs remain untrusted evidence, and the
hosted path cannot create a GitHub write proposal. Local GitHub relay operation
remains credential-free and unchanged.

This switch is a fail-closed foundation gate, not a production-readiness claim.
Keep it disabled until the durable installation store, GitHub API attestor,
callback/confirmation routes, lifecycle reconciliation, credential cleanup,
support runbook, and security release gates are complete.

## Zero-checkout stdio (recommended)

Requirements: Node.js 20.11 or newer and a Codex CLI with MCP support.

Run this from the project whose files EventForge should inspect:

```bash
codex mcp add eventforge \
  --env EVENTFORGE_CODEX_WORKDIR="$PWD" \
  -- npx -y --package github:sinequix/eventforge eventforge-mcp
```

Restart Codex and verify the server:

```bash
codex mcp list
```

The launcher downloads a self-contained bundle, starts an embedded API at
`http://127.0.0.1:4310` if one is not already healthy, and exposes the
[EventForge tools](#verification-checklist) over stdio. No repository checkout,
database, Cloudflare account, or provider credential is required for the demo path.

To use an existing local API instead of starting one automatically:

```bash
codex mcp add eventforge \
  --env EVENTFORGE_API_URL="http://127.0.0.1:4310" \
  --env EVENTFORGE_AUTO_START=false \
  --env EVENTFORGE_CODEX_WORKDIR="$PWD" \
  -- npx -y --package github:sinequix/eventforge eventforge-mcp
```

The GitHub package spec is the supported public installer until
`@eventforge/mcp-server` is published to npm. After publication, use:

```bash
codex mcp add eventforge \
  --env EVENTFORGE_CODEX_WORKDIR="$PWD" \
  -- npx -y @eventforge/mcp-server
```

## Codex TOML configuration

The equivalent `~/.codex/config.toml` entry is:

```toml
[mcp_servers.eventforge]
command = "npx"
args = ["-y", "--package", "github:sinequix/eventforge", "eventforge-mcp"]
startup_timeout_sec = 20
tool_timeout_sec = 60

env = {
  EVENTFORGE_CODEX_WORKDIR = "/absolute/path/to/project",
  EVENTFORGE_DEMO_MODE = "true",
  EVENTFORGE_RUNNER = "demo",
}
```

Do not put API keys, provider secrets, or tunnel tokens in this file. Use the
Codex environment indirection or the host's secret manager for sensitive values.

## Native Codex plugin

From a repository checkout:

```bash
codex plugin marketplace add .
codex plugin add eventforge@eventforge-local
```

The plugin's MCP registration uses the bundled self-starting launcher, so a
separate `pnpm dev` process is optional. Review and trust the optional
session hook separately: it reads health and counts pending approvals, sending
`EVENTFORGE_API_TOKEN` for those counts when it is set. To point the plugin at an existing API,
set `EVENTFORGE_API_URL` and `EVENTFORGE_AUTO_START=false` in the plugin
environment, then restart Codex.

## Repository development

```bash
corepack enable && corepack prepare pnpm@11.5.1 --activate
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

In another terminal, start the console:

```bash
pnpm dev:console
```

Verify the API and console configuration:

```bash
curl --fail http://127.0.0.1:4310/health
open http://localhost:5173
```

The browser origin must exactly match `EVENTFORGE_ALLOWED_ORIGINS`. The local
default is `http://localhost:5173`; do not use `*` for a credentialed console.

## Local Streamable HTTP

The HTTP launcher is useful for local clients that cannot use stdio:

```bash
npx -y --package github:sinequix/eventforge eventforge-mcp-http
```

It serves `http://127.0.0.1:4312/mcp` and starts the local API automatically.
For a fixed local bearer token, set `EVENTFORGE_MCP_BEARER_TOKEN` in the
launcher environment. This token is only a loopback convenience and is not a
replacement for OAuth.

```toml
[mcp_servers.eventforge_local_http]
url = "http://127.0.0.1:4312/mcp"
bearer_token_env_var = "EVENTFORGE_MCP_BEARER_TOKEN"
```

The launcher refuses `0.0.0.0`, LAN addresses, and public hostnames. Never
disable this check to expose a local process to the internet.

## Remote Streamable HTTP

For a hosted or private deployment, the MCP URL must be HTTPS and terminate at
EventForge's OAuth 2.1 authorization layer. P0 supports only provisioned
first-party Codex clients using Authorization Code + S256 PKCE. The only OAuth
scopes are `eventforge:read` (events and workflow state) and
`eventforge:review` (investigation/proposal details); neither permits actions,
approvals, installation, or connector changes. OAuth establishes visibility and
never replaces policy or approval checks.

```bash
codex mcp add eventforge-remote --url https://mcp.example.com/mcp
codex mcp login eventforge-remote
```

The equivalent configuration is:

```toml
[mcp_servers.eventforge_remote]
url = "https://mcp.example.com/mcp"
auth = "oauth"
startup_timeout_sec = 20
tool_timeout_sec = 60
default_tools_approval_mode = "writes"
```

The public `eventforge.dev` console and API are not interchangeable with an
MCP endpoint. The URL must point to a server exposing the MCP `/mcp` route.

Remote production remains disabled until a durable grant repository, the live
session/token authority, security testing, and deployment configuration are
complete. Refresh-token compromise response: revoke the affected client grant
family for that workspace, remove/role-reduce the member if appropriate, and
review the tenant-scoped `refresh_reuse` security event. DPoP is deferred, so
bearer-token replay remains a documented residual risk. An external penetration
test is a release gate before enabling remote MCP.

## Environment variable reference

## Operational readiness (foundation)

`apps/control-plane/src/operational-readiness.ts` contains fail-closed contracts and defaults, while `operational-readiness-postgres.ts` provides the durable PostgreSQL adapter. Neither file enables a hosted monitor. Runtime wiring must supply a trusted server-side operator authorization resolver; callers pass an opaque authenticated session reference, never roles or approval booleans. Probes are specified every five minutes against non-sensitive synthetic tenants. Customer-impacting failures target ten-minute routing; authentication, tenancy, unsigned ingress, kill-switch bypass, and data-integrity failures target immediate routing. Poison work routes no later than five minutes after retry exhaustion and alert-provider outage requires an independent fallback signal. See `workfiles/OPERATIONAL_READINESS.md` for runbooks and the explicit evidence boundary.

## Hosted billing (not enabled by this repository)

Hosted billing remains fail-closed until a separately authenticated remote host
supplies a least-privilege Stripe restricted key, webhook signing secret, and
externally configured recurring USD Price ids for the separate Team and Business
Products. Never put these values in repository configuration, browser variables,
or local demo files. Tax is disabled until active registrations and a canonical
tax code/configuration have been confirmed; a missing tax configuration is a
visible deployment blocker, not a zero-tax fallback.

### MCP client and launcher

| Variable                      | Default                       | Meaning                                                  |
| ----------------------------- | ----------------------------- | -------------------------------------------------------- |
| `EVENTFORGE_API_URL`          | `http://127.0.0.1:4310`       | API used by the MCP server                               |
| `EVENTFORGE_AUTO_START`       | `true` for standalone bundles | Start an embedded loopback API when the URL is unhealthy |
| `EVENTFORGE_CODEX_WORKDIR`    | Current directory             | Repository/workspace available to local Codex workflows  |
| `EVENTFORGE_API_TOKEN`        | Empty                         | Bearer token for an authenticated API                    |
| `EVENTFORGE_MCP_HOST`         | `127.0.0.1`                   | HTTP MCP bind host; must remain loopback locally         |
| `EVENTFORGE_MCP_PORT`         | `4312`                        | HTTP MCP bind port                                       |
| `EVENTFORGE_MCP_BEARER_TOKEN` | Empty                         | Optional loopback HTTP bearer token                      |
| `EVENTFORGE_DEMO_MODE`        | `true` in standalone mode     | Enables deterministic provider fixtures                  |
| `EVENTFORGE_RUNNER`           | `demo` in standalone mode     | `demo` or the explicitly configured Codex runner         |

### Desktop app

| Variable               | Default                 | Meaning                                                                   |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `EVENTFORGE_API_URL`   | `http://127.0.0.1:4310` | Control plane the desktop app talks to: `http` or `https`, no credentials |
| `EVENTFORGE_API_TOKEN` | Empty                   | Bearer token for a local plane that requires one, see the table below     |

The desktop main process sends the token to the control-plane origin only and does
not hand it to the console. With a token set, plain `http` is accepted only for a
loopback host (`localhost`, `127.0.0.0/8` or `[::1]`): any other host needs
`https`, or the app opens the settings window and sends nothing. The app does not
follow redirects.

Set the connection in **Connection Settings…** (app menu on macOS, File elsewhere;
`Cmd/Ctrl+,`). The window shows whether the control plane is connected,
unreachable or unauthorized, and opens by itself when the plane refuses the token
or the settings cannot be used. The URL is saved in `connection.json` in the app's
user-data folder, and the token in the same file, encrypted with Electron
`safeStorage`. When the system cannot encrypt (including Linux without a keyring),
the token is not saved: it is used until you quit. Changing the address removes
the saved token unless you enter one in the same save.

If `EVENTFORGE_API_URL` or `EVENTFORGE_API_TOKEN` is set in the environment that
launches the app, both values come from the environment and the saved settings are
ignored. An app opened from the Finder or a desktop launcher does not see your
shell profile.

The app also serves its local memory at `http://127.0.0.1:4311`. If that port is
taken, the app opens with a warning and without that service.

While it runs, the app asks the control plane for pending approvals every 15
seconds, shows their number on the dock badge, and notifies you of new ones with
their title. Clicking the notification shows the window and asks the console to
open that proposal; it approves nothing.

### Local control plane and console

| Variable                     | Meaning                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `PORT`                       | Fastify API port; normally `4310`                                                               |
| `EVENTFORGE_RUNTIME_MODE`    | `local` for the supported local path                                                            |
| `EVENTFORGE_PUBLIC_URL`      | Public/base URL used by local integrations                                                      |
| `EVENTFORGE_ALLOWED_ORIGINS` | Exact comma-separated browser origins                                                           |
| `EVENTFORGE_ENCRYPTION_KEY`  | Local secret used for protected state; keep it outside Git                                      |
| `DATABASE_URL`               | Optional PostgreSQL connection for local/private deployments                                    |
| `VITE_EVENTFORGE_API_URL`    | Console build-time API URL                                                                      |
| `VITE_WAITLIST_API_URL`      | Optional waitlist API override; production defaults to `https://api.eventforge.dev/v1/waitlist` |
| `VITE_POSTHOG_KEY`           | Public PostHog project API key for anonymous product events                                     |
| `VITE_POSTHOG_HOST`          | PostHog capture host; default `https://us.i.posthog.com`                                        |
| `VITE_GA_MEASUREMENT_ID`     | GA4 web stream Measurement ID, normally `G-XXXXXXXXXX`                                          |

### Control-plane limits and process settings

| Variable                               | Default                          | Meaning                                                                                                                                                              |
| -------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EVENTFORGE_HOST`                      | `127.0.0.1`                      | Bind address. Local mode accepts only `127.0.0.1`, `localhost` or `::1`                                                                                              |
| `EVENTFORGE_BODY_LIMIT`                | `1048576`                        | Largest accepted request body, in bytes                                                                                                                              |
| `EVENTFORGE_RATE_LIMIT_PER_MINUTE`     | `600` local, `120` remote        | Requests per minute per client address                                                                                                                               |
| `EVENTFORGE_AGENT_RUNS_PER_HOUR`       | `20`                             | Agent runs each workspace may start per hour                                                                                                                         |
| `EVENTFORGE_AGENT_CONCURRENCY`         | `2`                              | Agent runs that execute at the same time. In remote mode one workspace uses at most one less than this, and at least 1. An empty or non-positive value stops startup |
| `EVENTFORGE_AGENT_QUEUE_LIMIT`         | `50`                             | Agent runs that may wait, per workspace. An empty or non-positive value stops startup                                                                                |
| `EVENTFORGE_WEBHOOK_RUNS_PER_HOUR`     | `EVENTFORGE_AGENT_RUNS_PER_HOUR` | Runs that webhooks and events may start per hour and workspace, counted apart from the runs an operator starts                                                       |
| `EVENTFORGE_AGENT_RUN_TIMEOUT_SECONDS` | `900`                            | Time after which an agent run is stopped and its slot released                                                                                                       |
| `EVENTFORGE_EXPIRY_WARNING_MINUTES`    | `60`                             | Minutes before a proposal expires when a warning notification is sent. `0` turns the warning off; the notice after expiry is still sent                              |
| `EVENTFORGE_EXIT_WITH_PARENT`          | `true`                           | Self-started MCP servers exit when their parent process does. Only `false` turns this off                                                                            |
| `EVENTFORGE_GITHUB_LOCAL_WEBHOOK`      | `false`                          | `true` starts the GitHub relay with the control plane, as `pnpm dev:github` does                                                                                     |
| `EVENTFORGE_LOCAL_TUNNEL_ORIGIN`       | `http://127.0.0.1:<PORT>`        | Local address the relay tunnel forwards to                                                                                                                           |
| `EVENTFORGE_CLOUDFLARED_CONFIG`        | An empty configuration file      | `cloudflared` configuration used for Quick and named tunnels                                                                                                         |
| `EVENTFORGE_DATABASE_URL`              | `DATABASE_URL`                   | Postgres connection string for the `migrate` command only                                                                                                            |
| `EVENTFORGE_TUNNEL_BASE_DOMAIN`        | `eventforge.dev`                 | Hosted only: domain for managed tunnel hostnames                                                                                                                     |

`pnpm docs:env` lists every `EVENTFORGE_*` name the code reads that this guide
does not mention, and fails if there is one.

### Hosted API switches

Set in `apps/cloudflare/wrangler.jsonc`. A missing or unreadable limit counts as zero.

- `HOSTED_WEBHOOKS_ENABLED`: anything but `true` refuses provider webhooks with 503.
- `SIGNUP_ENABLED`: anything but `true` closes sign-up.
- `AI_MODEL`: the Workers AI model for investigations.
- `SIGNUP_DAILY_LIMIT`, `MAIL_DAILY_LIMIT` (unset means 200 and 1000), `AI_DAILY_RUN_LIMIT`, `AI_WORKSPACE_RUN_LIMIT`, `WORKSPACE_EVENT_LIMIT`: see
  [the hosted service](HOSTED_SERVICE.md).

Three settings of the hosted API Worker are unset, and therefore off:

- `OPERATOR_ALERT_EMAIL`: where alerts about daily limits are sent. Unset, they are only logged. This
  repository is public, so set it as a secret:
  `npx wrangler secret put OPERATOR_ALERT_EMAIL --env production`.
- `SECURITY_NOTIFICATION_EMAILS`: only the exact value `true` sends an email after a password change.
- `RETENTION_CLEANUP`: `report` counts expired rows and `delete` removes them. See
  [the delivery runbook](DURABLE_DELIVERY_RUNBOOK.md). Unset, only unconfirmed sign-ups (7 days),
  sign-up attempts and daily counters (2 days) and old code proofs are removed.

### Concealed waitlist and analytics

The public landing page does not advertise the waitlist in its navigation. The
direct route is:

```text
https://eventforge.dev/waitlist
```

The form posts only a normalized email, source, and consent timestamp to the
public Cloudflare API surface at `/v1/waitlist`. It uses a honeypot,
exact-origin CORS, D1 uniqueness, and a five-submissions-per-IP-per-hour
limit. Emails are stored in the production `eventforge-control` D1 database;
payloads are never accepted by this route.

Production is configured through the public runtime file
`apps/console/public/analytics-config.json`, with the GA4 fallback tracked in
`apps/console/.env.production` so every production build remains tagged. These
are public project identifiers, not secret credentials. For a different project
or preview environment, override the values before building the console:

```bash
export VITE_POSTHOG_KEY="phc_..."
export VITE_POSTHOG_HOST="https://us.i.posthog.com"
export VITE_GA_MEASUREMENT_ID="G-XXXXXXXXXX"
pnpm --filter @eventforge/console deploy:cloudflare
```

PostHog, Google Analytics and Ahrefs load only after the visitor accepts in the
banner, and never on the console. The answer is kept in the browser as
`eventforge-analytics-consent`; the privacy notice has a button to change it.
Ahrefs is loaded by `src/analytics.ts`, not by a tag in the HTML. The content
security policy blocks the Cloudflare Web Analytics beacon, which the edge can
add to the HTML without asking.

EventForge emits anonymous `page_view`, `waitlist_submit_started`,
`waitlist_submitted`, and `waitlist_submit_failed` events. Email addresses and
form payloads are never sent to PostHog or Google Analytics. Create the
PostHog project and GA4 web stream in their respective accounts, then update
the public runtime IDs or provide replacement build-time IDs. Keep all private
credentials outside source control and the browser bundle.

The API worker's D1 migration and rate-limit secret are provisioned with:

```bash
npx wrangler d1 migrations apply eventforge-control-production --remote \
  --config apps/cloudflare/wrangler.jsonc --env production
openssl rand -base64 32 | npx wrangler secret put WAITLIST_RATE_LIMIT_SECRET \
  --config apps/cloudflare/wrangler.jsonc --env production
```

### Provider and relay settings

Provider secrets are only needed for live provider traffic. Demo events do not
need them. For GitHub relay development, `gh` must be authenticated and
`cloudflared` must be installed.

| Variable                                                                      | Meaning                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_WEBHOOK_SECRET`                                                       | GitHub signature verification secret                                                                                                                                                                                                                                                                                                                                                                     |
| `LINEAR_WEBHOOK_SECRET`                                                       | Linear signature verification secret                                                                                                                                                                                                                                                                                                                                                                     |
| `SENTRY_WEBHOOK_SECRET`                                                       | Sentry signature verification secret                                                                                                                                                                                                                                                                                                                                                                     |
| `EVENTFORGE_GITHUB_REPOSITORY`                                                | Explicit `OWNER/REPOSITORY` when auto-detection is ambiguous                                                                                                                                                                                                                                                                                                                                             |
| `EVENTFORGE_ALLOWED_REPOS`                                                    | Comma-separated `OWNER/REPOSITORY` list the built-in GitHub workflows may propose writes for. Defaults to `EVENTFORGE_GITHUB_REPOSITORY`, then the demo repository. Evaluated against the repository in the HMAC-verified payload. When set, it narrows stored built-in policies at startup, never adds repositories to them, and a policy change that names a repository outside it is refused with 400 |
| `EVENTFORGE_CI_WORKFLOWS`                                                     | Optional comma-separated GitHub Actions workflow names; when set, only failed `workflow_run` deliveries for these names start an investigation                                                                                                                                                                                                                                                           |
| `EVENTFORGE_API_TOKEN`                                                        | Optional local bearer token. When set, every route except `/health` and `/webhooks/*` requires `Authorization: Bearer <token>` (the Hermes plugin sends it from its secret store)                                                                                                                                                                                                                        |
| `EVENTFORGE_NOTIFY_URL` / `EVENTFORGE_NOTIFY_SECRET`                          | Pair for the signed outbound run notification sink, see `NOTIFICATION_SINKS.md`                                                                                                                                                                                                                                                                                                                          |
| `EVENTFORGE_STORE`                                                            | `memory` (default) or `cloudflare`: persist plane state in the `eventforge-state` Worker, see `DURABLE_STATE.md`                                                                                                                                                                                                                                                                                         |
| `EVENTFORGE_STATE_URL` / `EVENTFORGE_STATE_TOKEN`                             | Worker URL (https) and its bearer token, required with `EVENTFORGE_STORE=cloudflare`                                                                                                                                                                                                                                                                                                                     |
| `EVENTFORGE_STATE_SPOOL`                                                      | Optional local JSONL file that holds unacknowledged writes across crashes and outages                                                                                                                                                                                                                                                                                                                    |
| `EVENTFORGE_STATE_HYDRATE_TIMEOUT_MS`                                         | How long startup retries loading state before exiting (default 60000)                                                                                                                                                                                                                                                                                                                                    |
| `EVENTFORGE_CLOUDFLARED_BIN`                                                  | Cloudflared executable path                                                                                                                                                                                                                                                                                                                                                                              |
| `EVENTFORGE_CLOUDFLARED_TUNNEL` / `EVENTFORGE_CLOUDFLARED_PUBLIC_URL`         | Pair for a pre-created named tunnel                                                                                                                                                                                                                                                                                                                                                                      |
| `EVENTFORGE_TUNNEL_PROVISIONING_URL` / `EVENTFORGE_TUNNEL_PROVISIONING_TOKEN` | Pair for authenticated hosted tunnel provisioning                                                                                                                                                                                                                                                                                                                                                        |

Cloudflare account credentials (`CLOUDFLARE_ACCOUNT_ID`,
`CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN`, and
`EVENTFORGE_TUNNEL_NAMING_KEY`) belong only on the authenticated hosted control
plane. Never copy them into Codex, the MCP client, or a browser variable.

## Configuration precedence and safety

1. Explicit process environment supplied by Codex or the shell.
2. `.env` loaded by the repository control-plane process.
3. Launcher defaults shown above.

The MCP package does not read `.env` from an arbitrary remote project. Set
launcher variables explicitly in Codex when using zero-checkout mode. The
standalone launcher only auto-starts `http://` loopback URLs; HTTPS, non-loopback
hosts, invalid ports, and remote HTTP bindings fail closed.

## Verification checklist

After any configuration change:

```bash
codex mcp list
curl --fail http://127.0.0.1:4310/health
pnpm --filter @eventforge/mcp-server pack:check
pnpm plugin:check
```

For a release-quality verification from a clean checkout, run:

```bash
pnpm quality
```

A successful MCP connection exposes every tool named in `EVENTFORGE_TOOL_NAMES`,
in [`packages/mcp-server/src/server.ts`](../packages/mcp-server/src/server.ts).
That list is the current one; it reads today:

`listen_for_webhook`, `emit_event`, `query_memory`, `spawn_subagent`,
`approve_action`, `forge_mcp`, `approve_forge`, `list_events`, `list_workflows`,
`list_runs`, `list_pending_actions`, and `list_audit_entries`.

## Remove or reset a configuration

```bash
codex mcp remove eventforge
```

Then remove any matching `mcp_servers.eventforge` block from
`~/.codex/config.toml`. Removing the MCP registration does not delete local
EventForge data or provider webhooks. In a checkout that used the GitHub relay,
`pnpm relay:cleanup` removes the recorded webhook after showing it and asking.
