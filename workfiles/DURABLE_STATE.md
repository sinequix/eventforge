# Durable control-plane state (`EVENTFORGE_STORE=cloudflare`)

By default a local control plane keeps everything in memory. With `EVENTFORGE_STORE=cloudflare`
it persists its state in the `eventforge-state` Worker (`apps/state`).

## Design

- **Storage.** One SQLite-backed Durable Object (`WorkspaceState`) per workspace, addressed with
  `idFromName("workspace:<id>")`. Records are upserted by `(collection, id)`. `seq` keeps creation
  order. A partial unique index on the event dedupe key makes redeliveries idempotent server side:
  the first event id for a dedupe key wins. A `StateRegistry` object lists the workspaces that have
  state.
- **What is stored.** Events (already redacted, as kept in memory), workflows and policies, runs,
  action proposals and approvals, audit entries, memory summaries and forge drafts. Delivery dedupe
  comes from the stored events.
- **Plane.** The in-memory `EventForgeStore` stays the read path. Each mutation emits a change. The
  `CloudflareStateSync` writes it through in the background. Changes are coalesced per record, sent
  in batches of up to 200 records or 3,000,000 characters of record JSON, and appended to `EVENTFORGE_STATE_SPOOL` until
  acknowledged. Failures are retried with backoff (1 s to 30 s), logged with `err`, and reported in
  `/health` under `store` (`connected`, `pending`, `lastError`). Callers that are neither direct
  loopback nor authenticated get only `store.mode`. The request path never waits on Cloudflare.
- **Refused records.** A record is set aside (not retried, copied to `<spool>.rejected`) on `413`,
  on `422` with `RECORD_TOO_LARGE` or `RECORD_UNSERIALIZABLE`, or when it fails with an unexplained
  `422` three more times although other writes to its workspace succeed. Every other failure keeps
  the record pending, so an outage drops nothing. `/health` counts them as `rejected` and `held`.
- **Startup.** The plane hydrates every workspace (paged: at most 1000 records or 1 MiB of stored
  JSON per call, and always at least one record) and replays the spool on top. If the Worker stays unreachable for `EVENTFORGE_STATE_HYDRATE_TIMEOUT_MS`, the
  process exits non-zero instead of serving an empty plane. On SIGTERM it drains queued writes for up
  to 5 s, and the spool covers anything left. Nothing is written (built-ins, expiry, run recovery,
  spool replay) until the port is bound, so a second plane on a used port changes nothing.
- **Built-in workflows** have deterministic ids (`builtinWorkflowId`), so persisted runs and
  proposals keep resolving. Name, trigger and filters come from code and configuration on every
  start; the stored policy and enabled flag are kept, so edits survive restarts. Configuration only
  narrows a stored policy: with `EVENTFORGE_ALLOWED_REPOS` set, repositories outside it are removed,
  the policy version goes up (older pending proposals can then only be rejected) and the change is
  audited. Repositories added to the configuration later are not added to a stored policy; add them
  with `PATCH /workflows/:id/policy`. Custom workflows persist as edited.

## Worker API (bearer `STATE_API_TOKEN`)

- `GET /health` (no auth)
- `GET /v1/workspaces`
- `POST /v1/workspaces/:id/changes` with `{"changes":[{"collection","id","body"}]}`. Up to 500
  changes and 10 MiB per request, and 1,900,000 characters of JSON per record. An event's
  `dedupeKey` must be a string. A batch is applied atomically.
- `GET /v1/workspaces/:id/records?after=<seq>&limit=<n>`. `limit` is a whole number, 500 by
  default and at most 1000. A page also ends before it passes 1 MiB of stored JSON; a larger record
  is returned alone. `next` is the `after` for the following page, or `null` at the end.
- `GET /v1/workspaces/:id/counts`

## Deploy

```bash
cd apps/state
openssl rand -hex 32 | npx wrangler secret put STATE_API_TOKEN   # same value as EVENTFORGE_STATE_TOKEN
npx wrangler deploy
```
