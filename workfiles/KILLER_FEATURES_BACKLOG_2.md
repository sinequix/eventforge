# Killer features backlog, second round

Source: read-only audit of `integration/killer-features` at `8dd1a09` (2026-12-27). The first round
is in `KILLER_FEATURES_BACKLOG.md`. Findings come from reading the code; whoever takes an item
verifies it first and says so if it is wrong.

## Rules for this round

1. Build only. No tests, typecheck, builds, lint, servers, browsers or remote commands: everything
   is tested together at the end, from the list in `CHANGELOG.md`. Write regression tests with the
   code and leave them unexecuted.
2. Work only in your own worktree and only in your lane's files. If an item needs another file,
   report it.
3. One Conventional Commit per item, without co-authors. No push, pull request or deploy, and no new
   dependencies. The repository is public: keep messages factual, without exploit steps.
4. Never weaken policy, approval, signature, CSP or tenant boundaries. Release gates stay closed.
   Skip an item that turns out to need an owner decision, and say why.
5. Only the coordinating session merges, edits `CHANGELOG.md`, `STATUS.md` and this file, and
   regenerates the plugin bundles.

## Hosted API and state (`apps/cloudflare/**`, `apps/state/**`)

| ID    | Type        | Item                                                              |
| ----- | ----------- | ----------------------------------------------------------------- |
| API10 | Fix         | Tell a short storage failure apart from a refused record          |
| API11 | Improvement | Replace a forgotten password after signing in by email            |
| API12 | Fix         | Duplicate queue messages respect the retry wait                   |
| API13 | Fix         | Overlapping publishers do not send twice; one failure stays local |
| API14 | Fix         | Waitlist limit holds under concurrent requests                    |
| API15 | Fix         | A concurrent repeated delivery answers as a duplicate             |
| API16 | Feature     | Sign out one session                                              |
| API17 | Feature     | Security emails for account changes, off by default               |

## Core, control plane and MCP (`packages/core/**`, `apps/control-plane/**`, `packages/mcp-server/**`)

| ID     | Type    | Item                                                                |
| ------ | ------- | ------------------------------------------------------------------- |
| CORE17 | Fix     | Policy edits to built-in workflows survive a restart                |
| CORE18 | Fix     | A state-service outage does not set valid records aside             |
| CORE19 | Fix     | Issue events do not use up the agent-run quota                      |
| CORE20 | Fix     | A second control plane on a used port changes nothing               |
| CORE21 | Fix     | Public health answers carry no internal details                     |
| CORE22 | Fix     | An incomplete policy change is refused instead of filled in         |
| CORE23 | Feature | Enable and disable workflows                                        |
| CORE24 | Feature | Read-only investigations for Sentry and Linear, disabled by default |
| CORE25 | Feature | Cancel a queued or running investigation                            |
| CORE26 | Feature | MCP: show one proposal and decide on exactly that version           |
| CORE27 | Feature | Notifications for proposals that expire soon or have expired        |
| CORE28 | Feature | Preview a policy change against recent events, local mode only      |

## Console (`apps/console/src` operations console)

| ID    | Type        | Item                                                               |
| ----- | ----------- | ------------------------------------------------------------------ |
| CON13 | Fix         | A decision is never silently ignored while something else runs     |
| CON14 | Fix         | The Forge dialog shows failures and the current status             |
| CON15 | Fix         | All drafts and runs can be opened, not only the newest             |
| CON16 | Improvement | Errors read as sentences                                           |
| CON17 | Improvement | Explain a control plane that needs a token                         |
| CON18 | Fix         | Background refreshes do not disable the refresh button             |
| CON19 | Feature     | Full event feed with search and filters                            |
| CON20 | Feature     | Run details with findings, risk and validation                     |
| CON21 | Feature     | Retry a failed investigation                                       |
| CON22 | Feature     | Decision history                                                   |
| CON23 | Feature     | Approval triage: risk, expiry, order and count in the tab title    |
| CON24 | Feature     | Warn about hidden characters before a decision                     |
| CON25 | Feature     | Turn workflows on and off, and cancel a run (after CORE23, CORE25) |
| CON26 | Feature     | Sign out one session (after API16)                                 |

## Site and sign-in (`apps/console` public pages, `worker.ts`, `scripts/**`, `public/**`)

| ID     | Type        | Item                                                         |
| ------ | ----------- | ------------------------------------------------------------ |
| SITE12 | Fix         | Remove claims about custom webhooks that do not exist        |
| SITE13 | Feature     | MCP tool reference that always matches the server            |
| SITE14 | Fix         | Links to the console say what a visitor will find            |
| SITE15 | Fix         | Page views are not lost while analytics loads                |
| SITE16 | Fix         | `/ai-info` and `llms.txt` match the current commands         |
| SITE17 | Feature     | Walkthrough from the first verified event to an approval     |
| SITE18 | Improvement | `/` and `/features` have content without JavaScript          |
| SITE19 | Feature     | Each feature status links to its evidence                    |
| SITE20 | Feature     | Tampered and repeated deliveries in the signature simulation |
| SITE21 | Fix         | The waitlist promises only what exists                       |
| SITE22 | Improvement | Footer links to `/ai-info` and the walkthrough               |

## Plugins (`plugins/hermes-eventforge/**`, `plugins/eventforge/**` except `server/**`)

| ID     | Type    | Item                                                            |
| ------ | ------- | --------------------------------------------------------------- |
| PLUG9  | Fix     | Prompts show the arguments, and always-allow covers only those  |
| PLUG10 | Fix     | An approval without a known version is refused                  |
| PLUG11 | Fix     | Proposal and memory text is marked as untrusted                 |
| PLUG12 | Fix     | `/eventforge replay` cleans provider text                       |
| PLUG13 | Fix     | The Codex MCP server receives the API token, if it does not yet |
| PLUG14 | Feature | Read a connector's source before approving it                   |
| PLUG15 | Feature | One call that traces an event to its runs, proposals and audit  |
| PLUG16 | Feature | Follow-up when your run finishes or needs approval              |
| PLUG17 | Feature | Suggest the workflow that matches an event                      |
| PLUG18 | Feature | `/eventforge doctor`                                            |
| PLUG19 | Feature | Codex skill for reviewing and deciding (after CORE26)           |

## Desktop, deployment and tooling (`apps/desktop/**`, `deploy/**`, `scripts/**`, `docker-compose.yml`, `README.md`, `workfiles/CONFIGURATION.md`)

| ID    | Type        | Item                                                               |
| ----- | ----------- | ------------------------------------------------------------------ |
| OPS10 | Fix         | `doctor` reports a broken relay                                    |
| OPS11 | Fix         | `doctor` honours `PORT`                                            |
| OPS12 | Fix         | `dev:desktop` builds the console it loads                          |
| OPS13 | Fix         | The configuration guide lists the current MCP tools                |
| OPS14 | Fix         | Helm accepts extra settings instead of ignoring them               |
| OPS15 | Feature     | Database migrations as a Helm and Compose step                     |
| OPS16 | Feature     | Desktop connection settings, with the token stored safely          |
| OPS17 | Feature     | A desktop notification opens its proposal                          |
| OPS18 | Feature     | `pnpm relay:cleanup`                                               |
| OPS19 | Feature     | Deeper `doctor` checks and `--json`                                |
| OPS20 | Improvement | A network policy that would cut the tunnel fails before installing |

## Waiting for an owner decision, not built

- Privacy page, removal contact and waitlist retention; self-service unsubscribe.
- Social preview image; address for `security.txt`.
- D1 migration to hide whether an address is on the waitlist; rate-limit binding per client.
- Total cap on delivery re-sends; signing the delivery id on hosted ingress.
- Account activity log, delivery status for members, workspace invitations, deleting a workspace's
  state.
- Forgetting memories, and retention for control-plane state.
- Editing policy or starting the public relay from the console; creating workflows from Hermes.
- Whether the desktop's local memory service stays: nothing writes to it today.
- Publishing images and charts; signing, notarizing and updating the desktop app.
