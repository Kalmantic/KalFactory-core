---
title: CLI
description: "openKals CLI reference: manage projects, workspaces, agents, plugins, scripts, schedules, daemons, and permissions from your terminal."
nav: CLI
order: 3
category: Getting started
---

# CLI

The openKals CLI lets you manage agents from your terminal. It's the same interface exposed by the daemon's API, so anything you can do in the app you can do from the command line.

> **Agent orchestration:** You can tell coding agents to use the openKals CLI to spawn and manage other agents. openKals recognizes the calling agent, so CLI-created workers get the same workspace and parent defaults as MCP-created workers.

## Quick reference

```bash
openkals run "fix the tests"            # Start an agent
openkals ls                             # List running agents
openkals attach <id>                    # Stream agent output
openkals send <id> "also fix linting"   # Send follow-up task
openkals logs <id>                      # View agent timeline
openkals stop <id>                      # Stop an agent
```

## Provider diagnostics

Ask the daemon to inspect the provider environment it actually uses:

```bash
openkals provider diagnostic claude
openkals provider diagnostic codex --json
openkals provider diagnostic opencode --host devbox:6767
```

The diagnostic includes the configured command, daemon `PATH` and shell, matching binaries, resolved path, version, model count, and provider status. Use `--host` for a remote daemon. This is the same diagnostic shown under **Settings → your host → Providers → provider → Diagnostic**.

## Running agents

Use `openkals run` to start a new agent with a task:

```bash
openkals run "implement user authentication"
openkals run --provider codex "refactor the API layer"
openkals run --background "run the focused test suite"
openkals run --new-workspace worktree --worktree-mode branch-off --new-branch feature/x --base origin/main "implement feature X"
openkals run --workspace <workspace-id> "review the current diff"
openkals run --output-schema schema.json "extract release notes"
openkals run --output-schema '{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"]}' "summarize release notes"
```

From a human shell, a bare `openkals run` creates a new local workspace for the current directory. Use `--workspace <id>` to add the agent to an existing workspace, or `--new-workspace local|worktree` to explicitly create a separate workspace for the run.

Worktree creation accepts `--worktree-mode branch-off|checkout-branch|checkout-pr` plus the matching `--new-branch`/`--base`, `--branch`, or `--pr-number`/`--forge` options. Use `--worktree-slug` to choose the managed directory slug.

When an existing openKals agent runs the same command, openKals recognizes it through `OPENKALS_AGENT_ID`. Without explicit placement, the new agent becomes its subagent in the same workspace. `--workspace` can place that subagent elsewhere without changing its parent.

Use `--output-schema` to return only matching JSON output. You can pass a schema file path or an inline JSON schema object. This mode cannot be used with `--background`.

By default, `openkals run` waits for completion. Use `--background` to return immediately while the agent keeps running.

## Projects

Register the current directory as a project, then list the projects known to the daemon:

```bash
cd ~/dev/my-app
openkals project create
openkals project ls
```

Use the project ID from `openkals project ls` to rename, reset, or delete a project:

```bash
openkals project rename <project-id> "My app"
openkals project rename <project-id> --reset
openkals project delete <project-id>
```

`--reset` restores the name derived from the project directory. Deleting a project archives its active workspaces and removes the project from openKals. It does not delete the project directory.

For a local daemon, `openkals project create [path]` defaults to the current directory and resolves relative paths on the CLI machine. When you use `--host` or `OPENKALS_HOST`, provide a path that the target daemon can access:

```bash
openkals project create /srv/repos/api --host devbox:6767
```

The remote daemon interprets that path on its own machine. See [Workspaces](/docs/workspaces) for how projects group working directories and sessions.

## Workspaces

Create a workspace independently when you want to prepare its files before starting an agent:

```bash
openkals workspace create --isolation local --path ~/dev/my-app --title main

openkals workspace create \
  --isolation worktree \
  --path ~/dev/my-app \
  --mode branch-off \
  --new-branch feature/auth \
  --worktree-slug feature-auth \
  --base origin/main

openkals workspace create \
  --isolation worktree \
  --path ~/dev/my-app \
  --mode checkout-branch \
  --branch feature/existing \
  --worktree-slug existing-copy

openkals workspace create \
  --isolation worktree \
  --path ~/dev/my-app \
  --mode checkout-pr \
  --pr-number 2186
```

Then list, use, rename, or archive it:

```bash
openkals workspace ls
openkals run --workspace <workspace-id> "implement authentication"
openkals workspace rename <workspace-id> "Auth rework"
openkals workspace rename <workspace-id> --reset   # back to the branch or directory name
openkals workspace archive <workspace-id>
```

Add `--forge <name>` to PR checkout when openKals cannot infer the forge from the source checkout. See [Git worktrees](/docs/worktrees) for setup hooks and services.

## Workspace scripts

List, start, and stop the scripts configured in a workspace's `openkals.json`:

```bash
openkals script ls
openkals script start web
openkals script stop web
```

By default, openKals selects the workspace whose directory is the current directory. Pass `--cwd <path>` to select a different directory, or `--workspace <workspace-id>` when a directory has multiple workspaces. These commands also accept `--host` and the standard output options such as `--json`.

The output includes each script's lifecycle and supervised terminal ID. Services also include their assigned port, proxy URL, and health. See [Git worktrees](/docs/worktrees#scripts-and-services) for `openkals.json` configuration.

## Plugins

Create and manage trusted local plugins on a daemon:

```bash
openkals plugin init /absolute/path/to/plugin
openkals plugin install /absolute/path/to/plugin
openkals plugin ls
openkals plugin reload my-plugin
openkals plugin logs my-plugin
openkals plugin disable my-plugin
openkals plugin enable my-plugin
openkals plugin remove my-plugin
```

`openkals plugin logs <id>` returns the plugin's recent daemon-side stdout and stderr. Add `--json` for
structured entries or `--host <target>` for another daemon. See the
[Plugin reference](/docs/plugins/reference) for installation, trust, lifecycle, and log-retention
behavior.

## Listing agents

```bash
openkals ls                    # Running agents in current directory
openkals ls -a                 # Include completed/stopped agents
openkals ls -g                 # All directories
openkals ls -a -g --json       # Full list as JSON
```

## Streaming output

Use `openkals attach` to stream an agent's output in real-time:

```bash
openkals attach abc123   # Attach to agent (Ctrl+C to detach)
```

Agent IDs can be shortened, `abc` works if it's unambiguous.

## Sending messages

Send follow-up tasks to a running or idle agent:

```bash
openkals send <id> "now run the tests"
openkals send <id> --image screenshot.png "what's wrong here?"
openkals send <id> --no-wait "queue this task"
```

## Viewing logs

```bash
openkals logs <id>                  # Full timeline
openkals logs <id> -f               # Follow (streaming)
openkals logs <id> --tail 10        # Last 10 entries
openkals logs <id> --filter tools   # Only tool calls
```

## Waiting for agents

Block until an agent finishes its current task:

```bash
openkals wait <id>
openkals wait <id> --timeout 60   # 60 second timeout
```

Useful in scripts or when one agent needs to wait for another.

## Schedules

Run an agent on a cron schedule. The CLI also accepts simple cadence presets and compiles them to cron. See [Schedules from the CLI](/docs/schedules-cli) for the full reference.

```bash
openkals schedule create --every 30m --cwd ~/dev/my-app "Continue the refactor and leave a note."
openkals schedule ls
openkals schedule pause <id>
```

## Permissions

Agents may request permission for certain actions. Manage these from the CLI:

```bash
openkals permit ls                # List pending requests
openkals permit allow <id>        # Allow all pending for agent
openkals permit deny <id> --all   # Deny all pending
```

## Agent modes

Change an agent's operational mode (provider-specific):

```bash
openkals agent mode <id> --list   # Show available modes
openkals agent mode <id> bypass   # Set bypass mode
openkals agent mode <id> plan     # Set plan mode
openkals agent detach <id>        # Make a subagent top-level
```

Detaching is an explicit lifecycle action, not a creation flag. The agent keeps running; only its relationship to its parent changes.

## Daemon management

```bash
openkals daemon start             # Start the daemon
openkals daemon start --web-ui    # Start and serve the bundled web UI
openkals daemon status            # Check status
openkals reload                    # Reload config.json (top-level alias)
openkals daemon reload             # Reload config.json
openkals daemon stop              # Stop the daemon
```

Reload validates the whole file, applies runtime-safe changes, and reports `appliedPaths`, `restartRequiredPaths`, and `overrideControlledPaths`. Human output prints `openkals daemon restart` only when a changed setting needs it. Use `--json` or `--format yaml` for the structured result, and `--host` to reload a remote daemon's own configuration file. An older host that does not support reload returns an update-host error.

Use `OPENKALS_HOME` to run multiple isolated daemon instances.

## Hub

```bash
openkals hub login [url]          # Approve and store organization-scoped CLI access
openkals hub connect [url]        # Enroll this daemon using CLI access
openkals hub projects             # List projects in the authenticated organization
openkals hub status               # Show the current Hub relationship
openkals hub disconnect           # End it
openkals hub deploy -p <project>  # Discover, validate, and activate a Hub bundle
openkals hub deploy -p <project> --dry-run # Validate without activating
openkals hub logout               # Remove the active stored CLI login
```

Run deploy from the project root. It reads `.openkals/hub.yml`, every direct `.openkals/workflows/*.yml` file, and referenced `.openkals/workflows/partials/*` files in deterministic path order. It does not search parents, accept an alternate resource path, or flatten the bundle into monolithic YAML.

Pass `-p, --project <slug>` to select the target project. `--dry-run` performs the same discovery and server validation without recording or activating a revision. Both outputs include the resolved Hub, project, and discovered workflow count.

`login` opens the Hub approval page and stores a durable organization-scoped CLI credential under `OPENKALS_HOME`. The stored login is separate from the daemon relationship created by `connect`. Interactive logout checks the same-origin daemon relationship and asks whether to disconnect before deleting the login. Declining removes only the login. JSON and noninteractive logout never prompt or disconnect implicitly; `--disconnect-daemon` is the explicit automation path, and `--force` applies to that daemon disconnection. If a requested disconnection fails, the login is preserved.

Every command resolves and normalizes its destination before Hub or daemon work. Origin precedence is an explicit command origin or `--hub`, then `OPENKALS_HUB_URL`, then the active stored login origin, then the hosted default `https://hub.openkals.sh`. The hosted default never overrides an active login. Credential precedence is `--api-key <secret>`, then `OPENKALS_HUB_API_KEY`, then a stored login for the exact resolved origin. A stored credential is never sent to a different origin. API keys passed through flags or the environment are not stored.

Human output reports the resolved destination before each action. JSON output keeps stdout machine-readable and includes the normalized Hub origin. Bundle diagnostics identify paths without printing configuration contents or credentials.

See [Daemons in Hub](/docs/hub/daemons), [Hub configuration](/docs/hub/configuration), and the [Hub public API](/docs/hub/api).

## Connecting to a remote daemon

`--host` accepts either a local target (`host:port`, a unix socket, or a Windows pipe) or a pairing offer URL, the same `https://openfactoryai-pair.web.app/#offer=...` link the mobile app uses for QR pairing. With an offer URL the CLI connects through the open-Factory relay with end-to-end encryption, so you can drive a daemon on another machine without exposing it to the network.

Get an offer URL from the daemon you want to control:

```bash
openkals daemon pair          # asks before enabling relay, then prints the QR and link
openkals daemon pair --relay  # enables relay without prompting
openkals daemon pair --json   # structured output; never prompts
```

Relay is off for new installations. In non-interactive or JSON mode, a disabled relay returns a `RELAY_DISABLED` error; pass `--relay` to provide explicit consent. Relay pairing is end-to-end encrypted. See [Security](/docs/security).

Use it from anywhere:

```bash
openkals ls --host 'https://openfactoryai-pair.web.app/#offer=eyJ2IjoyLC...'
openkals run --host "$OFFER_URL" "fix the failing tests"
```

You can also set it once via `OPENKALS_HOST` instead of passing `--host` on every command.

## Multi-agent workflows

The CLI is designed to be used by agents themselves. You can instruct an agent to spawn sub-agents for parallel work:

```bash
# Agent A spawns Agent B and waits for it
agent_id=$(openkals run --background --quiet --title api-agent "implement the API")
openkals wait "$agent_id"
openkals logs "$agent_id" --tail 5
```

Because Agent A's ID is present in the environment, Agent B is created as its subagent in the same workspace unless `--workspace` is specified.

Simple implement + verify loop:

```bash
# Requires jq
while true; do
  openkals run --provider codex "make the tests pass" >/dev/null

  verdict=$(openkals run --provider claude --output-schema '{"type":"object","properties":{"criteria_met":{"type":"boolean"}},"required":["criteria_met"],"additionalProperties":false}' "ensure tests all pass")
  if echo "$verdict" | jq -e '.criteria_met == true' >/dev/null; then
    echo "criteria met"
    break
  fi
done
```

This pattern enables hierarchical task decomposition, a lead agent can break down work, delegate to specialists, and synthesize results.

## Output formats

Most commands support multiple output formats for scripting:

```bash
openkals ls --json                # JSON output
openkals ls --format yaml         # YAML output
openkals ls -q                    # IDs only (quiet)
```

## Global options

- `--host <target>`, connect to a different daemon (`host:port`, unix socket, or `https://openfactoryai-pair.web.app/#offer=...` for relay). See [Connecting to a remote daemon](#connecting-to-a-remote-daemon).
- `--json`, JSON output
- `-q, --quiet`, minimal output
- `--no-color`, disable colors
