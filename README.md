# Open Factory AI

## Run it on your Mac

GitHub builds the Apple Silicon app. You download it. The app is unsigned, so the first open needs one Gatekeeper click. Full Xcode is not required.

### Download

1. Open the [Mac app workflow](https://github.com/Kalmantic/KalFactory-core/actions/workflows/macos-app.yml). On a pull request, open that check and download the **KalFactory-mac-arm64** artifact. It contains `KalFactory-mac-arm64.dmg` and `KalFactory-mac-arm64.zip` (the `.app`).
2. When a `v*`, `desktop-v*`, or `desktop-macos-v*` tag is pushed, the same two files are attached to that GitHub Release.
3. Open the disk image and drag **KalFactory** to **Applications**. From the zip, move `KalFactory.app` to Applications.
4. If macOS says the app cannot be opened, right-click **KalFactory**, choose **Open**, then **Open**. Or, in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/KalFactory.app
```

The runner is `macos-14` (Apple Silicon). The pack does not use an Apple certificate. The signed, notarized release stays a separate workflow.

### Build it yourself

Fallback, if you want to pack it on the Mac instead of downloading the artifact. One command installs Homebrew and Node 22 only when they are missing, clones this repo if you are not already in it, builds the same unsigned app, and opens it:

```sh
curl -fsSL https://raw.githubusercontent.com/Kalmantic/KalFactory-core/main/mac-setup.sh | bash
```

From a checkout you already have:

```sh
./mac-setup.sh
```

Command Line Tools are installed only when `git` is missing. The script does not install the full Xcode app.

**KalFactory — by Open Factory AI**

Learn more at [openfactoryai.co](https://openfactoryai.co).

**Turn a goal into a reviewed plan, a team of coding agents, and verified work.**

KalFactory brings your coding agents into one workspace. Talk to one agent,
pair agents for a second opinion, or let a Factory team work through a larger
goal. Use the same environment to build something new or work on an existing
pull request, from your desktop or a connected browser or phone.

You bring your agent accounts and development environment. KalFactory
provides the workspace, planning, orchestration, controls and evidence around them.

## Our approach

Start with the outcome and examples of what success looks like. Develop a brief,
review the proposed team and its model choices, then approve execution. Makers
implement the work; independent Checkers assess it against the agreed requirements.
Inspect the resulting changes and verification before deciding what to ship.

```mermaid
flowchart LR
    Goal --> Plan[Plan and acceptance criteria]
    Plan --> Approval[Review brief and team]
    Approval --> Makers[Agents implement]
    Makers --> Checks[Independent checks]
    Checks --> Results[Changes, evidence and handoff]
    Checks -->|Required fixes| Makers
```

- **Choose the agent for the job.** Mix providers and models across conversations
  and Factory stations instead of committing every task to one harness.
- **Keep the work on your host.** Agents use your real repositories, worktrees,
  tools, provider configuration and local services.
- **Make review part of the workflow.** Separate implementation from checking,
  state acceptance criteria and retain findings and test evidence.
- **Stay in control.** Review the team, select models and permissions, inspect
  progress, steer the conversation and use Stop when work should end.
- **Continue across devices.** A local daemon owns agent processes while clients
  connect from desktop, web and mobile. Remote pairing uses an encrypted relay.

## Choose how to work

| Mode            | Use it for                                                            | How it starts                                                        |
| --------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Agent**       | A question, a focused change or an ongoing coding conversation        | Choose a provider/model and send a message                           |
| **Factory**     | Building a product or coordinating a larger change                    | Describe the outcome, review the plan/team, then start               |
| **PR**          | Working through the requirements of an existing pull request          | Paste the PR URL, describe what it must satisfy and approve the team |
| **AI CoWorker** | A reusable role with instructions, a checklist and expected documents | Select a coworker, give it a task and follow its conversation        |

Factory and PR are provided by the companion Plugins repository. Install both
repositories for the complete development setup below.

## Install and run from source

### Requirements

- Git, Node.js **22.20.0** and npm; the repository tool versions are in
  [.tool-versions](.tool-versions).
- At least one supported coding-agent CLI installed and authenticated on the
  machine that will run the daemon.
- The development tools required by the project your agents will build.

The default provider is **Antigravity** (`agy`). Claude is optional and is never
required. Open models (Ollama, OpenRouter, vLLM, Together, Groq, and any other
OpenAI-compatible endpoint) are a provider you turn on with a base URL. Codex,
GitHub Copilot, OpenCode, and Pi stay available. Configure the provider you
want before using it here. Software Factory account sign-in and coding-provider
sign-in are separate.

### Get Core and Plugins

From a fresh checkout, one command checks Node, writes a local config with
Antigravity as the default, turns on local voice and browser tools, and prints
what is still missing:

```sh
npm run setup
```

Pass `-- --install` to also run `npm ci` and the server/app builds. Pass
`-- --base-url http://127.0.0.1:11434/v1` when you want an OpenAI-compatible
model instead of, or in addition to, `agy`. Add `-- --check` to print the
audit without writing config. The notes from a clean run are in
[docs/first-run.md](docs/first-run.md).

Keep the checkout directory names shown below: the existing development tooling
uses sibling directories named `KalFactory-core` and `KalFactory-plugins`.

```sh
mkdir software-factory
cd software-factory
git clone https://github.com/Kalmantic/KalFactory-core.git
git clone https://github.com/Kalmantic/KalFactory-plugins.git

cd KalFactory-core
npm ci
npm run build:server
npm run build:app-deps

cd ../KalFactory-plugins
npm ci

cd ../KalFactory-core
npm run dev:desktop
```

Desktop development discovers the sibling Factory plugin and seeds it into its
checkout-local configuration. If Factory is unavailable, check **Settings →
Plugins** and the [plugin setup guide](docs/plugins.md).

Development uses `.dev/openkals-home` and daemon port **6768**. The packaged app
normally uses `~/.openkals` and port **6767**. See
[Development](docs/development.md) for platform setup and overrides.

### Use a browser instead

From the Core checkout, run these in separate terminals:

```sh
# Terminal 1: daemon
npm run dev

# Terminal 2: browser app
npm run dev:app
```

Open the URL printed by Expo. For a daemon started without desktop's automatic
Factory setup, turn on **Enable plugins** in Settings → Plugins, then install
the sibling plugin from the Core checkout:

```sh
npm run cli -- plugin install ../KalFactory-plugins
npm run cli -- plugin ls
```

For mobile development, see [Android](docs/android.md) and
[mobile testing](docs/mobile-testing.md). For a container-hosted daemon, see
[Docker](docs/docker.md); its base image requires you to add your own agent CLIs.

## Work with multiple coding agents

1. Open a project or start a new **Agent** conversation. A chat without a selected
   project can create a dated folder under `~/Projects` when you send.
2. Choose the provider, model and permission mode in the composer.
3. Open additional agent tabs for different tasks or perspectives. Use worktrees
   when changes need separate branches and working directories.
4. Use a tab's **Pair with another agent…** action to compare approaches or ask
   another agent to review the work. Paired agents can receive selected messages
   or a shared conversation. Coworkers support pairing too.
5. Inspect diffs, terminal output and the running product in the same workspace.

For example, use Antigravity for the implementation and Codex or an open model
for a second look. Claude remains available when you want it. Choose models
from the host's live catalog and use lower-cost models for routine work.
See [pairing agents and coworkers](docs/pair-split.md).

## Build with Factory mode

Choose **Factory** in the conversation's mode control, or **New → Build Something
New**, and describe the outcome:

> Build a small issue tracker. Users can add, assign and close issues. Keep data
> across refreshes, and verify those three journeys in desktop and compact layouts.

Planning develops the brief and acceptance criteria. Review the proposed
stations, responsibilities, providers/models and dependencies, then approve the
team. The Agent Squad view shows the stations as they work. Use the Brief,
Verification, Output and Bottleneck Inspector views to inspect the work and
its evidence.

Give the Factory examples, constraints and release gates. A failed required
check needs a fix and another check; missing evidence should remain explicit.
Review requests for permissions or decisions before allowing the run to continue.
See [run modes](docs/run-modes.md) and
[working with Factory](https://github.com/Kalmantic/KalFactory-plugins/blob/main/docs/working-with-factory.md).

## Work on a pull request

Choose **PR**, or **New → Work on a PR**, and paste a pull request URL with its
requirements:

> Review this PR and fix the remaining issues. Preserve the public API and test
> the changed behavior: https://github.com/your-org/your-repo/pull/123

Software Factory resolves the repository and prepares the PR workspace. Review
the brief and proposed team before starting. Follow the same station, finding
and verification views as a Factory build, then inspect the changes before
merging. The host needs access to the repository and its GitHub operations.

## Reuse AI CoWorkers

Configure a coworker in **Settings → Factory → AI CoWorkers**, then open
**Factory → Add tab → AI CoWorker**. Choose its role/name, give it a task and
follow the conversation, checklist and resulting documents. Reuse that coworker
for the next task or pair it with another agent/coworker.
See [AI CoWorkers](docs/ai-coworkers.md).

## Self-hosting and sharing

Builds run without Firebase login, billing, telemetry or a managed update server.
The desktop controls its own daemon through its private local transport. Existing
host ownership and steering approvals are preserved when you upgrade.

Connect another device through **Pair a device** using your daemon password and
the pairing offer. On a desktop-owned host, an unapproved device can watch while
the local owner allows steering in **Settings → People**. Browser and remote
connections do not inherit the desktop's local authority. See
[multiplayer](docs/multiplayer.md) for access rules and remaining device coverage.

## Self-hosted services

The daemon, relay and device-pairing code are included in Core. Deploy the relay
on infrastructure you control and configure its address explicitly. Billing and
managed update backends are not required. Updates have no default service; set
`SOFTWARE_FACTORY_UPDATE_URL` only when you operate your own HTTPS update feed.

See [Self-hosting](docs/self-hosting.md) for service boundaries and
[local packaging](docs/release.md) for an unpublished arm64 DMG.

## Repositories and integrations

| Repository / component                                                    | Purpose                                                        | Installation                            |
| ------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------- |
| [KalFactory-core](https://github.com/Kalmantic/KalFactory-core)           | Daemon, desktop/mobile/web clients, CLI, relay and plugin SDK  | Clone as `KalFactory-core`              |
| [KalFactory-plugins](https://github.com/Kalmantic/KalFactory-plugins)     | Factory and PR workflows, AI CoWorkers, playbooks and recovery | Clone as sibling `KalFactory-plugins`   |
| [Linear integration](plugins/linear/README.md)                            | Attach Linear issue context to agent work                      | Included in Core; configure separately  |
| [Bottleneck Inspector](https://github.com/Kalmantic/KalFactory-inspector) | Local session and repository analysis                          | Clone as sibling `KalFactory-inspector` |
| [Plugin SDK and examples](public-docs/plugins/index.md)                   | Build local integrations and workspace surfaces                | Included in Core                        |

Bottleneck Inspector is available in [KalFactory-inspector](https://github.com/Kalmantic/KalFactory-inspector), including its local analysis engine.

## Contribute

Read [Contributing](CONTRIBUTING.md), [Architecture](docs/architecture.md) and
[the plugin guide](docs/plugins.md). Run the checks relevant to your changes:

```sh
npm run typecheck
npm run lint
npm run format:check
```

Run focused tests for the files you change. GitHub Actions is currently disabled
on these repositories. Existing `openkals` npm names, commands and environment
variables remain the technical identifiers used by the source.

## License

Licensed under [MIT](LICENSE). Third-party components retain their own licenses
and copyright notices.
