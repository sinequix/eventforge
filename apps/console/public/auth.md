# Auth.md — EventForge authentication

EventForge's public product documentation and discovery resources are available without credentials. The hosted console and operational API require an authenticated, workspace-scoped identity before they expose tenant data or allow mutations.

## Agent registration

There is no agent registration for the hosted service: EventForge publishes no OAuth authorization server, registration endpoint or API keys for agents today. The hosted MCP endpoint at https://api.eventforge.dev/mcp is a read-only demo with sample data.

For an immediately usable agent client, install the credential-free local MCP transport:

```bash
codex mcp add eventforge --env EVENTFORGE_CODEX_WORKDIR="$PWD" -- npx -y --package github:sinequix/eventforge eventforge-mcp
```

The machine-readable client manifest is available at https://eventforge.dev/.well-known/agent-client.json. It includes the stdio command and the loopback Streamable HTTP alternative.

## Safety boundary

The hosted service accepts webhooks only on a connection its owner created, and checks the provider's signature. The console requires sign-in. Decisions and policy changes also require a recent code from an authenticator app. Approving a proposal executes nothing.
