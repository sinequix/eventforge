-- Hosted accounts, second factor and webhook connections. See workfiles/HOSTED_SERVICE.md.
-- 0005 to 0007 were applied to production from work that is not in this branch, so
-- their numbers stay unused here.

-- An identity that signed itself up. The workspace is created once, when its first
-- link is confirmed; `provisioned_at` is the claim that makes that happen once.
create table if not exists identity_signups (
  identity_id text primary key references identities(id),
  accepted_terms_at text not null,
  ip_hash text not null,
  created_at text not null,
  provisioned_at text
);
create index if not exists identity_signups_created_idx on identity_signups(created_at);

-- Every accepted sign-up request, known address or not, for the limits: counting
-- only new accounts would let the limit itself say which addresses have one.
create table if not exists signup_attempts (
  id text primary key,
  ip_hash text not null,
  created_at text not null
);
create index if not exists signup_attempts_ip_idx on signup_attempts(ip_hash, created_at);
create index if not exists signup_attempts_created_idx on signup_attempts(created_at);

-- One authenticator app per identity. The secret is encrypted with PAYLOAD_MASTER_KEY.
-- `last_step` is the last time step accepted, so a code works once.
create table if not exists identity_totp (
  identity_id text primary key references identities(id),
  encrypted_secret text not null,
  nonce text not null,
  confirmed_at text,
  last_step integer not null default 0,
  failed_count integer not null default 0,
  first_failed_at text,
  created_at text not null
);

-- When a session last proved the second factor. Kept out of SessionAuthority, whose
-- schema is fixed. The key is a hash: a session id is half of a credential.
create table if not exists session_mfa (
  session_hash text primary key,
  identity_id text not null references identities(id),
  verified_at text not null
);
create index if not exists session_mfa_identity_idx on session_mfa(identity_id);
create index if not exists session_mfa_verified_idx on session_mfa(verified_at);

-- Where a provider delivers. The id is in the URL and is not a secret; the signature is.
create table if not exists webhook_connections (
  id text primary key,
  workspace_id text not null references workspaces(id),
  provider text not null check (provider in ('github','linear','sentry')),
  encrypted_secret text not null,
  nonce text not null,
  enabled integer not null default 1 check (enabled in (0,1)),
  created_at text not null,
  last_received_at text
);
create index if not exists webhook_connections_workspace_idx on webhook_connections(workspace_id);

-- What was used per UTC day: `runs` and `mail` over the whole service, the same with
-- `:new` for new accounts, and `mail:<identity id>`. These are the spending limits.
create table if not exists daily_usage (
  day text not null,
  name text not null,
  used integer not null default 0,
  primary key (day, name)
);
