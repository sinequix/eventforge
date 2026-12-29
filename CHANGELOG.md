# Changelog

Item codes (CORE2, SITE3…) refer to `workfiles/KILLER_FEATURES_BACKLOG.md` and, for the second round,
`workfiles/KILLER_FEATURES_BACKLOG_2.md`.

## Unreleased: legal pages and analytics consent

- The terms and the privacy notice name who runs the service, how to reach them, the minimum age
  (18), your rights, who receives data, and the law and courts that apply. Sign-up asks you to
  confirm your age.
- Public pages ask before loading PostHog, Google Analytics or Ahrefs. Nothing loads or is stored
  until you accept, and the privacy notice lets you change the answer. The Cloudflare Web Analytics
  beacon is blocked.

## Unreleased: memory and limit alerts

- Hosted investigations of real deliveries no longer read the summaries of earlier runs, and those
  summaries are kept as unverified. They repeat text that third parties wrote.
- An alert is logged, and emailed if `OPERATOR_ALERT_EMAIL` is set, when a daily limit of the whole
  service reaches 80% and 100%.

## Reloading keeps the session

- Reloading the console no longer signs the user out. The request token is kept in the session storage
  of that tab, and the server still needs it together with the session cookie. Public pages drop it
  before any analytics load, so opening one in the same tab ends the sign-in there. A new tab still
  asks to sign in.

## Unreleased: password reset

- The sign-in page has "Forgot your password? Reset it". The emailed link signs in and opens a form
  for the new password. The account panel can send the same link.
- Saving a password without the current one asks for an authenticator code when the account needs it.
  Before, it only showed an error.

## Hosted data, sign-up and approvals

The hosted console works with real data. The contract is in `workfiles/HOSTED_SERVICE.md`.

- Each workspace keeps its events, investigations, proposals, connector drafts and audit trail in its
  own Durable Object, behind `/api/v1/*`.
- Signed GitHub, Linear and Sentry webhooks arrive at a connection the owner creates in the console.
- Investigations run on Workers AI, with a daily limit per workspace and one for the whole service.
  Investigations of real deliveries are read-only. Only the bundled demo produces a proposal, and
  approving it executes nothing.
- Anyone can create an account with an email address, and delete it with its data.
- Decisions, workflow changes and policy changes need a recent code from an authenticator app.
- Sign-in links have a daily limit per address and for the whole service. New accounts together can
  use at most half of the day's links and investigations.
- Unconfirmed sign-ups are removed after seven days.
- Before deploying: apply control migration `0008_hosted_service.sql`.

## 2026-12-27: second round of features

Merged to `master`; the state service, API and site are deployed. What still needs a person, a real
account, a browser or a cluster is under "Still to test".

### Changes that need action when upgrading

- Managed tunnels need `EVENTFORGE_TUNNEL_PROVISIONING_TOKEN`; `EVENTFORGE_API_TOKEN` is no longer
  used for provisioning (CORE13).
- Webhook runs and operator runs have separate hourly quotas, so the default total rises from 20 to
  40 runs per hour and workspace (CORE7).
- The MCP tool `list_events` withholds unverified payloads by default (CORE4), and the Hermes tool
  `ef_list_events` returns an object instead of a list (PLUG3).
- The Hermes plugin only reads its configured workspace (PLUG4).
- Desktop builds read `.env.desktop`, no longer `.env.production`.
- Stored edits to built-in workflows now win over configuration, which can only narrow them. With
  durable state, add a new repository through the policy route: changing `EVENTFORGE_ALLOWED_REPOS`
  alone can leave a workflow with no repositories (CORE17). The console then shows
  "Repositories: None", and that workflow proposes nothing.
- The MCP tool `approve_forge` needs the `filesDigest` of the reviewed source to approve, so it cannot
  approve on a control plane from before this version.
- `PATCH /workflows/:id/policy` needs every field (CORE22), and the MCP tool `approve_action` needs
  the proposal's `version` to approve (CORE26).
- `/health` gives state details only to direct local callers or authenticated ones (CORE21), and the
  control plane answers 503 until it has finished starting (CORE20).
- The notification webhook can send two new `status` values, `expiring` and `expired` (CORE27).
- Saved always-allow rules in Hermes stop matching, so it asks again (PLUG9).
- With `EVENTFORGE_API_TOKEN` set, the control plane that Codex starts requires it from every client
  (PLUG13).
- Compose no longer loads the database schema when it creates the volume: run the `migrate` service
  (OPS15). Helm refuses unknown names under `env` instead of ignoring them (OPS14).

### Agents and control plane

- CORE17: policy edits to built-in workflows survive a restart, and their version never goes back.
- CORE18, API10: a state-service outage no longer sets valid records aside.
- CORE19: issue reviews, which use no model, do not count against the agent quota.
- CORE20: a control plane that finds its port taken leaves the stored state alone, and the embedded
  one reuses a healthy instance.
- CORE21: public health answers carry no internal details.
- CORE22: an incomplete policy change is refused and names what is missing.
- CORE23: workflows can be enabled and disabled.
- CORE24: read-only investigations for Sentry and Linear issues, disabled until someone enables them.
- CORE25: a queued or running investigation can be cancelled.
- CORE26: the MCP tool `get_action` reads one proposal, and an approval covers exactly that version.
- CORE27: a notice before a proposal expires and one when it has. New setting:
  `EVENTFORGE_EXPIRY_WARNING_MINUTES` (default 60, 0 turns the first notice off).
- CORE28: preview of a policy change against recent events, in local mode.
- Approving a drafted connector covers exactly the files that were read. If they changed, the decision
  is refused with 409. This applies to the control plane, MCP and Hermes.
- With `EVENTFORGE_ALLOWED_REPOS` set, a policy change to a built-in workflow cannot add a repository
  outside it.
- CORE2: stored memory reaches the agent as untrusted data, and a run started by a verified event
  only receives verified memory. Records without an origin count as unverified.
- CORE5: every automatic run counts against the hourly quota, and runs over the concurrency limit
  wait as `queued`. When the quota or the queue is full, the event is stored and the run is marked
  `failed` with a reason starting `Not started:`.
  - New settings: `EVENTFORGE_AGENT_CONCURRENCY` (default 2) and `EVENTFORGE_AGENT_QUEUE_LIMIT`
    (default 50). An empty or non-positive value stops startup.
  - Release together with CORE7: without it, two hung runs would stop the queue.
- CORE7: agent runs time out, runs orphaned by a restart are closed, and a workflow disabled while
  its run waits is not executed. New settings: `EVENTFORGE_AGENT_RUN_TIMEOUT_SECONDS` (default 900)
  and `EVENTFORGE_WEBHOOK_RUNS_PER_HOUR` (defaults to `EVENTFORGE_AGENT_RUNS_PER_HOUR`).
- CORE6: `/agent-runs` answers at once, a retry returns the same run, and a slow relay reports that
  it is starting.
- CORE8: proposals show the agent's findings, actions, validation and real risk.
- CORE9: one pending proposal per failed commit, even if GitHub reports the failure twice.
- CORE10: workflow and policy changes are audited and versioned by the server.
- CORE11: expired proposals are marked and audited without anyone deciding them.
- CORE12: a webhook repeated under a new delivery id counts as a duplicate.
- CORE13: the relay state shows when the tunnel goes down.
- CORE14: one record the state service refuses no longer blocks the rest.
- CORE15: the embedded control plane uses its durable store or refuses to start, and exits with its
  parent process. New setting: `EVENTFORGE_EXIT_WITH_PARENT` (only `false` turns it off).
- CORE16: lists accept `limit` and `cursor`, and local `GET /runs` honours `workspaceId`.
- CORE4: three read-only MCP tools, `list_runs`, `list_pending_actions` and `list_audit_entries`.

### Hosted API

- API5: scheduled cleanup of expired sign-in links, expired sessions and failed deliveries older
  than 30 days. Off by default; `RETENTION_CLEANUP` accepts `report` and `delete`. Waitlist data is
  not covered, because no retention period is defined for it.
- API11: a forgotten password can be replaced within 10 minutes of signing in with an emailed link,
  once per link. Whoever controls the mailbox can then change the password, not only sign in; the
  owner accepted this on 2026-12-27.
- API12, API13: duplicate queue messages respect the retry wait, and overlapping publishers do not
  send twice. The queue remains off.
- API14: the waitlist limit holds under concurrent requests.
- API15: a repeated delivery that arrives at the same moment is answered as a duplicate.
- API16: one session can be signed out.
- API17: an optional email after a password change, off unless `SECURITY_NOTIFICATION_EMAILS` is
  `true`. Sign-ins from new devices are not covered: the stored data cannot tell them apart.

### Console

- CON13, CON14: a decision is never silently ignored, and dialogs show failures and the current
  status of the item.
- CON15, CON19: every draft, run and event can be opened; events have search and filters.
- CON16, CON17: errors read as sentences, and a control plane that needs a token is explained.
- CON18: background refreshes leave the refresh button alone.
- CON20, CON21: run details with findings and risk, and retry of a failed run.
- CON22, CON23: decision history, and a queue ordered by urgency with its count in the tab title.
- CON24: a warning for hidden characters in what is about to be approved.
- CON25: workflows can be turned on and off, and a run can be cancelled.
- CON26: one session can be signed out, and the account panel has a path for a forgotten password.
- A click on a desktop notification opens its proposal, without deciding anything.
- CON4: the approval queue empties when everything is decided, and errors, empty lists and demo
  results are described as they are.
- CON6: an event inspector with the redacted payload and its runs, actions and audit entries.
- CON7: search, filter and JSON export for the audit trail.
- CON8: read-only view of workflows and policy.
- CON9: memory search with origin, date and tags.
- CON10: runtime and relay status.
- CON11: the hosted console says that event data is not available there and how to run it locally.
- CON12: more readable small text and times, a reload screen after a crash, and the logo in the
  desktop app.

- CON5: the console shows when it is offline and recovers alone, hung requests time out, changes
  appear at once, and polling pauses while the tab is hidden.
- Account panel for hosted sign-ins: list sessions, sign out other sessions, set or change the
  password.

### Site and sign-in

- SITE2: failed sign-in requests show an error and can be retried, a blocked Turnstile script is
  reported, and `/api` answers 502 when the API is unreachable.
- The desktop bundle uses relative asset paths.
- SITE3, SITE4: the site no longer announces endpoints that do not exist, and marks planned
  features and prices as planned.
- SITE5: unknown addresses answer 404 instead of the home page.
- SITE6: `/features` and `/waitlist` have their own title and description, and `/console` is not
  indexed. The social preview image is still missing.
- SITE7: the install command works when pasted and has a copy button.
- SITE8: a menu button on phones.
- SITE9: scripts and styles are cached, and public pages no longer download the console.
- SITE10: a "Forged or signed?" simulation that runs in the browser.
- SITE11: one GitHub request per tab.
- SITE12, SITE14, SITE21: no claims about custom webhooks, hosted events or unsubscribing that are
  not true.
- SITE13, SITE19: an MCP tool reference built from the server's code, and evidence for each status.
- SITE15: page views are no longer lost while analytics loads.
- SITE16: `/ai-info` and `llms.txt` match the current commands.
- SITE17, SITE22: a walkthrough from the first event to an approval, linked from the footer.
- SITE18: the public pages can be read without JavaScript.
- SITE20: the simulation also shows a changed body and a repeated delivery.

### Hermes plugin

- PLUG2, PLUG3: events are not injected twice, and `ef_list_events` returns a bounded digest marked
  as untrusted. The result is now `{note, events, total, omitted}` instead of a list.
- PLUG4, PLUG5: reads use the configured workspace, and loopback requests never use a proxy.
- `ef_approve_forge` explains a decision that was refused.
- Provider, topic and repository in the injected context are cleaned and marked as untrusted.
- PLUG7: `/eventforge pending`, `runs` and `show <id>`, and the tools `ef_list_runs` and
  `ef_list_audit`.
- PLUG8 (Codex plugin): the session hook prints the control plane's state and pending approvals.
- PLUG9: prompts show the target, and always-allow covers only that target.
- PLUG10: an approval without a version that was shown is refused; rejecting still works.
- PLUG11, PLUG12: proposals, memory and `replay` clean provider text and mark it as untrusted.
- PLUG13 (Codex plugin): the MCP server receives the API token by name.
- PLUG14: a drafted connector's source can be read before deciding, with a digest.
- PLUG15, PLUG17: `ef_get_event` traces one event, and `/eventforge match` lists fitting workflows.
- PLUG16: a notice when a run started from the session finishes or waits for approval.
- PLUG18: `/eventforge doctor`.
- PLUG19 (Codex plugin): the skill shows each proposal, asks the person and passes the version shown.
- A connector cannot be approved from Hermes when its draft could not be read. Rejecting still works.

### Desktop and deployment

- OPS2: the desktop app opens with a warning when port 4311 is taken.
- OPS3: the Helm chart has one `securityContext` per container, and CI rejects duplicate keys.
- OPS4: the Helm network policy covers only this release's pods and allows DNS, the tunnel and the
  configured egress.
- OPS5, OPS6: the README and the configuration guide match the code; `pnpm docs:env` lists settings
  that are not documented.
- OPS7: `pnpm run doctor` checks a local installation without changing it.
- OPS8: CI runs an end-to-end smoke test, and the Hermes tests on macOS.
- OPS9: the desktop app notifies about new pending approvals and shows a dock badge.
- The desktop window now receives its bridge. Before this, its preload script could not load inside
  the sandbox, so requests never went through the desktop app.
- OPS10, OPS11, OPS19: `doctor` reports a broken relay, follows `PORT`, checks more and has `--json`.
- OPS12: `pnpm dev:desktop` builds the console first.
- OPS14, OPS15, OPS20: Helm accepts extra settings, runs migrations on request, and refuses a network
  policy that would cut the tunnel. New values: `extraEnv`, `extraEnvFrom`, `migrations.enabled`
  (off) and `networkPolicy.ingressFrom` (any source).
- OPS16: desktop connection settings (Cmd/Ctrl+,), with the token encrypted by the system.
- OPS17: clicking a notification sends the proposal to the console.
- OPS18: `pnpm relay:cleanup` removes the webhook that local development created, after asking.

### Fixed during the combined test and review

- A password sign-in that overlaps a password change no longer keeps a session opened with the old
  password.
- Hermes marks approval text as cut when blank or invisible characters hide the rest of it.
- A brief D1 or R2 failure no longer quarantines a delivery, a spare queue message no longer ends
  another consumer's last attempt, and an uncertain write keeps its payload. The queue remains off.
- The retention cleanup keeps a sign-in link while it can still prove a password replacement.
- Waiting agent runs no longer start while the control plane shuts down.
- Dialogs: Tab stays inside a decided draft, focus returns after "Keep running", and a slow
  cancellation does not reopen a closed run.

### Tested on the combined branch

- [x] All suites, typecheck, lint, format and builds; Codex plugin bundles regenerated.
- [x] `docs:env`, `doctor:test`, `relay:test`, `smoke`, the Python suites and the Codex hook test.
- [x] The state Worker, the control plane and the Hermes plugin running together, on local servers:
      a tightened policy, its version, an enabled workflow and an approved connector survive a
      restart; a blocked proposal stays blocked and can be rejected; a wrong version or digest is
      refused with 409.
- [x] A second control plane on the same port refuses to start.
- [x] The built site on a local Worker: 16 addresses with the expected status, redirect, cache and
      indexing headers, and an empty `/console` document.
- [x] The desktop bridge exists in a sandboxed Electron window.

### Still to test

- [ ] Desktop connection settings with a wrong token, a stopped server and a remote HTTP address.
- [ ] Two MCP clients starting together.
- [ ] State-service outage longer than a minute: nothing is lost once it returns.
- [ ] Hosted password replacement: allowed after an emailed link, refused for a password session and
      after 10 minutes, a second try with the same link refused, and the other
      sessions closed.
- [ ] Hermes: the version travels from the prompt to the decision, always-allow asks again for another
      target, and hostile text in every chat platform in use.
- [ ] Console: decide while another operation runs, 60 or more events, retry with the quota used up,
      cancel a run, enable the Sentry and Linear workflows in the browser and in the desktop app, and
      sign out another session and then the current one.
- [ ] Codex: a proposal whose text asks to be approved still waits for the person's answer.
- [ ] Campaign links record only `utm_*` values, never `token`, and nothing on `/console`.
- [ ] Site in a browser: no hydration warnings, nothing sent by the simulation.
- [ ] `docker compose run --rm --build migrate` on a new and an existing volume; Helm migration Job,
      including a failure; `relay:cleanup` only on a scratch repository.
- [ ] The same site addresses after deploying, and the email sign-in link.
- [ ] Site at 375 px, copied install command, signature simulation without network requests.
- [ ] No server left running after the smoke tests or after closing the MCP client.
- [ ] Upgrade with existing stored data: old memory, events, runs and proposals load.
- [ ] Repeated webhook, `check_run` plus `workflow_run` for one commit, proposal expiry, policy
      change before an approval.
- [ ] Kill `cloudflared` and request the relay again; state service refusing one record.
- [ ] `RETENTION_CLEANUP=report` on preview. `delete` needs explicit approval first.
- [ ] Network policy on a cluster: DNS, tunnel and egress.
- [ ] Codex session hook within its 2-second limit; Hermes `pending`, `runs` and `show`.
- [ ] Desktop notification, badge and click; event inspector, audit export and memory search.
- [ ] Hung and orphaned runs release their slot; the queue drains and resumes after a restart.
- [ ] A busy repository's webhooks do not use up the quota for CI failures or manual runs.
- [ ] Real sign-in by password and by email, with Turnstile allowed and blocked.
- [ ] Account panel with a real account: sessions, sign out others, first password, password change.
- [ ] Console dialogs, blocked Forge drafts, offline recovery and hidden-tab behaviour in a browser.
- [ ] Desktop app: loads from `file://`, port 4311 taken, minimised window, clean quit.
- [ ] A running Hermes: approval prompts, event digest, workspace, `HTTP_PROXY` set.

### Known gaps

- There is no per-client rate limit on the hosted API.
- The Compose `app` profile and the Helm chart do not serve yet: the control plane refuses to start in
  remote mode without an authenticator.
- Nothing writes to the desktop app's local memory service.
- The Hermes tools `ef_forge_mcp`, `ef_emit_event` and `ef_listen_for_webhook` return the control
  plane's answer without bounding it or marking it as untrusted.
- Items waiting for an owner decision are listed in `workfiles/KILLER_FEATURES_BACKLOG_2.md`.

## 2026-12-27: merged to `master`, hosted parts live

- API: sign-in lockout, session list and revocation, password changes, and quarantine of messages
  that cannot be processed (API1-4, API6-8).
- State Worker: bounded pages and requests, clean rejection of bad input (API9, #76, #84).
- Delivery queue: no repeated re-sends, and unreadable rows are set aside. The queue remains off
  (#83).
- CORE1: approvals are bound to the content of the policy, and rejecting is always possible (#78).
- CORE3: stricter Forge validation, and a second decision is refused with 409 (#85).
- CON1, CON2, CON3: stable dialog focus, blocked drafts listed with their findings, and proposal
  details with clear refusals (#80, #87).
- SITE1: sign-in links stay out of analytics (#82).
- PLUG1, PLUG6: Hermes asks before every side effect and shows what is approved (#75, #86).
- OPS1: the desktop app only talks to its control plane (#81).
