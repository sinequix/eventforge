# Hosted service

What `eventforge.dev/console` serves after sign-in, and the contract its parts share. Owner decisions
of 2026-12-27: investigations run on Workers AI, decisions need an authenticator app, and sign-up is
open.

## Shape

- The browser talks only to `https://eventforge.dev/api/*`, proxied to the API Worker
  (`apps/cloudflare`). The session cookie stays `SameSite=Strict`, and every request carries
  `x-eventforge-request-token`.
- Each workspace has one `WorkspacePlane` Durable Object. It keeps the records of `@eventforge/core`
  in its own SQLite and is the only writer. No request names a workspace: it comes from
  `workspace_memberships`.
- Providers post to `https://hooks.eventforge.dev/webhooks/<provider>/<connection id>`. The signature is
  checked with that connection's secret before anything is stored. The event is stored before the
  answer is sent.
- An alarm of the object runs investigations on Workers AI, within a daily limit per workspace and one
  for the whole service. An investigation calls no tool and writes nowhere but its own record.
  Provider deliveries are investigated without the summaries of earlier runs: those repeat text that
  third parties wrote, so they are kept as unverified.
- Investigations of provider deliveries are read-only and never lead to a proposal. The bundled demo
  does, so a team can see how a decision works.
- Approving a proposal records the decision. Nothing executes it.

## Data API: `/api/v1/*`

Same paths and response shapes as the local control plane, so the console uses one client:
`GET /health /events /actions /actions/:id /runs /audit /workflows /memory /connectors /forge /relay`,
`POST /agent-runs /agent-runs/:id/cancel /actions/:id/decision /forge /forge/:id/decision /events/demo`,
`PATCH /workflows/:id/enabled /workflows/:id/policy`. `/relay` answers 409.

Webhook connections:

- `GET /connections` → `[{ id, provider, url, enabled, createdAt, lastReceivedAt? }]`
- `POST /connections` `{ provider, secret? }` → 201, the same object plus `secret`. The secret is shown
  this once. GitHub: leave `secret` out and one is generated. Linear and Sentry create their own once
  they have the address: leave it out and the connection starts with `enabled: false` and no `secret`.
- `POST /connections/:id/secret` `{ secret }` → the connection, enabled. 16 to 256 characters. Also
  replaces the secret of an enabled connection.
- `DELETE /connections/:id` → `{ ok: true }`
- `GET /usage` → `{ runsToday, runsPerDay, eventsToday, eventsPerDay, retentionDays }`

Errors are `{ error: string, code?: string }`. Codes the console acts on:

| Status | Code                      | Meaning                                                     |
| ------ | ------------------------- | ----------------------------------------------------------- |
| 401    | `UNAUTHENTICATED`         | No valid session: show the sign-in page                     |
| 403    | `MFA_ENROLLMENT_REQUIRED` | No authenticator app yet: open its setup                    |
| 403    | `MFA_REQUIRED`            | No code in the last 15 minutes: ask for one, then try again |
| 403    | `FORBIDDEN`               | The role does not allow it                                  |
| 429    | `LIMIT_REACHED`           | A daily limit was reached; `error` says which               |

Roles: viewers read; operators run, cancel, forge and decide; owners and admins manage connections;
owners change workflows and policy and decide connector drafts. A recent code is needed for every
decision and for every workflow or policy change.

## Account API: `/api/auth/*` (additions)

Errors keep that surface's `application/problem+json` shape, with `code` and `detail`.

- `POST signup` `{ email, turnstileToken, acceptTerms: true }` → always `202 { accepted: true }`
  whether or not the address is known. A new address gets an identity and a confirmation link; a known
  one gets an ordinary sign-in link. `403 SIGNUP_CLOSED` unless `SIGNUP_ENABLED` is `"true"`;
  `400 TERMS_REQUIRED`; `400 CAPTCHA_REQUIRED`; `429 RATE_LIMITED`.
- `POST verify` creates the workspace and its owner membership on the first confirmed sign-up link.
- `GET config` adds `signupEnabled: boolean`.
- `GET session` adds `mfa: { enrolled: boolean, verifiedAt?: string, recoveryCodesLeft: number }`.
- `POST mfa/setup` → `{ secret, otpauthUrl }`. Needs a sign-in in the last 10 minutes
  (`403 RECENT_SIGN_IN_REQUIRED`); `409 ALREADY_ENROLLED`.
- `POST mfa/confirm` `{ code }` → `{ recoveryCodes: string[], verifiedAt }`. Codes are shown once.
- `POST mfa/verify` `{ code }` → `{ verifiedAt }`. Takes a 6-digit code or a recovery code.
  `403 INVALID_CODE`; `429 RATE_LIMITED` after 5 failures in 15 minutes.
- `POST mfa/disable` `{ code }` → `{ ok: true }`.
- `POST account/delete` `{ email }` → `{ ok: true }` and clears the cookie. Needs a recent code when
  enrolled (`403 MFA_REQUIRED`), otherwise a recent sign-in. Deletes the identity, its sessions, and
  every workspace it alone belongs to, with its data.

## Limits and retention

| Setting                  | Production | Meaning                                     |
| ------------------------ | ---------- | ------------------------------------------- |
| `SIGNUP_ENABLED`         | `"true"`   | Anything else closes sign-up                |
| `SIGNUP_DAILY_LIMIT`     | 200        | Sign-up requests in 24 hours, whole service |
| `AI_DAILY_RUN_LIMIT`     | 500        | Investigations a day, whole service         |
| `AI_WORKSPACE_RUN_LIMIT` | 20         | Investigations a day per workspace          |
| `WORKSPACE_EVENT_LIMIT`  | 1000       | Events a day per workspace                  |
| `MAIL_DAILY_LIMIT`       | 1000       | Sign-in links a day, whole service          |

In its first seven days a workspace gets 5 investigations a day, and all new accounts together can use
at most half of the investigations and half of the links, so opening many accounts cannot leave the
others without. One address gets at most 20 links a day.

The scheduled job checks the limits of the whole service every five minutes: sign-ups, investigations,
links, and the half that new accounts may use. At 80% and again at 100% it logs `daily_limit_alert`,
once a day per limit, and emails `OPERATOR_ALERT_EMAIL` if that is set. On an alert, look at who is
using the service before raising a limit. `SIGNUP_ENABLED` closes sign-up.

A webhook body is at most 512 KB. Records are kept 30 days, and older ones go earlier when a workspace
holds more than 16 MB. A workspace has at most 10 webhook connections. `HOSTED_WEBHOOKS_ENABLED`
other than `"true"` refuses deliveries. Setting either AI limit to `0` stops new investigations without a deploy of code.
