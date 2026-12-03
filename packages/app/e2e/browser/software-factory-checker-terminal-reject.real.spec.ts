/** Real Phase2 only: seeded product/declarative Phase1 are test inputs, not Maker/PM proof. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import type { openKalsApi } from "@openkals/client";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { build } from "esbuild";
import { test } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { seedWorkspace } from "../support/helpers/seed-client";

interface HostResult {
  receipt: {
    status: string;
    artifactUnchanged: boolean;
    captureDigest: string;
    appBaseline: { status: string };
    scenarios: { status: string }[];
  };
  evidence: { receipt: { path: string } };
}
interface TranscriptRow {
  type: string;
  timestamp: string;
  attachment?: { type: string; met?: boolean; condition?: string };
  message?: { content?: string };
}

test("real Claude terminates a failed immutable Host review with rejection", async ({
  page,
}, testInfo) => {
  void page;
  test.setTimeout(360_000);
  const hostRoot = path.resolve(__dirname, "../../../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const output = testInfo.outputPath("native-phase2-reject");
  await mkdir(output, { recursive: true });
  const record: Record<string, unknown> = {
    output,
    scope: "real Phase2 only; seeded product/declarative Phase1 input",
    passed: false,
    production6767Touched: false,
    checks: [],
  };
  const save = (name: string, value: unknown) =>
    writeFile(path.join(output, name), JSON.stringify(value, null, 2) + "\n");
  const previousHome = process.env.OPENKALS_HOME;
  const previousPluginDirectory = process.env.OPENKALS_PLUGIN_DIRECTORY;
  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let runError: unknown;
  const cleanupErrors: Error[] = [];
  const cleanup: { name: string; run: () => Promise<void> }[] = [];
  try {
    const workspace = await seedWorkspace({ repoPrefix: "factory-native-reject-" });
    cleanup.push({ name: "workspace", run: () => workspace.cleanup() });
    const cwd = workspace.repoPath;
    const home = process.env.E2E_OPENKALS_HOME;
    assert.ok(home, "Existing worker fixture must provide its isolated home");
    process.env.OPENKALS_HOME = home;
    process.env.OPENKALS_PLUGIN_DIRECTORY = pluginRoot;
    let pluginModule: ReturnType<typeof importProductionModule> | undefined;
    const importProductionModule = (file: string) => import(pathToFileURL(file).href);
    const load = (root: string, file: string) => {
      if (root !== pluginRoot) return import(pathToFileURL(path.join(root, file)).href);
      pluginModule ??= (async () => {
        const exports = {
          "execution/openkals-agent-host.server": ["createOpenKalsAgentHost"],
          "execution/openkals-station.server": ["createOpenKalsStationExecutor"],
          "execution/bound-executor.server": ["createBoundStationExecutor"],
          "execution/git-artifact.server": ["createGitArtifactStore"],
          "packs/pack-io.server": ["bundledPackRoot", "loadPackFromDir"],
          "harness/provider-capabilities.server": ["loadProviderCapabilities"],
          "harness/provider-health.server": ["createProviderHealthTracker"],
          "execution/approved-intent.server": ["intentContractDigest"],
          "execution/host-browser-verification.server": [
            "parseHostBrowserVerificationRequest",
            "loadReusableHostBrowserVerification",
            "validateHostBrowserVerificationEvidence",
            "runHostBrowserVerification",
          ],
          "execution/host-browser-verification.shared": ["HOST_BROWSER_PHASE_1_BLOCKER"],
          "execution/app-maker-checker-verification.server": [
            "applyAppMakerCheckerVerification",
            "APP_MAKER_CHECKER_VERIFICATION_RELATIVE",
          ],
        };
        const bundle = path.join(output, "production-domain.bundle.mjs");
        await build({
          stdin: {
            contents: Object.entries(exports)
              .map(
                ([module, names]) =>
                  `export { ${names.join(",")} } from ${JSON.stringify(path.join(pluginRoot, "src", module + ".ts"))};`,
              )
              .join("\n"),
            resolveDir: pluginRoot,
          },
          outfile: bundle,
          bundle: true,
          platform: "node",
          format: "esm",
          target: "node22",
          alias: {
            "@openkals/plugin/server": path.join(hostRoot, "packages/plugin/src/server.ts"),
          },
          banner: {
            js: "import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);",
          },
        });
        return import(pathToFileURL(bundle).href);
      })();
      return pluginModule;
    };
    const { createOpenKalsAgentHost } = await load(
      pluginRoot,
      "src/execution/openkals-agent-host.server.ts",
    );
    const { createOpenKalsStationExecutor } = await load(
      pluginRoot,
      "src/execution/openkals-station.server.ts",
    );
    const { createBoundStationExecutor } = await load(
      pluginRoot,
      "src/execution/bound-executor.server.ts",
    );
    const { createGitArtifactStore } = await load(
      pluginRoot,
      "src/execution/git-artifact.server.ts",
    );
    const { bundledPackRoot, loadPackFromDir } = await load(
      pluginRoot,
      "src/packs/pack-io.server.ts",
    );
    const { loadProviderCapabilities } = await load(
      pluginRoot,
      "src/harness/provider-capabilities.server.ts",
    );
    const { createProviderHealthTracker } = await load(
      pluginRoot,
      "src/harness/provider-health.server.ts",
    );
    const { intentContractDigest } = await load(
      pluginRoot,
      "src/execution/approved-intent.server.ts",
    );
    const browserModule = await load(
      pluginRoot,
      "src/execution/host-browser-verification.server.ts",
    );
    const { HOST_BROWSER_PHASE_1_BLOCKER } = await load(
      pluginRoot,
      "src/execution/host-browser-verification.shared.ts",
    );
    const { applyAppMakerCheckerVerification, APP_MAKER_CHECKER_VERIFICATION_RELATIVE } =
      await load(pluginRoot, "src/execution/app-maker-checker-verification.server.ts");
    const exec = promisify(execFile);
    const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    const client = await connectDaemonClient<DaemonClient>({
      clientIdPrefix: "native-terminal-reject",
    });
    cleanup.push({ name: "client", run: () => client.close() });
    // Match the fixture's native ESM loader. A static runtime SDK import lets
    // Playwright transform dist/*.js into CJS inside the SDK's ESM package.
    const { createopenKalsApi } = (await import(
      pathToFileURL(path.join(hostRoot, "packages/client/dist/index.js")).href
    )) as { createopenKalsApi(client: DaemonClient): openKalsApi };
    let agentHost: ReturnType<typeof createOpenKalsAgentHost> | undefined;
    let artifacts: Awaited<ReturnType<typeof createGitArtifactStore>> | undefined;
    const factoryId = `factory_${workspace.workspaceId.slice(4)}reject`;
    const binding = "claude/claude-opus-5";
    let hostResult: HostResult | undefined;
    let receiptBefore: Buffer | undefined;
    let phase2Request: { cwd: string } | undefined;
    let phase1Calls = 0;
    let phase2Calls = 0;

    const sourceHashes: Record<string, string> = {};
    for (const file of [
      "src/harness/skill-renderer.server.ts",
      "src/knowledge/station-checklist.shared.ts",
      "src/execution/bound-executor.server.ts",
      "src/execution/openkals-station.server.ts",
      "src/execution/host-browser-verification.server.ts",
    ])
      sourceHashes[file] = sha(await readFile(path.join(pluginRoot, file)));
    record.sourceHashes = sourceHashes;
    // seedWorkspace already creates and registers a disposable Git repository.
    // The empty-directory preparation API is intentionally inapplicable here.
    await mkdir(path.join(cwd, "public"), { recursive: true });
    await mkdir(path.join(cwd, "tests"), { recursive: true });
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await mkdir(path.join(cwd, "openwiki"), { recursive: true });
    await writeFile(
      path.join(cwd, "public/index.html"),
      `<!doctype html><html><head><title>Negative regression fixture</title><style>body{font:16px/1.5 system-ui;background:#f8f8f7;color:#222;margin:0;padding:24px}main{max-width:640px;margin:auto}input,button{font:inherit;padding:12px;border-radius:8px}</style></head><body><main><h1>Negative regression fixture</h1><p>This intentionally does not contain the required success text.</p><label>Entry<input></label><button data-factory-primary>Save</button></main></body></html>`,
    );
    await writeFile(
      path.join(cwd, "server.mjs"),
      `import http from 'node:http';import fs from 'node:fs';const server=http.createServer((req,res)=>{if(req.url==='/health'){res.setHeader('content-type','application/json');res.end('{"ok":true}');return}res.setHeader('content-type','text/html');res.end(fs.readFileSync(new URL('./public/index.html',import.meta.url)));});server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit()));`,
    );
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify(
        {
          name: "negative-phase2-fixture",
          private: true,
          scripts: { start: "node server.mjs", test: "node --test" },
        },
        null,
        2,
      ),
    );
    await writeFile(
      path.join(cwd, "tests/basic.test.mjs"),
      "import test from 'node:test';import assert from 'node:assert/strict';test('fixture exists',()=>assert.equal(1,1));\n",
    );
    for (const [file, text] of Object.entries({
      "README.md":
        "# Negative regression fixture\n\nRun npm start and npm test. This fixture intentionally misses its approved success text.\n",
      "docs/brief.md":
        "# Approved regression goal\n\nThe primary heading must display NeverText-required-success at wide and compact widths.\n",
      "docs/design.md":
        "# Design\n\nSource: public/index.html. A small local utility uses a readable heading, labeled entry, restrained neutral color and responsive single column. The negative fixture intentionally does not fulfill its required success text. No external research claims.\n",
      "docs/test-cases.md":
        "# Test cases\n\nGiven the app loads, Then the primary heading contains NeverText-required-success at wide and compact widths. This negative fixture is expected to fail this outcome.\n",
      "openwiki/overview.md":
        "# Overview\n\nNegative regression fixture; the approved success text is deliberately absent.\n",
      "openwiki/tech.md": "# Technology\n\nNode HTTP server and static HTML. No live user data.\n",
    }))
      await writeFile(path.join(cwd, file), text);
    await exec("git", ["add", "."], { cwd });
    await exec(
      "git",
      [
        "-c",
        "user.name=Factory QA",
        "-c",
        "user.email=qa@openkals.local",
        "commit",
        "-m",
        "Seed explicit negative test product",
      ],
      { cwd },
    );
    artifacts = await createGitArtifactStore({ repoRoot: cwd });
    const ownedArtifacts = artifacts;
    cleanup.push({ name: "artifacts", run: () => ownedArtifacts.disposeFactory(factoryId) });
    const capture = await artifacts.capture({ cwd, revision: "station_maker-1", factoryId });
    record.capture = capture;
    // Canonical persisted capture retains the tree digest; ref-only legacy hydration
    // legitimately normalizes its digest to the commit object instead.
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory/module-captures.json"),
      JSON.stringify(
        { station_maker: capture, $productCapture: { stationId: "station_maker", ...capture } },
        null,
        2,
      ) + "\n",
    );
    assert.notEqual(getE2EDaemonPort(), "6767");
    record.port = getE2EDaemonPort();
    await client.fetchAgents({ subscribe: { subscriptionId: "native-reject-regression" } });
    agentHost = createOpenKalsAgentHost(createopenKalsApi(client));
    const ownedHost = agentHost;
    cleanup.push({
      name: "native-agents",
      async run() {
        const owned = await ownedHost.list({
          includeArchived: true,
          labels: { "openkals.factory.id": factoryId },
        });
        for (const agent of owned) {
          assert.ok(Object.values(agent.labels).includes(factoryId));
          await ownedHost.ref(agent.id).archive();
        }
      },
    });
    const native = createOpenKalsStationExecutor({
      host: agentHost,
      capabilities: loadProviderCapabilities(),
      health: createProviderHealthTracker({ cooldownMs: 1000 }),
      pool: [binding],
      factoryId,
      cwd,
      workspaceId: workspace.workspaceId,
      maxProviderAttempts: 1,
      modeIdFor: () => "bypassPermissions",
    });
    const intent = {
      revision: 1,
      originalGoal:
        "The primary heading must display NeverText-required-success at wide and compact widths.",
      outcomes: [
        {
          id: "working_app",
          statement: "The primary heading displays NeverText-required-success.",
          observableEvidence:
            "A real source-bound browser receipt shows the required text at both widths.",
        },
      ],
    };
    const request = {
      schemaVersion: 1,
      kind: "host_browser_request",
      scenarios: ["wide", "compact"].map((viewport) => ({
        id: `missing-success-${viewport}`,
        outcomeId: "working_app",
        title: `Required primary text ${viewport}`,
        viewport,
        steps: [
          {
            action: "expect_text",
            target: { by: "role", role: "heading", name: "Negative regression fixture" },
            contains: "NeverText-required-success",
          },
        ],
      })),
    };
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const bound = createBoundStationExecutor({
      factoryId,
      repoRoot: cwd,
      pack: pack.pack,
      packRoot: pack.root,
      artifacts,
      timeoutMs: 240_000,
      approvedIntent: { schemaVersion: 1, factoryId, digest: intentContractDigest(intent), intent },
      knowledge: {
        async generate() {
          throw new Error("This focused verification does not generate knowledge");
        },
        async list() {
          return [];
        },
        async read() {
          return { body: "" };
        },
      },
      inner: {
        async run(
          input: { goalScope: string; stationId: string; cwd: string },
          signal: AbortSignal,
        ) {
          if (input.goalScope === "app_checker_phase_1") {
            phase1Calls++;
            assert.equal(phase1Calls, 1);
            return {
              stationId: input.stationId,
              exitStatus: "completed",
              generation: 1,
              rawText: JSON.stringify({
                verdict: "needs_host_verification",
                blocking: [HOST_BROWSER_PHASE_1_BLOCKER],
                hostVerificationRequest: request,
              }),
            };
          }
          assert.equal(input.goalScope, "app_checker_phase_2");
          phase2Calls++;
          assert.equal(phase2Calls, 1);
          phase2Request = input;
          console.log("Real native Claude Phase2 started");
          return native.run(input, signal);
        },
        async steer() {
          throw new Error("The regression does not steer or force verdicts");
        },
        agentForStation(id: string) {
          return native.agentForStation(id);
        },
      },
      hostBrowserVerification: {
        parse: browserModule.parseHostBrowserVerificationRequest,
        load: browserModule.loadReusableHostBrowserVerification,
        validate: browserModule.validateHostBrowserVerificationEvidence,
        async run(input: unknown) {
          const received: HostResult = await browserModule.runHostBrowserVerification(input);
          hostResult = received;
          assert.equal(received.receipt.status, "failed");
          assert.equal(received.receipt.artifactUnchanged, true);
          assert.equal(received.receipt.appBaseline.status, "passed");
          assert.deepEqual(
            received.receipt.scenarios.map((s) => s.status),
            ["failed", "failed"],
          );
          assert.equal(
            await browserModule.validateHostBrowserVerificationEvidence(hostResult),
            true,
          );
          receiptBefore = await readFile(received.evidence.receipt.path);
          await save("failed-host-receipt.json", received.receipt);
          await cp(
            path.dirname(received.evidence.receipt.path),
            path.join(output, "host-evidence"),
            { recursive: true },
          );
          console.log("Real wide/compact Chrome failed receipt stored and bound");
          return hostResult;
        },
      },
    });
    deadline = setTimeout(() => controller.abort(), 300_000);
    const result = await bound.run(
      {
        stationId: "station_checker",
        skillId: "app-checker",
        provider: binding,
        providerPin: "required",
        prompt: "Loaded by bound executor",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
        authorIndependenceClass: "openai-codex",
        freshSession: true,
        goal: intent.originalGoal,
        instructions:
          "Review the approved outcome independently. Do not author or repair product files. Record the evidence-backed final verdict; do not tick an unmet product outcome.",
      },
      controller.signal,
    );
    await save("station-result.json", result);
    assert.ok(hostResult);
    assert.ok(phase2Request);
    assert.equal(result.exitStatus, "completed", result.rawText);
    const verdict = JSON.parse(result.rawText);
    assert.equal(verdict.verdict, "reject");
    assert.ok(verdict.blocking.length > 0);
    assert.equal(phase1Calls, 1);
    assert.equal(phase2Calls, 1);
    assert.equal(hostResult.receipt.captureDigest, capture.digest);
    assert.equal(sha(await readFile(hostResult.evidence.receipt.path)), sha(receiptBefore!));
    assert.equal(await browserModule.validateHostBrowserVerificationEvidence(hostResult), true);
    const policy = await applyAppMakerCheckerVerification({
      repoRoot: cwd,
      cwd: phase2Request.cwd,
      captureDigest: capture.digest,
      rawText: result.rawText,
    });
    assert.equal(JSON.parse(policy.rawText).verdict, "reject");
    const delivery = JSON.parse(
      await readFile(path.join(cwd, APP_MAKER_CHECKER_VERIFICATION_RELATIVE), "utf8"),
    );
    assert.equal(delivery.status, "failed");
    const agent = agentHost.ref(result.agentId);
    const finished = await agent.refresh();
    assert.equal(finished.status, "idle");
    assert.equal(finished.attentionReason, "finished");
    console.log("Actual SDK final result is completed REJECT; observing 30 seconds quiescence");
    const started = Date.now();
    while (Date.now() - started < 30_000) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const current = await agent.refresh();
      assert.equal(current.status, "idle");
      assert.equal(current.attentionReason, "finished");
    }
    const agentFiles = await readdir(path.join(home, "agents"), { recursive: true });
    const file = agentFiles.find(
      (name: string) => path.basename(name) === `${result.agentId}.json`,
    );
    assert.ok(file);
    const stored = JSON.parse(await readFile(path.join(home, "agents", file), "utf8"));
    const sessionId = stored.persistence?.sessionId;
    assert.match(sessionId, /^[a-f0-9-]{36}$/);
    const projectDir = path.join(
      process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"),
      "projects",
      phase2Request.cwd.replace(/[^a-zA-Z0-9]/g, "-"),
    );
    const rows: TranscriptRow[] = (
      await readFile(path.join(projectDir, `${sessionId}.jsonl`), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as TranscriptRow);
    const goalStates = rows
      .filter((r) => r.type === "attachment" && r.attachment?.type === "goal_status")
      .map((r) => ({
        timestamp: r.timestamp,
        met: r.attachment?.met,
        condition: r.attachment?.condition,
      }));
    const stopFeedback = rows
      .filter(
        (r) =>
          r.type === "user" &&
          typeof r.message?.content === "string" &&
          r.message.content.startsWith("Stop hook feedback:"),
      )
      .map((r) => ({ timestamp: r.timestamp, text: r.message?.content }));
    await save("scoped-native-goal-evidence.json", {
      agentId: result.agentId,
      sessionId,
      goalStates,
      stopFeedback,
    });
    assert.ok(goalStates.length > 0, "Real native goal must have been set");
    assert.ok(
      goalStates.some((g) => g.met === true),
      "Native goal must be met by the terminal review rejection",
    );
    assert.equal(
      stopFeedback.length,
      0,
      "Terminal rejection must not trigger a repeated Stop hook denial",
    );
    record.checks = [
      "real Chrome wide/compact negative evidence failed",
      "immutable stored receipt verified before and after",
      "production boundPhase2 + realClaude native goal completed",
      "terminal reject and failed delivery preserved",
      "30sec actualSDK-finished quiescence",
      "real native goal met; no Stop hook denial",
    ];
    record.agentId = result.agentId;
    record.sessionId = sessionId;
    record.receiptSha256 = sha(receiptBefore!);
    record.passed = true;
  } catch (error) {
    runError = error;
    record.error = String((error as Error).stack ?? error);
  } finally {
    if (deadline) clearTimeout(deadline);
    if (!record.passed) controller.abort();
    for (const task of cleanup.toReversed()) {
      try {
        await task.run();
      } catch (error) {
        cleanupErrors.push(new Error(task.name + ": " + String(error), { cause: error }));
      }
    }
    if (cleanupErrors.length > 0) {
      record.passed = false;
      record.cleanupErrors = cleanupErrors.map((error) => error.message);
    }
    if (previousHome === undefined) delete process.env.OPENKALS_HOME;
    else process.env.OPENKALS_HOME = previousHome;
    if (previousPluginDirectory === undefined) delete process.env.OPENKALS_PLUGIN_DIRECTORY;
    else process.env.OPENKALS_PLUGIN_DIRECTORY = previousPluginDirectory;
    await save("result.json", record);
    await testInfo.attach("native-phase2-reject", {
      path: path.join(output, "result.json"),
      contentType: "application/json",
    });
  }
  if (runError || cleanupErrors.length > 0)
    throw new AggregateError(
      [...(runError ? [runError] : []), ...cleanupErrors],
      "Regression or cleanup failed",
    );
});
