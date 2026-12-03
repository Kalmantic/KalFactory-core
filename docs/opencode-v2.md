# OpenCode 2.x server bridge

openKals talks to OpenCode 1.x through the vendor SDK (`@opencode-ai/sdk`, v1-only on npm). OpenCode 2.x changed the server API, so the adapter bridges 2.x servers through a hand-rolled client. The 2.x marker is the serve password: `opencode serve` prints `server password <token>` at startup on 2.x and never on 1.x, so a non-null `acquisition.server.password` routes every session over the bridge (`providers/opencode/v2-adapter-client.ts`). The bridge is a v1 `OpencodeClient`-shaped facade: verified operations delegate, graceful metadata reads answer with error envelopes, everything else rejects with a named diagnostic.

## Authentication

HTTP Basic, username `opencode`, password = the serve-printed token. Unknown non-`/api` paths serve the web UI with 200 — check the content type on every response, and treat 204 No Content as success only on the switch and reply endpoints. Unknown `/api` routes answer 404.

## Wire facts

- **Prompt body**: top-level `{"text", "resume": true, "id"?}` where `id` must match `^msg_`. There is no model field. Per-prompt model/mode/variant pins map onto `POST /api/session/{id}/model` and `POST .../agent`, which answer 204 and auto-connect. An explicit model pin can race a cold registry load into `provider.no-route`; the server's own default selection waits for readiness.
- **Message lists are cursor-paginated newest-first**. Each page carries `cursor.next` (a base64 `{id, order, desc, direction}` token). Follow the cursor or trailing messages — a child's answer is its own trailing assistant message — are silently lost. Return the aggregate chronologically.
- **Permissions config**: the live key is `permissions` (an ordered `{action, resource, effect}` array); `permission` is deprecated and silently ignored. The bash tool's action is `shell`, not `bash`.
- **MCP**: `PUT /api/experimental/mcp/{server}` with `{config: {type: "local", command, environment?, disabled?}}` answers 204 and auto-connects; connection state lands on `GET /api/mcp`. v1's `enabled` inverts to v2's `disabled`.
- **Delegation**: v2 names the task tool `subagent` and its type argument `agent` (v1: `task` / `subagent_type`). The detail parser accepts both; without the v2 names the whole subagent activity pipeline — waiting, child-session links, completion upserts — never engages.
- **Provider routing**: a serve only routes project-local providers for its own cwd project. The daemon spawns `opencode serve` from a neutral home, so providers defined in a workspace `opencode.json` fail with `provider.no-route`; global-config providers route under any cwd.

## Events

`GET /api/event` (SSE, heartbeat comments as keepalive) carries the 2.x vocabulary; `providers/opencode/v2-event-source.ts` translates it into the 1.x event shapes the adapter consumes. The source reconnects with backoff when the stream drops and announces `reconnected` on the first redelivery — the adapter's gap repair listens for that, and the announcement is consumed internally, so it never appears in a session's subscriber stream. Tool names arrive only on `session.tool.input.started`; the source keeps a per-subscription call-id → name registry. Answer text streams as deltas with no completion event: chunks follow v1 fragment semantics (concatenate per message; `finalText` is the last chunk). When a gap eats a child's answer, the pending-rehydration paths re-read its messages and replay the timeline.

The cut-proxy recovery suite (`opencode-agent.real.e2e.test.ts`) pins this wire on the installed 2.x: a real turn, a mid-tool stream cut, reconnection, gap repair, single completion. Its child-delegation scenario is gated pending a model that holds its single-delegation contract, or a split of the model-compliance assertions from the recovery ones.

## Isolated test runtimes

A disposable runtime that overrides `XDG_CONFIG_HOME` loses the user's opencode config, and with it every config-defined provider: an explicit pin of such a model 204s on the switch but fails execution with `provider.no-route`. Carry `~/.config/opencode/opencode.json` into the isolated config when a scenario needs the user's providers; their API keys arrive through the environment. Carrying `opencode.db` does not restore them.
