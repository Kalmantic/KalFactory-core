# Ad-hoc daemon testing

Spin up an isolated in-process daemon test harness without touching the main daemon on port 6767.

This is for test code only. Executable daemon processes must start through
`packages/server/scripts/supervisor-entrypoint.ts` or `dist/scripts/supervisor-entrypoint.js`;
do not use `createopenKalsDaemon` as a product launch path.

## Live models on this Mac

Use `startIsolatedHostDaemon` with `processSignalIsolation: "per-runtime"` for
live model tests. Separate data and a random port do not stop an agent's shell
from signalling unrelated processes. Each native runtime and generated-project
command gets a separate macOS signal sandbox. Its descendants can signal one
another, but cannot signal the daemon, plugin controllers or other runtimes.
Trusted controllers stay outside those boundaries so they can inspect and stop
recorded children, including orphans. Unsupported platforms fail closed; use an
isolated host or VM there.

For an in-process harness, launch its Node controller with the environment from
`privateRuntimeSignalEnvironment`. Allow only the exact trusted daemon/plugin
Node entrypoints that need to launch more sandboxed commands. The preload
intercepts asynchronous and synchronous Node child-process launches, including
compound shells and IPC forks. Keep it test-only: native addons, terminals and
other launch mechanisms need their own isolation before using them in a live
test. This is not a boundary for hostile controller or plugin code.

The older `processSignalIsolation: true` puts the whole test in one sandbox.
It protects the host, but an agent's `killall node` can still stop the private
daemon and plugin in that sandbox. Do not use it for new live model runs.
Nesting another `sandbox-exec` boundary fails on this Mac. A children-only signal
rule also prevents an owner from stopping an orphan after its parent exits.

Also deny broad process-name cleanup in the Claude test configuration with
`Bash(killall:*)` and `Bash(pkill:*)`. Keep the OS boundary: tool rules alone are
not process isolation. Stop only recorded child PIDs and await their exit.

The helper places an unprivileged, ad-hoc-signed copy of macOS `ps` on the
private daemon's `PATH`. The system's setuid executable cannot run inside this
sandbox, and an unsigned copy is killed at launch. Without the private copy,
runtime cleanup cannot inspect its children and correctly remains unconfirmed.
The copy uses no Apple credentials, survives private-daemon restart, and is
removed at close. It never changes the system executable or the signal rule.

The signal boundary does not isolate files, accounts, network access or the GUI.
Keep disposable project/daemon data and the existing native-window acceptance
requirements. Focused regressions prove compound process-name cleanup stays in
one runtime, controller/peer protection, IPC and owned orphan cleanup. No real
model call is needed for those checks.

Chrome can start inside this boundary yet time out at DevTools `Page.enable`.
An outside/inside A/B check reproduced that failure with the same loopback page.
Keep generated project scripts inside the boundary too. For local Host browser
checks, an outer test driver can own a disposable Chrome process and expose a
restricted `CHROME_PATH` launcher for its private profile. Keep Chrome's native
sandbox enabled, stop and await only that owned process, and record this test
adapter separately from production-browser and mounted-DMG acceptance.

## Quick start

```typescript
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import pino from "pino";
import { createopenKalsDaemon } from "./bootstrap.js";
import { DaemonClient } from "./test-utils/daemon-client.js";

const logger = pino({ level: "warn" });
const openkalsHomeRoot = await mkdtemp(path.join(os.tmpdir(), "openkals-test-"));
const openkalsHome = path.join(openkalsHomeRoot, ".openkals");
await mkdir(openkalsHome, { recursive: true });
const staticDir = await mkdtemp(path.join(os.tmpdir(), "openkals-static-"));

const daemon = await createopenKalsDaemon(
  {
    listen: "127.0.0.1:0", // OS picks a free port
    openkalsHome,
    corsAllowedOrigins: [],
    hostnames: true,
    mcpEnabled: false,
    staticDir,
    mcpDebug: false,
    agentClients: {},
    agentStoragePath: path.join(openkalsHome, "agents"),
    relayEnabled: false,
    relayEndpoint: "relay.openfactoryai.co:443",
    appBaseUrl: "https://openfactoryai-pair.web.app",
    // Add custom config here, e.g.:
    // providerOverrides: { ... },
  },
  logger,
);

await daemon.start();
const target = daemon.getListenTarget();
const port = target!.type === "tcp" ? target!.port : null;

const client = new DaemonClient({
  url: `ws://127.0.0.1:${port}/ws`,
  appVersion: "0.1.70", // see gotcha #1
});
await client.connect();
await client.fetchAgents({ subscribe: { subscriptionId: "test" } });

// ... do your testing ...

await client.close();
await daemon.stop();
await rm(openkalsHomeRoot, { recursive: true, force: true });
await rm(staticDir, { recursive: true, force: true });
```

Run with:

```bash
npx tsx packages/server/src/server/your-script.ts
```

## Using the test helper

For simpler cases, `createTestopenKalsDaemon` + `DaemonClient` handles temp dirs and port selection:

```typescript
import { createTestopenKalsDaemon } from "./test-utils/openkals-daemon.js";
import { DaemonClient } from "./test-utils/daemon-client.js";

const daemon = await createTestopenKalsDaemon();
const client = new DaemonClient({
  url: `ws://127.0.0.1:${daemon.port}/ws`,
  appVersion: "0.1.70",
});
await client.connect();
await client.fetchAgents({ subscribe: { subscriptionId: "test" } });

// ... test ...

await client.close();
await daemon.close(); // stops daemon + cleans up temp dirs
```

The test helper does **not** expose `providerOverrides`. In test harnesses, use `createopenKalsDaemon` directly when you need it (see quick start above).

## Common client methods

```typescript
// Provider discovery
const snapshot = await client.getProvidersSnapshot({ cwd: "/tmp" });
const models = await client.listProviderModels("claude");
const modes = await client.listProviderModes("claude");

// Agent lifecycle
const agent = await client.createAgent({ provider: "claude", cwd: "/tmp" });
await client.sendMessage(agent.id, "Hello");
const updated = await client.waitForAgentUpsert(agent.id, (s) => s.status === "idle");
```

## Gotchas

### 1. appVersion gates provider visibility

The daemon hides non-legacy providers (anything other than claude, codex, opencode) from clients that don't send an `appVersion >= 0.1.45`. The `DaemonClient` sends no version by default, so custom providers like ACP-based ones will be invisible in snapshot responses.

Always pass `appVersion`:

```typescript
const client = new DaemonClient({
  url: `ws://127.0.0.1:${port}/ws`,
  appVersion: "0.1.70",
});
```

### 2. Provider snapshots are async

After the daemon starts, providers are probed in the background. The first `getProvidersSnapshot()` call will likely return `status: "loading"` for most providers. Poll until the provider you care about is no longer loading:

```typescript
let snapshot = await client.getProvidersSnapshot({ cwd: "/tmp" });
for (let i = 0; i < 20; i++) {
  const entry = snapshot.entries.find((e) => e.provider === "gemini");
  if (entry && entry.status !== "loading") break;
  await new Promise((r) => setTimeout(r, 2_000));
  snapshot = await client.getProvidersSnapshot({ cwd: "/tmp" });
}
```

### 3. fetchAgents is required before most operations

Call `client.fetchAgents()` after connecting. The daemon session expects this handshake before it processes other requests — without it, messages like `get_providers_snapshot_request` will silently hang.

### 4. listen: "127.0.0.1:0" for port allocation

Always use port `0` so the OS picks a free port. Never hardcode a port — it will collide with the main daemon or other test runs.

### 5. Script must live inside packages/server

The test utilities use relative imports through the TypeScript project. Place your script somewhere under `packages/server/src/` and import from there. Scripts outside the repo will fail with module resolution errors.

### 6. Cleanup on failure

Wrap your test logic in try/finally to ensure the daemon stops and temp dirs are cleaned up, even if an assertion fails:

```typescript
try {
  // ... test logic ...
} finally {
  await client.close();
  await daemon.stop().catch(() => undefined);
  await rm(openkalsHomeRoot, { recursive: true, force: true });
}
```

### 7. ACP providers spawn real processes

When testing ACP providers (e.g., Gemini with `extends: "acp"`), the daemon will spawn real processes to probe for models and modes. The binary must be installed and on PATH. Probing can take 5-15 seconds depending on the provider.
