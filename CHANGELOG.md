# Changelog

Item codes (CORE2, SITE3…) refer to `workfiles/KILLER_FEATURES_BACKLOG.md`.

## Unreleased: built, pending the final test pass

These changes are on `integration/killer-features`. They are not on `master` and not deployed.
Work up to CORE5 below was tested on its own lane, but the combination has not been tested.

### Agents and control plane

- CORE2: stored memory reaches the agent as untrusted data, and a run started by a verified event
  only receives verified memory. Records without an origin count as unverified.
- CORE5: every automatic run counts against the hourly quota, and runs over the concurrency limit
  wait as `queued`. When the quota or the queue is full, the event is stored and the run is marked
  `failed` with a reason starting `Not started:`.
  - New settings: `EVENTFORGE_AGENT_CONCURRENCY` (default 2) and `EVENTFORGE_AGENT_QUEUE_LIMIT`
    (default 50). An empty or non-positive value stops startup.
  - Do not release before CORE7: two hung runs would stop the queue.

### Console

- CON5: the console shows when it is offline and recovers alone, hung requests time out, changes
  appear at once, and polling pauses while the tab is hidden.
- Account panel for hosted sign-ins: list sessions, sign out other sessions, set or change the
  password.

### Site and sign-in

- SITE2: failed sign-in requests show an error and can be retried, a blocked Turnstile script is
  reported, and `/api` answers 502 when the API is unreachable.
- The desktop bundle uses relative asset paths.

### Hermes plugin

- PLUG2, PLUG3: events are not injected twice, and `ef_list_events` returns a bounded digest marked
  as untrusted. The result is now `{note, events, total, omitted}` instead of a list.
- PLUG4, PLUG5: reads use the configured workspace, and loopback requests never use a proxy.
- `ef_approve_forge` explains a decision that was refused.

### Desktop and deployment

- OPS2: the desktop app opens with a warning when port 4311 is taken.
- OPS3: the Helm chart has one `securityContext` per container, and CI rejects duplicate keys.

### To test at the end

- [ ] All suites, typecheck, lint and builds on the combined branch; Codex plugin bundles
      regenerated with `pnpm plugin:check`.
- [ ] Both `helm template` commands added to CI (Helm was not available locally).
- [ ] Hung and orphaned runs release their slot; the queue drains and resumes after a restart.
- [ ] A busy repository's webhooks do not use up the quota for CI failures or manual runs.
- [ ] Real sign-in by password and by email, with Turnstile allowed and blocked.
- [ ] Account panel with a real account: sessions, sign out others, first password, password change.
- [ ] Console dialogs, blocked Forge drafts, offline recovery and hidden-tab behaviour in a browser.
- [ ] Desktop app: loads from `file://`, port 4311 taken, minimised window, clean quit.
- [ ] A running Hermes: approval prompts, event digest, workspace, `HTTP_PROXY` set.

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
