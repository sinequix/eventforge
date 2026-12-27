# EventForge Codex Plugin

This native Codex plugin bundles EventForge skills, an opt-in read-only lifecycle hook, and the `eventforge` MCP server configuration.

Use the [canonical configuration guide](../../workfiles/CONFIGURATION.md) for
the complete installer, environment, remote HTTP, and verification reference.

The plugin includes a self-contained, compiled MCP server and requires only Node.js 20.11 or newer. It starts the local EventForge control plane automatically at `EVENTFORGE_API_URL` (default `http://127.0.0.1:4310`) unless `EVENTFORGE_AUTO_START=false` is supplied.

Codex does not hand its whole environment to MCP servers. The plugin's `.mcp.json` names `EVENTFORGE_API_TOKEN` in `env_vars`, so the server receives it from the environment Codex runs in, and no value is written to the file. A server you add yourself with `codex mcp add` needs the same `env_vars` entry in `config.toml`. With the token set, a plane the server starts itself requires it from every client.

For a zero-checkout setup, configure the self-starting package directly in Codex:

```bash
codex mcp add eventforge -- npx -y --package github:sinequix/eventforge eventforge-mcp
```

This launcher starts the local control plane automatically when the default API is unavailable. The repository plugin uses the same self-starting bundle; it remains useful when you want the skills and optional lifecycle hook in addition to MCP.

Maintainers regenerate and verify the bundled server with `pnpm plugin:check`; plugin users do not need a global package or repository checkout.

From a repository checkout, add the local marketplace and install the plugin:

```bash
codex plugin marketplace add .
codex plugin add eventforge@eventforge-local
```

Restart Codex after installation so a new task discovers the bundled MCP tools. During development, rerun `pnpm plugin:check` before reinstalling so the committed server bundle matches its TypeScript source.

The bundled lifecycle hook is intentionally optional and side-effect free. Trust it only after reviewing `hooks/session-start.mjs`. Declining it does not disable the MCP tools. At session start it prints one line: whether the control plane answers and how many action proposals and validated connector drafts wait for approval, or how to start the plane. It sends only `GET /health`, `GET /actions` and `GET /forge`, within one second in all, and always exits successfully. `EVENTFORGE_API_TOKEN`, when set, is sent with the last two over https or loopback http, and is never printed. It never launches EventForge, changes configuration, or approves actions.

For a guided view of the local dashboard, GitHub event relay, and Codex review flow, watch the [EventForge demo video](https://youtu.be/pht3rrl--pE).
