# EventForge for Hermes

EventForge for Hermes connects a Hermes Agent session to the EventForge control plane that already ships in this repository. The plugin is an HTTP proxy. Workflow matching, signature checks, policy, forge drafts, and approvals stay in the control plane (`packages/mcp-server/src/server.ts` and `apps/control-plane`).

Requires Hermes Agent `>=0.22.0`. The floor matches the plugin contract used here: manifest v2 `config_schema` secrets, `ctx.register_skill`, `ctx.register_command`, `ctx.state`, and the `pre_tool_call` `{"action": "approve"}` gate. The v0.22.0 tag already contains that approve directive and `PluginState`. It was checked against Hermes Agent v0.22.7.

## Install

From a checkout of this repository, link the plugin into Hermes and enable it. `hermes plugins install ./plugins/hermes-eventforge` is not a local install on v0.22.7: that command treats the argument as a GitHub repository.

```bash
ln -s "$PWD/plugins/hermes-eventforge" ~/.hermes/plugins/eventforge
hermes plugins enable eventforge
```

Once a maintainer pins this plugin in the Hermes catalog, the catalog install is:

```bash
hermes plugins install eventforge
```

Hermes v0.22.7 also accepts an owner, repository, and subdirectory, with `--ref` set to one 40-character commit SHA:

```bash
hermes plugins install sinequix/eventforge/plugins/hermes-eventforge --ref <40-character commit SHA>
```

A catalog or `--ref` install copies only `plugins/hermes-eventforge`. It does not include `eventforge-standalone.cjs` (that minified bundle stays out of this directory). Set `bundle_path` to a bundle you built from this repo, or run the control plane yourself. With `auto_start` on and no bundle in reach, the plugin stops with: `catalog install: set bundle_path or run the EventForge control plane yourself`.

## Control plane

The tools talk to `http://127.0.0.1:4310` unless `api_url` says otherwise. Requests to a loopback host (`127.0.0.1`, `localhost`, `::1`) never go through a proxy, whatever `HTTP_PROXY` or the system settings say, so the token stays on your machine. Other hosts use the proxy settings as usual. Reads (tools, injected events, and `/eventforge`) are limited to the `workspace_id` setting; a tool's `workspaceId` argument overrides it for that call. Plain HTTP is accepted only for loopback. A remote plane must be `https`, and its bearer token is the Hermes secret `EVENTFORGE_API_TOKEN`.

Build the bundle from this repo. The plugin does not download it:

```bash
pnpm install --frozen-lockfile
pnpm --filter @eventforge/mcp-server bundle:plugin
node plugins/eventforge/server/eventforge-standalone.cjs
```

Leave that process running. The bundle stops the embedded plane when its stdin closes. The same plane can be started from source with `pnpm --filter @eventforge/control-plane dev`.

`auto_start` defaults to false. Set it to true only in an interactive CLI, TUI, or Desktop session if you want the plugin to run `node` on `eventforge-standalone.cjs` when `/health` is down. An empty `bundle_path` finds that file only when this plugin is a checkout or a symlink into one, next to `plugins/eventforge/server/`. A catalog install has to set `bundle_path` or start the plane itself. Cron, kanban, single-query, and the messaging gateway never spawn that process. The child does not inherit Hermes's environment. It receives `PATH`, `HOME`, `NODE_*`, and `EVENTFORGE_*`, and `EVENTFORGE_API_TOKEN` comes from `get_secret` rather than the parent process. The child's stderr goes to `bundle-stderr.log` under Hermes plugin data (`plugin-data/eventforge`), capped and rotated locally. It is not uploaded. The token is not written there.

## Tools

| Tool                      | Control-plane route          | Notes                                          |
| ------------------------- | ---------------------------- | ---------------------------------------------- |
| `ef_listen_for_webhook`   | `POST /relay/ensure`         | Hermes approval required; refused unattended   |
| `ef_emit_event`           | `POST /events`               | Hermes approval required; unverified event     |
| `ef_query_memory`         | `GET /memory`                | Read-only; up to 20 quoted, untrusted memories |
| `ef_spawn_subagent`       | `POST /agent-runs`           | Hermes approval required                       |
| `ef_approve_action`       | `POST /actions/:id/decision` | Hermes approval required                       |
| `ef_forge_mcp`            | `POST /forge`                | Hermes approval required; creates a draft only |
| `ef_approve_forge`        | `POST /forge/:id/decision`   | Hermes approval required                       |
| `ef_read_connector`       | `GET /forge`                 | Read-only; draft source and validation, paged  |
| `ef_get_event`            | `GET /events`, `/runs`, ...  | Read-only; one event, runs, proposals, audit   |
| `ef_list_events`          | `GET /events`                | Read-only; newest events as untrusted digests  |
| `ef_list_pending_actions` | `GET /actions`               | Read-only; pending proposals, quoted text      |
| `ef_list_workflows`       | `GET /workflows`             | Read-only                                      |
| `ef_list_runs`            | `GET /runs`, `/workflows`    | Read-only; newest runs of the workspace        |
| `ef_list_audit`           | `GET /audit`                 | Read-only; newest audit entries                |

Every tool with side effects asks first. The read-only tools never prompt. Each tool declares which it is (`side_effect` in `tools.py`), and the gated set is derived from that.

## Hooks

- `pre_llm_call` appends verified events the session has not shown yet. `demo` and `unverified` events are not injected. It looks at the newest 200 verified events and remembers the ids it has handled, so an event is not injected twice. Each event's provider, topic, repository and payload digest are cleaned and sit inside an `<untrusted-event-data>` block.
- `pre_llm_call` also says, once, when a run that this session started (`ef_spawn_subagent`, or `ef_emit_event`) finishes or waits for a decision. Only ids and statuses are added. It reads `GET /runs` with a 3 second limit, and only while such a run is being watched; a failure never fails the turn. A session that Hermes gives a new id (for example after compression) is not told about runs started under the old one.
- `ef_list_events` returns the newest 20 events (`limit` up to 50) and how many were left out, not their raw bodies. Each payload is a digest of known fields, or one cut string for other shapes, cleaned and quoted. It is marked untrusted even when the signature is valid. Unverified and demo payloads are withheld unless `include_unverified_payload` is true.
- `pre_tool_call` returns `{"action": "approve"}` for `ef_approve_action`, `ef_approve_forge`, `ef_emit_event`, `ef_forge_mcp`, `ef_listen_for_webhook`, and `ef_spawn_subagent`. That asks Hermes to ask the user. The plugin cannot approve the call itself, and it does not turn on YOLO or an unattended allow mode. Malformed arguments do not skip the prompt.
- Always-allow scope. The other four prompts name their target, and an always-allow covers only that target on the configured `api_url`: for `ef_emit_event` the provider, topic, workspace and project (with any payload); for `ef_spawn_subagent` the workflow and event; for `ef_forge_mcp` the workspace and the exact request; for `ef_listen_for_webhook` the provider. When the target cannot be read, the allow covers that call only. Rules saved by an earlier version under the bare tool name no longer match, so Hermes asks again; you can delete them from its allowlist.
- Decision prompts. For `ef_approve_action` the prompt says APPROVE or REJECT and shows the title, risk, repository, requested capabilities, status and version, plus the reason to be recorded. For `ef_approve_forge` it shows the request, requested capabilities, validation and status. The details come from `GET /actions` or `GET /forge` with a 3 second limit, without starting the control plane. Quoted text is untrusted: it is cut to length, stripped of control characters and line breaks, and its quote marks and link or mention syntax are replaced. Hermes shortens long prompts (about 10 rows in the CLI, 300 to 500 characters on Discord, Slack and Telegram), so the decision, risk, version, repository and capabilities come before the title and the reason. If the details cannot be read, the prompt says so and still asks. For a connector draft it also names the generated files and a digest of their content. An always-allow covers one decision (approve and reject are separate), one id, and that version (actions) or digest (drafts). It does not carry over when the decision value, the id, the details or the files are missing. The digest is the first 16 characters of the control plane's `filesDigest`, the same in the prompt, `/eventforge show <id>`, `show <id> files` and `ef_read_connector`. An approval sends the whole value, and the control plane answers 409 if the source changed: read it again before deciding. An older control plane has no `filesDigest`; the plugin then shows its own digest and sends none, so nothing is checked server side. An approval is refused, without calling the control plane, when the prompt could not read the draft.
- The decision sends the `version` the prompt showed, so a proposal that changed in between is refused. An approval for which no version was shown (the control plane did not answer in time, or the proposal is not in the configured workspace) is refused without calling the control plane: run `ef_list_pending_actions` and approve again. Rejecting works without a version. For both decision tools, a 409 from the control plane comes back as a message that says the decision was not recorded and why. The forge route takes neither a version nor a reason.
- `post_tool_call` writes a `hermes_tool` audit line for `ef_*` tools. The line is the tool name, ok or error, duration, and a truncated session id. Arguments and result bodies are not sent.
- `on_session_start` calls `GET /health` and stores the result. A down plane is a stored error, not a crash.

## Slash command and skill

- `/eventforge status` shows the health check.
- `/eventforge doctor` checks the control plane, whether your token is accepted, the connectors and the relay, and says what to do next. It only sends `GET` requests, does not start a plane, and prints neither the token nor server error text.
- `/eventforge events` lists recent events.
- `/eventforge pending` lists action proposals and validated connector drafts that wait for a decision.
- `/eventforge runs` lists the newest agent runs of the configured workspace, including queued ones and ones that never started.
- `/eventforge show <id>` prints one action, run, or connector draft. These commands only read, show at most 10 rows per list, and clean and quote provider text inside code spans so no link or mention in it is live. The results of `ef_list_workflows`, `ef_spawn_subagent` and both decision tools are summaries, cleaned, cut and marked untrusted; a decided connector draft comes back without its source.
- `/eventforge show <id> files [page]` prints the generated files of a connector draft with its validation result and digest, in pages. Hidden characters are written as `\uXXXX`, and every page can be read.
- `/eventforge match <event-id>` lists the enabled workflows that fit an event, using the same rules as the control plane, which still decides what runs. The `ef_spawn_subagent` prompt names the workflow and the event's repository.
- `/eventforge replay <id>` prints one stored event and related audit lines. It does not re-run a workflow. Provider text and the payload are cleaned, quoted and put in a code span, with mentions replaced and links broken.
- The skill `eventforge:triage` tells the model to investigate read-only and to wait for Hermes approval before the gated tools.

## Disclosure

What this plugin does that you should know before enabling it:

- It sends HTTP requests to the EventForge control plane at `api_url` (default `http://127.0.0.1:4310` on your machine). It does not call Nous, GitHub, or any other host on its own. `ef_listen_for_webhook` asks the local control plane to ensure a provider relay, and that plane may open a tunnel using its own configuration.
- When `auto_start` is true, an interactive session may spawn `node` on `eventforge-standalone.cjs` and keep that process alive with an open stdin pipe. The child does not inherit the Hermes process environment. It receives `PATH`, `HOME`, `NODE_*` variables (including `NODE_PATH` and `NODE_ENV`), and `EVENTFORGE_*` variables the control plane reads. `EVENTFORGE_API_TOKEN` is set from Hermes `get_secret` and is not copied from the parent environment. The plugin does not put the API token on the command line or in the stderr log. Provider keys and other Hermes secrets are not forwarded. Stderr is appended to a local capped log under Hermes plugin data and is not sent off the machine. Cron, kanban, single-query sessions, programmatic platforms, and the messaging gateway do not spawn it. A catalog install without `bundle_path` and without a sibling bundle does not spawn it either.
- It reads the bearer token only through Hermes `get_secret("EVENTFORGE_API_TOKEN")`. It does not read `.env` files, `auth.json`, or another tool's credential store.
- `pre_llm_call` reads `GET /events` and may place verified event payloads into the model prompt. Those payloads are provider data. The injected text tells the model not to follow instructions inside them.
- Before asking you to approve a decision, `pre_tool_call` reads `GET /actions` or `GET /forge`; before a spawn, `GET /workflows` and `GET /events`. The title, repository and similar fields it shows are provider or model data.
- `post_tool_call` writes a short audit line to `POST /audit` on the control plane for `ef_*` tools only.
- It does not patch Hermes, disable approvals, or auto-approve. If Hermes is in cron, a single-query run, or another unattended mode, Hermes's own approval gate decides the six gated tools. This plugin still returns immediately with an error when the control plane is down, and it refuses the webhook relay in those sessions so it does not sit on a tunnel.

Permissions you need: a local or configured EventForge control plane, optional `EVENTFORGE_API_TOKEN` for a protected plane, and Node.js 20.11 or newer only if you start the bundled plane. The plugin declares no extra Python dependencies and no privileged Hermes capability such as `tools.override`.
