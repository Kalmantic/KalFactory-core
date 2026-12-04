import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  startIsolatedHostDaemon,
} = require("../../app/e2e/support/helpers/isolated-host-daemon.ts");
import { DaemonClient } from "../../client/src/daemon-client.ts";

if (!process.argv.includes("--execute"))
  throw Error("Use --execute to authorize cheap live turns.");
const core = fileURLToPath(new URL("../../../", import.meta.url));
const plugin = path.resolve(core, "../Software-Factory-Plugins");
const root = await mkdtemp(path.join(tmpdir(), "factory-intake-live-"));
const evidence = process.env.OPENKALS_PRE_DMG_EVIDENCE_DIR ?? path.join(root, "evidence");
const home = path.join(root, "home");
await mkdir(evidence, { recursive: true });
await mkdir(path.join(home, "plugins/software-factory"), { recursive: true });
const luna = "codex/gpt-6-luna";
const haiku = "claude/claude-haiku-4-5";
const bindings = new Set([luna, haiku]);
const report = {
  root,
  evidence,
  passed: false,
  production6767Touched: false,
  expensiveModelsAllowed: false,
  signalIsolation: "per-runtime",
  phases: [],
  agents: [],
  browserAdapter: "owned Chrome outside per-runtime signal sandbox; native Chrome sandbox retained",
};
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert((await stat(chrome)).isFile());
const chromeChildren = new Set();
const stopOwned = async (child) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([once(child, "exit"), new Promise((r) => setTimeout(r, 3000))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
};
// Only the trusted browser verifier can request this fixed Chrome argument set.
const browserDriver = createServer(async (req, res) => {
  try {
    let text = "";
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 8192) throw Error("oversized browser launch");
    }
    const args = JSON.parse(text);
    const expected = [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-extensions",
      "--remote-debugging-port=0",
    ];
    assert.deepEqual(args.slice(0, 8), expected);
    assert.equal(args.length, 11);
    assert.match(args[8], /^--user-data-dir=\//);
    const profileParent = path.dirname(args[8].slice("--user-data-dir=".length));
    assert(path.basename(profileParent).startsWith("factory-browser-inspection-"));
    assert.equal((await stat(profileParent)).uid, process.getuid());
    assert.match(args[9], /^--window-size=\d+,\d+$/);
    assert.equal(args[10], "about:blank");
    const child = spawn(chrome, args, { stdio: "ignore" });
    chromeChildren.add(child);
    res.on("close", () => void stopOwned(child));
    child.once("exit", () => {
      chromeChildren.delete(child);
      res.end("closed");
    });
  } catch (error) {
    res.statusCode = 400;
    res.end(String(error));
  }
});
browserDriver.listen(0, "127.0.0.1");
await once(browserDriver, "listening");
const browserPort = browserDriver.address().port;
const chromeProxy = path.join(root, "chrome-proxy.cjs");
await writeFile(
  chromeProxy,
  `#!/usr/bin/env node\nconst http=require('node:http');const request=http.request({host:'127.0.0.1',port:${browserPort},method:'POST'},response=>{response.resume();response.on('end',()=>process.exit(response.statusCode===200?0:1));});request.on('error',()=>process.exit(1));process.on('SIGTERM',()=>{request.destroy();process.exit(0);});request.end(JSON.stringify(process.argv.slice(2)));\n`,
  { mode: 0o700 },
);
const claude = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
await writeFile(
  path.join(home, "config.json"),
  JSON.stringify({
    version: 1,
    pluginsEnabled: true,
    daemon: { relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
    agents: {
      providers: Object.fromEntries(
        ["claude", "codex", "pi", "opencode", "copilot", "omp", "agy", "factory-goose"].map(
          (id) => [
            id,
            {
              enabled: ["claude", "codex"].includes(id),
              ...(["claude", "codex"].includes(id)
                ? {
                    models: [
                      {
                        id: id === "claude" ? "claude-haiku-4-5" : "gpt-6-luna",
                        label: "Pinned cheap regression model",
                        isDefault: true,
                      },
                    ],
                  }
                : {}),
              ...(id === "claude"
                ? {
                    command: [claude, "--max-budget-usd", "0.50", "--max-turns", "30"],
                    disallowedTools: ["Bash(killall:*)", "Bash(pkill:*)"],
                  }
                : {}),
            },
          ],
        ),
      ),
    },
  }),
);
await writeFile(
  path.join(home, "plugins/software-factory/machine.json"),
  JSON.stringify({
    maxParallelInstances: 1,
    slots: [{ makerProvider: luna, checkerProvider: haiku }],
    agentAccess: "full",
    thinking: "medium",
    accessNoticeSeen: true,
  }),
);
let daemon, client, cwd, factoryId, workspaceId;
const invoke = async (method, input) => {
  const result = await client.invokePluginRpc("software-factory", method, input);
  if (result?.ok === false) throw Error(`${method}: ${result.code}: ${result.message}`);
  return result;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  process.env.E2E_METRO_PORT = String(browserPort);
  daemon = await startIsolatedHostDaemon("intake-live-" + randomUUID(), {
    openkalsHome: home,
    preserveHome: true,
    processSignalIsolation: "per-runtime",
    environment: {
      OPENKALS_DESKTOP_MANAGED: "1",
      OPENKALS_NODE_ENV: "production",
      CHROME_PATH: chromeProxy,
    },
  });
  assert.notEqual(daemon.port, 6767);
  report.port = daemon.port;
  client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "intake-live-regression",
    appVersion: JSON.parse(await readFile(path.join(core, "package.json"), "utf8")).version,
    reconnect: { enabled: false },
  });
  await client.connect();
  await client.installDirectoryPlugin(plugin);
  const templates = await invoke("factory.template.list", {});
  const base = templates.templates.find(
    (x) =>
      x.readonly &&
      x.runnable &&
      x.template.executionProfile === "app-maker-checker.v1" &&
      x.template.target === "new_workspace",
  ).template;
  const docs =
    "README.md, docs/design.md, docs/test-cases.md, docs/overview.md, docs/tech.md, docs/plan.md, docs/verification.md, docs/handoff.md";
  const specification = `Build a small dependency-free space-fan page. Run it with node server.mjs, honor PORT, serve / and JSON /health. The supplied visual direction is a black starfield, warm yellow headline and white text with accessible contrast, intentional responsive spacing, semantic header/main and an original inline SVG star illustration. Show INTAKE_WORKS_282. A button with id confirm-action and data-factory-primary changes #status to exactly CONFIRMED. Include a semantic empty state. Write package.json with start and test scripts; test.mjs must launch a loopback server, test /health and stop and await it in finally. Write concise substantive docs at these exact paths: ${docs}. In docs/test-cases.md, write real Given/When/Then cases for each outcome ID, never an empty checklist or placeholder. Before the final receipt, check that every exact required path exists, read the completed docs to ensure they contain substantive content, and run npm test; finish missing files before handing off. For the intent contract, use only space_fan_page and confirmation_action as user-visible outcomes. Keep runtime, test and documentation requirements in Initial run checks and independent review rather than browser outcomes. Use best judgment for remaining details; no questions, external dependencies, research, network except loopback, publishing, deployment, credentials or other external actions. Use one Maker and one independent Checker. Do not launch Chrome or background previews; Host verification owns browser captures.`;
  const template = {
    ...base,
    id: "cheap-intake-regression.v1",
    revision: 0,
    name: "Cheap Build Now regression",
    origin: { kind: "user", basedOn: base.id },
    defaultModelChoice: { mode: "require", binding: luna },
    stations: base.stations.map((s) => ({
      ...s,
      modelChoice: { mode: "require", binding: s.role === "maker" ? luna : haiku },
      instructions:
        s.role === "maker"
          ? specification
          : "Review independently without changing files or executing maker-generated code. Batch source inspection into one read of package.json, server.mjs, index.html, test.mjs, README.md and docs/*.md; do not spend separate turns opening each file. Then request Host wide and compact browser evidence including the #confirm-action interaction and semantic empty state. Accept only when immutable host tests, runtime, browser and source evidence demonstrate the exact supplied brief. Return the required Factory contract; never fabricate evidence.",
    })),
    limits: { ...base.limits, maxConcurrentStations: 1, stationTimeoutMinutes: 12 },
  };
  const saved = await invoke("factory.template.save", { template });
  console.log(
    "Starting real public Build Now intake with pinned Luna/Haiku and per-runtime signal isolation.",
  );
  let result = await invoke("factory.intake.build_now", {
    requestId: "intake-regression-" + randomUUID(),
    project: {
      kind: "new",
      name: "space-fan-intake-regression",
      parentDirectory: path.join(root, "projects"),
    },
    shortGoal: specification,
    workflow: {
      kind: "catalog",
      templateId: saved.template.id,
      revision: saved.template.revision,
    },
    hostBrowserEvidence: "required",
  });
  cwd = result.cwd ?? result.intake.cwd;
  report.cwd = cwd;
  workspaceId = result.intake.workspaceId;
  const deadline = Date.now() + 25 * 60 * 1000;
  let last = "";
  const observed = new Set();
  while (Date.now() < deadline) {
    const agents = await client.fetchAgents({ subscribe: { subscriptionId: "intake-regression" } });
    for (const entry of agents.entries) {
      const a = entry.agent;
      assert(bindings.has(`${a.provider}/${a.model}`), `Unapproved model ${a.provider}/${a.model}`);
      if (!observed.has(a.id)) {
        observed.add(a.id);
        report.agents.push({ id: a.id, provider: a.provider, model: a.model, title: a.title });
      }
    }
    result = await invoke("factory.intake.get", { cwd });
    const phase = result.intake?.buildNow?.phase;
    if (phase === "failed")
      throw Error(
        `Build Now failed: ${result.intake.buildNow.code}: ${result.intake.buildNow.message}`,
      );
    factoryId = result.intake?.factoryId;
    let snapshot;
    if (factoryId)
      snapshot = (await invoke("factory.snapshot", { cwd, workspaceId, factoryId })).snapshot;
    const status = `${phase ?? "planning"}/${snapshot?.status ?? "not_started"}/${snapshot?.activeStationId ?? ""}`;
    if (status !== last) {
      report.phases.push({ at: new Date().toISOString(), status });
      console.log(status);
      last = status;
    }
    if (factoryId) report.factoryId = factoryId;
    if (
      snapshot &&
      ["needs_attention", "failed", "waiting_for_provider"].includes(snapshot.status)
    ) {
      await writeFile(
        path.join(evidence, "failed-snapshot.json"),
        JSON.stringify(snapshot, null, 2),
      );
      throw Error(
        `Factory ${snapshot.status}: ${JSON.stringify(snapshot.pendingDecision ?? snapshot.error)}`,
      );
    }
    if (
      snapshot &&
      ["verified", "verified_with_gaps", "delivered_single_path"].includes(snapshot.status)
    ) {
      assert.equal(snapshot.status, "verified");
      await writeFile(
        path.join(evidence, "verified-snapshot.json"),
        JSON.stringify(snapshot, null, 2),
      );
      await writeFile(path.join(evidence, "started-intake.json"), JSON.stringify(result, null, 2));
      report.passed = true;
      console.log("Public Build Now -> real Maker -> independent Checker -> verified passed.");
      break;
    }
    await sleep(500);
  }
  assert(report.passed, "Full Build Now run exceeded the bounded test deadline");
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  if (factoryId && client) {
    try {
      const s = (await invoke("factory.snapshot", { cwd, workspaceId, factoryId })).snapshot;
      await invoke("factory.command", {
        cwd,
        workspaceId,
        factoryId,
        command: {
          id: "test-cleanup-" + randomUUID(),
          expectedRevision: s.revision,
          kind: "archive",
        },
      });
    } catch (error) {
      report.cleanupError = String(error);
    }
  }
  await client?.close().catch(() => {});
  await daemon?.close().catch((error) => {
    report.cleanupError = String(error);
  });
  await Promise.all([...chromeChildren].map(stopOwned));
  browserDriver.closeAllConnections();
  await new Promise((r) => browserDriver.close(r));
  if (report.cleanupError) {
    report.passed = false;
    process.exitCode = 1;
  }
  await writeFile(path.join(evidence, "intake-auto.json"), JSON.stringify(report, null, 2) + "\n");
}
