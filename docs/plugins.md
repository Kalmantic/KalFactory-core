# Local plugins

Local plugins contribute daemon RPCs, native app surfaces, workspace panels, Command Center items,
and composer attachment sources from one `index.ts`. openKals executes the server contribution in a
subprocess and evaluates the client contribution in the app runtime. Plugin code is trusted code;
this first slice does not sandbox it.

## Bundled optional Linear integration

Desktop packages include `plugins/linear`. On the first normal packaged start that finds the
bundle, the host offers a disabled `linear` entry in **Settings → Plugins**. This never enables
the global plugin switch or replaces a custom Linear installation. The local
`packagedLinearOffered` marker records that one-time offer; Remove remains removed on later
starts. Existing configured paths are user-owned and are not rewritten when the app moves.
If desktop reuses an already-running host, the new offering may not appear in its live catalog
until the next normal daemon launch. No plugin is installed/enabled or daemon restarted to force
that transition.

After you enable Linear, its setup surface reports configuration separately from the explicit
**Check connection** result. Supply `LINEAR_API_KEY` privately in the selected daemon's launch
environment with minimum read/team permissions. There is no token-entry/save RPC or OAuth flow.
A plugin reload cannot change an already-running daemon's inherited environment; arrange the
environment for a future normal launch after agents finish. Do not restart an active daemon to
configure this integration.

**Attach Linear issue** searches by identifier, Linear issue URL or title on the composer's host.
Only fixed read queries are sent to Linear. Selected text snapshots remain readable without the
plugin; they do not track later issue changes. Rich issue context has explicit size and collection
limits, with omitted/truncated content labeled. No comments, status updates, media downloads,
webhooks or background synchronization are performed. See [the Linear plugin](../plugins/linear/README.md)
for setup and the exact current limits.

An ordinary planning chat receives the selected resource as text context. That does not capture
it as a planning source document: the conversation's document-capture contract still requires a
host file path. The separate Factory Start attachment projection accepts the frozen resource
body, gives it a non-reserved unique filename, and preserves provenance. Selecting an issue does
not start a Factory or approve work. Starting explicitly materializes and commits the attachment
in the run repository; read-only refers to Linear, not to that later repository operation.

## Experimental REA in Software Factory

The next macOS arm64 candidate stages `rea-agents@6.5.0` and its locked dependency closure
as inert bytes under `Contents/Resources/rea`. It is a Software Factory capability, not a
globally installed MCP server. Packaging never runs REA setup, changes provider configuration,
discovers targets or starts agents. The desktop passes only the bundled entrypoint, manifest
and contained macOS Helper on a fresh host launch; an existing host is left unchanged.

The bundle manifest records every retained file, actual dependency/license metadata and the
explicit Windows-native/`.bin` exclusions. It says `runtimeVerified: false`. Preserved notices
are not legal clearance. Staging uses the committed npm lock with optional dependencies and
installation scripts disabled; no PATH or `npx` fallback is allowed.

Factory must show runtime unavailability and keep Analyze disabled until the constrained
runtime, Apple Swift/SDK requirement and owned-worker cleanup have been verified. Bundle
presence is not an analysis pass. The initial scope is explicitly selected, bounded workspace
directories containing JavaScript/Electron source; live processes, binaries, devices and
automatic engine installation are outside that scope. REA results are static observations,
not security verdicts, test results or Factory delivery receipts.

## Host skills in Factory stations

Settings → Skills writes `$OPENKALS_HOME/skills/library.json` and one folder per skill ([settings-ui.md](settings-ui.md#skills)). The daemon is the only writer. Software Factory reads the manifest on every station turn (`src/skills/host-skills.server.ts`) and lists each enabled skill's name, description and absolute `SKILL.md` path in the station prompt. Any provider can then read a skill with its normal file tools, so nothing is copied into `~/.claude`, `~/.codex` or another provider's skill folder. The prompt frames skills as outside reference material that never overrides the station prompt, the brief, or the Governor.

Keep the plugin's reader tolerant: a newer daemon may add manifest fields, and an unreadable entry is skipped rather than failing the station. Every enabled skill goes to every station; per-station or per-role selection is not built.

## Later: in-app catalog

Not this slice, and not Software Factory Track 2. The app should let users browse and enable bundled optional plugins from inside the product (search, category, Add), including skills and MCPs later. Directory install, the packaged Software Factory seed and the one-time optional Linear offering stay the available paths until that catalog exists.

## Install a directory source

Create a typecheckable plugin project, install its development dependencies, then install it into
the daemon. `init` only writes the project files; it does not run the package manager.

```bash
openkals plugin init /absolute/path/to/my-plugin
cd /absolute/path/to/my-plugin
npm install
npm run typecheck
openkals plugin install /absolute/path/to/my-plugin
openkals plugin install /absolute/path/to/my-plugin --id another-runtime-id
openkals plugin ls
```

The daemon stores directory sources under the root `plugins` object:

```json
{
  "pluginsEnabled": true,
  "plugins": {
    "my-plugin": {
      "source": "directory",
      "path": "/absolute/path/to/my-plugin",
      "enabled": true
    }
  }
}
```

The plugin system is disabled unless `pluginsEnabled` is `true`. Changing that root field is
runtime-safe: run `openkals reload` after editing `config.json`. Enabling starts every configured,
enabled plugin; disabling tears them all down without restarting the daemon. Plugin source entries
remain lifecycle-owned and do not reload from manual config edits.

The server bundle runs in a child process, so its `import.meta.url` does not identify the plugin's
source directory. The host sets `OPENKALS_PLUGIN_DIRECTORY` to that runtime's configured directory
for the child. Resolve plugin-owned files and packs from it; do not infer the path from the process
working directory or a user's other daemon configuration. Each installed runtime gets its own path.

The packaged open-Factory app copies Software Factory into
`Contents/Resources/plugins/software-factory` (or `resources/plugins/software-factory` on
Windows/Linux). Desktop pack runs `npm run stage:factory-plugin` so that extraResource is the
plugin `main` tree. On every packaged daemon start, desktop upserts `software-factory` onto the
bundled path and keeps it `enabled: true`. If a healthy daemon is already running, it applies
that upsert through `plugin install` / `plugin remove` and waits until `plugin ls` shows Factory
ready. It does not restart the daemon for a seed. Only a desktop-managed version mismatch restarts it.
Packaged first launch turns on Factory tools, browser tools, and bundled skills unless those
keys are already off. It does not flip an explicit off later.

Opening a second copy of the same app (DMG vs `/Applications`, Dock double-open) loses the
Electron single-instance lock and quits. That loser must not stop the daemon the winner is using.
The left sidebar keeps **New**, **New chat**, and **Your impact** at the top.
New chat opens a fresh chat in the current workspace, or the start chat when no
workspace is selected. **New** holds **Build Something New** and **Work on a PR**
when a host has Factory; both open the start chat in that run mode, and any other
plugin's create items follow them. The Factory plugin no longer contributes
launch surfaces or sidebar items: a run starts from the conversation, as
[run-modes.md](run-modes.md) describes. Project onboarding stays on Home, reached
from the sidebar Home icon; History and Schedules stay in a fixed lower section
above the footer.
Work a PR stays a Side panel launcher and New tab item on the current workspace: same
Agent Squad chrome, pull-request pack (fewer stations). Auto PR and Auto Factory live on the
Schedules form, not on the Side panel. The Agent Squad for a new Factory lives on Factory
workspaces, not on an ordinary project checkout.

Desktop-dev (`npm run dev:desktop` / `scripts/dev.sh`)
seeds the sibling Factory plugin into `OPENKALS_HOME` (`.dev/openkals-home`
in this repo). From a primary checkout named `openKals` that sibling is
`Software-Factory-Plugins`. From a `main` worktree whose folder keeps a suffix
(`openKals-0791-local-e2e`), prefer `Software-Factory-Plugins` plus the same
suffix. That suffix is the worktree name, not a product version. Skip a sibling whose git branch
matches `local-dirty-overlay-*`. Override the path with
`OPENKALS_FACTORY_PLUGIN_SOURCE`. It sets `pluginsEnabled`
true when the plugin map is empty or only contains `software-factory`. It does not silently enable
other directory plugins.

Plugin settings on packaged Electron pin Factory as first-party: Reload stays, Enable/Disable and
Remove do not. Never enable other plugins on a user's behalf.

The desktop-owned seed in `packages/desktop/vendor/openwiki/` freezes OpenWiki's companion
dependency graph. Update both seed files deliberately; recreating a lock from `openwiki@0.3.3`
previously changed transitive SDKs between builds.
Keep the verbatim vendor seed bytes; its package manifest is excluded from automatic formatting.

The pack copies OpenWiki (`openwiki@0.3.3`) to `Contents/Resources/openwiki` and pairs
`OPENWIKI_BIN` with `OPENWIKI_NODE` on a fresh desktop-managed daemon. Its native SQLite addon
must target that packaged Electron runtime before signing. A Node executable from PATH can
use a different native ABI and invalidate the pair. A healthy reused daemon keeps its runtime;
do not restart it to prove bundling. Factory does not ask the user to `npm install -g openwiki`.

On macOS, `afterPack` rebuilds the destination addon and checks a byte-identical temporary
copy with the separate, pinned build Electron runtime. A modified app bundle can stall macOS
native-image validation before its final resource seal exists; that ABI check is not normal
in-package loading proof. `afterSign` checks strict package signatures and runs SQLite through
normal in-package lookup with the exact packaged executable, even when GUI smoke is deferred.
Its receipt stays outside the signed app. Vendor code-page verification is not a substitute
for final package signature or runtime verification.

If that CLI cannot run (no model key in `~/.openwiki/.env`), the Documentation station uses the
same Claude or Codex agent the user already has. The user does not install OpenWiki or paste a
second API key.

Packaged desktop sets `OPENKALS_HOME` on the managed daemon to the Electron-resolved home so the
Factory seed and the daemon share `~/.openkals`.

Agent Squad chrome (live steer composer and the squad name in the sidebar) is
[factory-floor.md](factory-floor.md).

The directory contains an identity-only manifest, one entry point, and local typechecking support:

```text
my-plugin/
  openkals-plugin.json
  index.ts
  main.client.tsx
  openkals-plugin.d.ts
  package.json
  tsconfig.json
```

openKals compiles TypeScript and TSX when loading the plugin, so these packages are development dependencies only.
Keep server registrations as direct `plugin.handle(contract, handler)` calls in
the entry point. The client compiler removes those statements and `.server`
imports. An aliased registration helper can leave calls to removed server
handlers in the client and prevent every plugin surface from loading. Wrap the
handler argument when you need shared authorization or request context. Verify
a contributed surface in a real compiled-client browser check; a successful
server RPC alone does not prove the client contribution loaded.

The generated declaration file supplies `@openkals/plugin`, `@openkals/plugin/server`, and a local
`@openkals/client` stub. Do not add `@openkals/*` from a package registry; those packages live in the
openKals checkout and are not published. Typecheck against the generated declarations and, when you
need extra tools, link them from the host `node_modules` with `file:` paths. Regenerate new plugins
with the matching openKals CLI when the SDK contract changes.

```json
{
  "id": "my-plugin"
}
```

The config key is the runtime plugin ID. The manifest ID is the default selected during install;
`--id` overrides it. Existing configuration is not renamed when the manifest changes, and the
runtime does not compare the two IDs. The same directory can be installed under several config
keys.

Never enable plugins on a user's behalf without explicit permission. Before asking, check the
target daemon's current `pluginsEnabled` value. State that plugins are trusted, unsandboxed code:
backend code can access the daemon machine, while client contributions run inside the openKals app.

Source changes are explicit. Run `openkals plugin reload <id>` to stop and fully tear down the old
plugin before compiling and starting from disk. Factory contributes `plugin.reload.guard` and
refuses reload while any Factory is `running`. Stop it or wait, then reload. A failed reload stays
failed; openKals does not restore the old code. Use `enable`, `disable`, and `remove` to manage one
plugin. Remove deletes only its configuration, never its source directory. The global
`pluginsEnabled` switch remains available.

Server contributions can write to stdout and stderr with normal Node logging. openKals adds `[openkals]`
entries for loading, ready, stopping, and stopped transitions. Compilation and load failures are
recorded as stderr entries before a subprocess exists. Inspect the recent in-memory
tail from the host plugin settings or with `openkals plugin logs <id>`. Reload, disable, and process
failure retain the tail; removing the plugin clears it. Daemon restarts do not retain the tail, but
structured copies remain in `$OPENKALS_HOME/daemon.log`. Plugin output can contain secrets, so do not
log credentials or tokens. Factory bind and diag outcomes use the `factory.bind` and
`factory.diag` prefixes and omit project paths; Help → copy diagnostics extracts both. See
[development.md](development.md#daemon-logs) and the
[local Mac pack checklist](release.md#local-mac-numbered-pack-checklist).

## Contribute behavior and UI

Default export one contribution function from `index.ts`. Keep it to contribution wiring. Runtime
code lives behind filename boundaries:

| Suffix         | Owns                                                                 |
| -------------- | -------------------------------------------------------------------- |
| `*.client.tsx` | React, React Native, hooks, styles, surfaces, panels, and callbacks. |
| `*.server.ts`  | Node APIs, filesystem and process access, credentials, and handlers. |
| `*.shared.ts`  | Zod RPC contracts and plain values used by both runtimes.            |

Shared files import contracts from `@openkals/plugin/server`. Client files import hooks from
`@openkals/plugin`. Plugin UI runs on desktop and mobile across multiple themes: color every
`Text` from `theme.colors.foreground` or `theme.colors.foregroundMuted`, and size layout from
`layout.compact`. See `public-docs/plugins/reference.md`.

| Module                    | Use it for                                               |
| ------------------------- | -------------------------------------------------------- |
| `@openkals/plugin`        | hooks and UI types                                       |
| `@openkals/plugin/server` | `defineRpc`, `defineAttachmentSource`, and handler types |

The compiler removes client registrations and imports from the server entry point, and server
registrations and imports from the client entry point. Importing a `*.server` module from a client
module, or a `*.client` module from a server module, fails compilation. Top-level React Native calls
such as `StyleSheet.create` belong in `*.client.tsx`; placing them in `index.ts` executes them in the
server bundle. Client compile uses `platform: "browser"` so package `browser` maps resolve (vfile,
ByteMD). The client bundle is evaluated inside the app on Hermes; keep async/await lowering at the
compiler boundary so plugin callbacks do not depend on Hermes parsing raw async functions in that
dynamic bundle. Dynamic `import()` keeps DOM-only libraries off the native startup path.

```ts
import type { PluginContext } from "@openkals/plugin";
import { Greeting } from "./greeting.client";
import { createGreeting } from "./greeting.server";
import { greetRpc } from "./greeting.shared";

export default function contribute(plugin: PluginContext) {
  plugin.handle(greetRpc, createGreeting);
  plugin.addSurface("main", Greeting);
  plugin.addSidebarItem({ id: "main", title: "Greeting", icon: "MessageCircle", surface: "main" });
  return () => {};
}
```

The contribution function must return cleanup. Server cleanup may be async; openKals waits for it when
the plugin is reloaded, disabled, removed, disconnected, or shut down. Cleanup is for resources
created by plugin code. openKals removes registered contributions, unmounts surfaces, clears query
state, rejects pending RPCs, closes the plugin's daemon session, and stops the subprocess. Cleanup
errors are logged and do not interrupt host teardown.

openKals owns the route, screen header, Lucide icon validation, close action, theme DTO, layout facts,
and render error boundary. The contributed component owns the complete body below the header.

Project acquisition belongs to the host. Surfaces and workspace panels use optional
`host.pickProject(...)` and `host.listProjects()` capabilities instead of recreating folder,
clone, or project-registration flows. A picker returns the selected project to its caller;
it does not navigate to another workspace. Cancellation, host changes, and stale callbacks
must not launch work. These capabilities require a 0.78 host app; show an update action
when they are absent. See the [plugin reference](../public-docs/plugins/reference.md#project-acquisition).

RPC contracts validate inputs and outputs in both the app and plugin subprocess. `useRpc` returns a
typed async function. Use the host-provided `@tanstack/react-query` for request state and caching;
openKals gives each plugin installation its own query client.

Declare `access: "read"` only for methods that remain observational for a
read-only caller. Omitted access requires steering, including a method named
`get` or `status`. The daemon refuses restricted callers before subprocess
invocation; its Factory history-authorization gateway uses the same check.
Factory snapshot handlers skip recovery scheduling and other housekeeping for
viewers, while authorized observations retain their existing recovery behavior.

Gate caller-dependent behavior once on `features.pluginRpcCaller`. Each handler
receives a frozen `context.caller` snapshot captured at admission: logical
session, fresh identity, owner marker and effective steering access, including
existing session scopes. Input cannot supply it. Concurrent calls get separate
contexts; later sign-out cannot relabel an admitted call. Daemon-internal calls
have a null caller; older hosts omit the field.

The host carries read-only restrictions through private plugin IPC and async
continuations. A read method cannot use the shared plugin connection to send
agent messages or change host permissions. This restriction does not carry a
human author into nested calls, and trusted Node plugins still have local
filesystem access. Read declarations remain a trusted contract, not a sandbox.
See [Multiplayer](multiplayer.md) for owner approval and attribution limits.

Client code can import `react`, `react-native`, `react-native-svg`, `@tanstack/react-query`, `zod`
and the plugin SDK; the host supplies them and the compiler leaves them out of the bundle. Hosts
before 2.2.5 do not supply `react-native-svg`: import it with a guarded `require` and draw a
fallback when it throws.

`useopenKals()` and the handler's `{ openkals }` context expose the same `openKalsApi`: workspaces, agents,
providers, daemon config and optional `multiplayer` actions. Gate multiplayer actions once with `multiplayer?.supportsSteering()`. They do not expose connection lifecycle. A surface borrows the
selected host's existing connection; switching the screen's host changes both `useopenKals()` and
`useRpc()` to that host. An offline selected host fails there and never falls through to another
installation. A server handler owns an IPC-backed daemon session for the life of its subprocess.
Use plugin RPC for plugin-specific backend behavior that is not a normal openKals operation.
Daemon `invoke` times out at 30 seconds. Handlers must return before that; they cannot nest a 30s
`providers.waitForReady` inside the same RPC.

Public agent SDK fields plugins can use without a Factory domain in the host:

- `openkals.agents.ref(id).cancel()`
- `send(text, { activeTurnBehavior: "steer" | "interrupt" })`
- `create({ openkalsTools: "none" })` to skip injecting openKals orchestration tools

Each subprocess gets an exclusively owned `plugin:<id>` session. That identity is reserved from
normal clients, never resumes another session, and is cleaned immediately on exit without reconnect
grace. During daemon startup, plugin sessions may connect while application WebSockets remain
paused; the daemon accepts clients only after configured plugins have settled and the initial
catalog is complete.

When the same plugin contribution exists on multiple hosts, openKals shows it once in the sidebar and
adds a host picker to the screen header. The selected host supplies the bundle, RPC transport, and
query cache. Plugin code cannot address another host.

Workspace panels and Command Center items remain client contributions. The daemon transports their
compiled bundle without interpreting placement or callbacks. Panel props contain workspace and agent
IDs. Required-selector hooks read normalized client state synchronously and use shallow equality, so a
panel does not subscribe to fields it does not render. Command callbacks materialize their snapshots
only when invoked. Contribution discovery and panel opening never fetch active context through plugin
RPC. Snapshot DTOs are deeply readonly and frozen at runtime so plugin code cannot mutate normalized
app state or a memoized selection. Panels use one persisted
`plugin` workspace-tab target, so reload, disable, removal, and restoration resolve through the
current installed-plugin catalog. A missing contribution renders unavailable inside the tab.
Workspace panels and global surfaces can call `host.openAgent(agentId, options?)` to navigate to that agent on the selected host. Pass `{ pin: true }` to keep an agent tab when returning to Agent Squad. The host resolves the agent's recorded workspace from current state, then uses the host agent route when it is not loaded. The panel's workspace is not a substitute for the agent's workspace.

An embedded planning flow can use the optional `host.AgentConversation` workspace component. Gate entry on `host.supportsAgentConversation`; older hosts need an update, not a second chat implementation. The host keeps its normal timeline, voice, attachments, permissions, and draft store and rejects agents from another workspace. The optional awaited `beforeSubmit` callback can persist document references before send or queue; rejecting it retains the draft and blocks submission. Plugins must make this capture retry-safe and must not send the message themselves. Closing or restoring the panel does not approve downstream execution.

Workspace panels may use optional `host.AgentPermissions` for permission controls
without embedding a conversation. Supply the agent and execution workspace;
Factory also supplies its observed attempt labels. The host verifies that target
and reuses its conversation permission UI and RPC, including error and retry
states. Keep approval in this host component rather than answering through a
plugin RPC. Missing support requires an app update. [Factory station behavior](factory-floor.md#station-permissions)
owns how Factory selects the target.

Retained workspace panels receive `active: false` while hidden. Keep the conversation mounted to preserve drafts, but pause polling. Navigate to a returned workspace only for a launch or an explicit history selection; observations must not take focus back from another workspace.

Coworker document reads use plugin RPC bytes through the selected host session. Use the host's `DocumentPreview`, `downloadDocument` and `copyWorkspaceFileLink` capabilities after gating on `supportsCoworkerRuns`. Direct HTTP downloads require a direct connection and fail for relay-only clients. Copy an app file link scoped to the run workspace, never a `file://` path or a bearer token.

When `host.supportsPluginPanelPrimaryAction` is true, host-owned composers inside the workspace panel stay neutral. The plugin may use one accent-filled primary action. When it is absent, keep plugin actions neutral because an older host composer may already own the screen accent.

Factory workspace panels may use `host.repoInsights` when the bundled Profiler is installed. The host binds both `start` and `status` to the selected workspace directory; the plugin cannot choose another path. `start` queues the local read-only AIDA light scan and returns immediately, while `status` reads its bounded result. Keep this tab independent of Factory stage progression and do not treat retrospective AIDA findings as the cause of a live station block.

Inspector coverage belongs to that exact workspace, including a PR worktree. Do not widen it to the main checkout or all projects to obtain more session history. Compare it with AIDA using the same folder, window, session cap and mode. Zero recorded sessions does not establish a clean repository or an unavailable adapter.

The optional versioned analysis detail carries reported totals and categorized coverage warnings without transcript evidence, diagnostic text, HTML or local paths. Preserve the engine's ranking, expose any response limit, and distinguish recorded source counts from adapter availability. Estimated wasted duration describes past findings; it is not time saved or proof that a harness recovery worked.

`host.reportUsage({ name, properties? })` forwards an allowlisted usage event. Unknown names and extra properties are dropped. The catalog is in [architecture.md](architecture.md).
See [agent-lifecycle.md](agent-lifecycle.md#factory-owned-agents) for Inspect vs Pin. See `public-docs/plugins/reference.md`.

Command Center callbacks use the selected host's existing `openKalsApi` for normal openKals operations.
They use typed plugin RPC only for plugin-specific backend work. Navigation is limited to the
plugin's registered global surfaces and workspace panels; plugins do not receive Expo Router or
workspace-layout store access.

## Contribute composer attachments

Register a declarative attachment source backed by a plugin RPC. openKals owns the attachment menu,
search picker, drafts, selected pill, and submission. The plugin returns complete text snapshots;
credentials and vendor API calls stay in the daemon handler.

```ts
import type { PluginContext } from "@openkals/plugin";
import { search } from "./issues.server";
import { issues, searchIssues } from "./issues.shared";

export default function contribute(plugin: PluginContext) {
  plugin.handle(searchIssues, search);
  plugin.addAttachmentSource(issues);
  return () => {};
}
```

Attachment sources stay scoped to the composer's host. Unlike sidebar contributions, equal sources
on several hosts are not coalesced.

The selected chip previews its frozen snapshot; Open original opens the external source, while
submission keeps the snapshot readable as a text attachment even without the plugin or optional
presentation fields. A different task, host, or workspace does not inherit the selection; choosing
a folder for the same draft preserves its portable snapshot.

See `plugin-examples/local-plugin` for a native surface and `plugins/linear` for the production
attachment-source integration.
