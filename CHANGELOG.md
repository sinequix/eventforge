# Changelog

Item codes (CORE2, SITE3…) refer to `workfiles/KILLER_FEATURES_BACKLOG.md`.

## Unreleased: built, pending the final test pass

These changes are on `integration/killer-features`. They are not on `master` and not deployed.

- Tested on their own lane, never combined: CORE2, CORE5, CON5, the account panel, SITE2, the
  desktop asset paths, PLUG2 to PLUG5, OPS2 and OPS3.
- Written and never run, not even type-checked: everything else in this section.

### Changes that need action when upgrading

- Managed tunnels need `EVENTFORGE_TUNNEL_PROVISIONING_TOKEN`; `EVENTFORGE_API_TOKEN` is no longer
  used for provisioning (CORE13).
- Webhook runs and operator runs have separate hourly quotas, so the default total rises from 20 to
  40 runs per hour and workspace (CORE7).
- The MCP tool `list_events` withholds unverified payloads by default (CORE4), and the Hermes tool
  `ef_list_events` returns an object instead of a list (PLUG3).
- The Hermes plugin only reads its configured workspace (PLUG4).
- Desktop builds read `.env.desktop`, no longer `.env.production`.

### Agents and control plane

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

### Console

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

### Hermes plugin

- PLUG2, PLUG3: events are not injected twice, and `ef_list_events` returns a bounded digest marked
  as untrusted. The result is now `{note, events, total, omitted}` instead of a list.
- PLUG4, PLUG5: reads use the configured workspace, and loopback requests never use a proxy.
- `ef_approve_forge` explains a decision that was refused.
- Provider, topic and repository in the injected context are cleaned and marked as untrusted.
- PLUG7: `/eventforge pending`, `runs` and `show <id>`, and the tools `ef_list_runs` and
  `ef_list_audit`.
- PLUG8 (Codex plugin): the session hook prints the control plane's state and pending approvals.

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

### To test at the end

- [ ] All suites, typecheck, lint and builds on the combined branch; Codex plugin bundles
      regenerated with `pnpm plugin:check`.
- [ ] Both `helm template` commands added to CI (Helm was not available locally).
- [ ] New commands: `pnpm docs:env`, `pnpm doctor:test`, `pnpm run doctor`, `pnpm smoke`,
      `python3 -m unittest discover -s scripts -p 'test_*.py'` and
      `node --test plugins/eventforge/hooks/session-start.test.mjs`.
- [ ] First on the site, with real Cloudflare assets: `/console` and its deep links, `/features`,
      `/waitlist` and `/ai-info` answer 200 without redirect loops, unknown paths answer 404, and
      the email sign-in link still works.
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

- Policy edits to built-in workflows are lost on restart, because the built-in versions replace the
  stored ones. This predates these changes.
- The event feed shows only the seven latest events, so older ones cannot be opened.
- The waitlist page logo still uses an absolute path.
- There is no per-client rate limit on the hosted API, and a forgotten password cannot be replaced.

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
