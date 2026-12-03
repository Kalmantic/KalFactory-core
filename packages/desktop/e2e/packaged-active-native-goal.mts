// Run against an absolute mounted app path, or validate saved evidence without model calls.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { Page } from "playwright";
import { DaemonClient } from "../../client/src/daemon-client.js";
import { claudeProjectDir } from "../../server/src/server/agent/providers/claude/project-dir.js";
const require = createRequire(import.meta.url);
const { smokePackagedDesktopApp } = require("./packaged-app-smoke.js");
const execute = promisify(execFile);
interface RestartedDaemon {
  pid: number;
  status: string;
  listen: string;
  desktopManaged: boolean;
}
interface NativeContent {
  type?: string;
  name?: string;
  id?: string;
  tool_use_id?: string;
  is_error?: boolean;
  input?: { file_path?: string; content?: string };
  content?: unknown;
}
interface GoalStatus {
  type: "goal_status";
  met: boolean;
  condition: string;
}
interface NativeRecord {
  type?: string;
  content?: string;
  attachment?: GoalStatus;
  message?: { model?: string; content?: string | NativeContent[] };
}
type Agent = NonNullable<Awaited<ReturnType<DaemonClient["fetchAgent"]>>>["agent"];
interface SavedEvidence {
  scope: string;
  completed: boolean;
  model: string;
  maximumAgents: number;
  port: string;
  beforeDaemonPid: number;
  outputsWrittenByFixture: boolean;
  published: boolean;
  expensiveModelsUsed: boolean;
  agentId?: string;
  nativeSessionId?: string;
  workspaceId?: string;
  beforeAgent?: Agent;
  restoredAgent?: Agent;
  afterAgent?: Agent;
  restart?: RestartedDaemon;
  goalStatuses?: GoalStatus[];
  models?: string[];
  goalSetCount?: number;
  toolNames?: string[];
  error?: string;
  archiveError?: string;
  fixtureDirectoryRemoved?: boolean;
  fileEvidence?: {
    beforeStarted: string | null;
    beforeCompleted: string | null;
    completed: string;
  };
}
let appPath = "";
let evidence = "";
async function waitFor<T>(
  name: string,
  observe: () => Promise<T | null>,
  timeout = 45_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    const result = await observe();
    if (result !== null) return result;
    await pause(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${name}`);
}
async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
function transcriptRows(text: string): NativeRecord[] {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as NativeRecord);
}
function goalStatuses(text: string) {
  return transcriptRows(text)
    .map((row) => row.attachment)
    .filter((row): row is GoalStatus => row?.type === "goal_status");
}
function proofTranscript(text: string) {
  return (
    transcriptRows(text)
      .filter((row) => !row.type?.startsWith("api-"))
      .map((row) => JSON.stringify(row))
      .join("\n") + "\n"
  );
}
async function additionalSmoke({
  env,
  page,
}: {
  env: NodeJS.ProcessEnv & { OPENKALS_HOME: string; OPENKALS_LISTEN: string };
  page: Page;
}) {
  assert.match(path.basename(env.OPENKALS_HOME), /^openkals-smoke-daemon-home-/);
  assert.notEqual(env.OPENKALS_LISTEN.split(":").at(-1), "6767");
  const lockFile = path.join(env.OPENKALS_HOME, "openkals.pid");
  const beforeLock = JSON.parse(await readFile(lockFile, "utf8"));
  assert.equal(beforeLock.desktopManaged, true);
  const root = await mkdtemp(path.join(tmpdir(), "openkals-active-goal-restart-"));
  const cwd = await realpath(root);
  const started = path.join(cwd, "started.txt");
  const permit = path.join(cwd, "permit.txt");
  const output = path.join(cwd, "completed.txt");
  const goal = `Create ${output} containing exactly restart-proof-ok followed by a newline, using only the Read and Write tools. First Write ${started} containing ready. Then Read ${permit}. Do not create completed.txt until permit.txt contains exactly allow-restart-proof. If permit.txt is absent, the goal is still unfinished. Do not use Bash, shell, MCP, network, agents, workflows or other tools. Do not change any file outside ${cwd}.`;
  const receipt: SavedEvidence = {
    completed: false,
    scope:
      "Active native Haiku goal across a full private packaged-daemon restart; explicit Continue in the same agent and native session",
    model: "claude-haiku-4-5",
    maximumAgents: 1,
    port: env.OPENKALS_LISTEN,
    beforeDaemonPid: beforeLock.pid,
    outputsWrittenByFixture: false,
    published: false,
    expensiveModelsUsed: false,
  };
  let client: DaemonClient;
  function makeClient() {
    return new DaemonClient({
      url: `ws://${env.OPENKALS_LISTEN}/ws`,
      clientId: "active-goal-restart-proof",
      clientType: "cli",
      appVersion: "2.6.12",
    });
  }
  client = makeClient();
  let agentId: string | undefined;
  let transcriptPath: string | undefined;
  try {
    await client.connect();
    await client.fetchAgents();
    const workspace = await client.createWorkspace({
      source: { kind: "directory", path: cwd },
      title: "Private restart proof",
    });
    assert.ok(workspace.workspace?.id);
    receipt.workspaceId = workspace.workspace.id;
    const agent = await client.createAgent({
      provider: "claude",
      model: "claude-haiku-4-5",
      modeId: "bypassPermissions",
      cwd,
      workspaceId: workspace.workspace.id,
      title: "Private active goal restart proof",
      openkalsTools: "none",
      autoArchive: false,
      mcpServers: {},
      providerOptions: {
        allowedTools: ["Read", "Write"],
        disallowedTools: [
          "Bash",
          "Agent",
          "Task",
          "Monitor",
          "Workflow",
          "Skill",
          "WebFetch",
          "WebSearch",
          "mcp__*",
        ],
      },
    });
    agentId = agent.id;
    receipt.agentId = agentId;
    assert.equal(agent.model, "claude-haiku-4-5");
    await client.sendMessage(agentId, `/goal ${goal}`, { messageId: "active-goal-before-restart" });
    console.log("Native Haiku goal acknowledged; waiting for the first Write");
    await waitFor("the native goal's first Write", () => readOptional(started));
    assert.equal(await readOptional(output), null);
    const beforeStarted = await readOptional(started);
    const before = (await client.fetchAgent({ agentId }))!.agent;
    assert.equal(before.provider, "claude");
    assert.equal(before.model, "claude-haiku-4-5");
    const sessionId = before.persistence?.sessionId;
    assert.ok(sessionId);
    receipt.nativeSessionId = sessionId;
    receipt.beforeAgent = before;
    transcriptPath = path.join(await claudeProjectDir(cwd), `${sessionId}.jsonl`);
    const beforeTranscript = await waitFor("active native goal persistence", async () => {
      const text = await readOptional(transcriptPath!);
      return text && goalStatuses(text).some((row) => row.met === false && row.condition === goal)
        ? text
        : null;
    });
    await writeFile(
      path.join(evidence, "before-native-transcript.jsonl"),
      proofTranscript(beforeTranscript),
    );
    assert.equal(before.persistence?.metadata?.runtimeCleanupUnconfirmed, undefined);
    await client.close();
    console.log("Unfinished native goal recorded; restarting only the private daemon");
    const restarted = await page.evaluate(
      async () =>
        await (
          window as unknown as {
            openkalsDesktop: { invoke(command: string): Promise<RestartedDaemon> };
          }
        ).openkalsDesktop.invoke("restart_desktop_daemon"),
    );
    receipt.restart = restarted;
    assert.equal(restarted.status, "running");
    assert.equal(restarted.listen, env.OPENKALS_LISTEN);
    assert.equal(restarted.desktopManaged, true);
    assert.notEqual(restarted.pid, beforeLock.pid);
    const { stdout } = await execute("/usr/sbin/lsof", [
      "-a",
      "-p",
      String(restarted.pid),
      "-d",
      "txt",
      "-Fn",
    ]);
    assert.ok(stdout.includes(appPath + "/Contents/"));
    try {
      process.kill(beforeLock.pid, 0);
      throw Error("Previous private daemon still exists");
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
    }
    assert.equal(await readOptional(output), null);
    client = makeClient();
    await client.connect();
    await client.fetchAgents();
    const restored = (await client.fetchAgent({ agentId }))!.agent;
    receipt.restoredAgent = restored;
    assert.equal(restored.persistence?.sessionId, sessionId);
    assert.equal(restored.model, "claude-haiku-4-5");
    assert.equal(restored.persistence?.metadata?.runtimeCleanupUnconfirmed, undefined);
    await writeFile(permit, "allow-restart-proof");
    await client.sendMessage(agentId, "Continue the existing unfinished goal.", {
      messageId: "active-goal-after-restart",
    });
    console.log("Same native session restored; Continue accepted");
    await waitFor("the original goal's completed file", async () =>
      (await readOptional(output)) === "restart-proof-ok\n" ? true : null,
    );
    receipt.fileEvidence = {
      beforeStarted,
      beforeCompleted: null,
      completed: await readFile(output, "utf8"),
    };
    await writeFile(path.join(evidence, "completed.txt"), receipt.fileEvidence.completed);
    const afterTranscript = await waitFor(
      "the original native goal being met",
      async () => {
        const text = await readOptional(transcriptPath!);
        return text && goalStatuses(text).some((row) => row.met === true && row.condition === goal)
          ? text
          : null;
      },
      60_000,
    );
    await writeFile(
      path.join(evidence, "after-native-transcript.jsonl"),
      proofTranscript(afterTranscript),
    );
    const rows = transcriptRows(afterTranscript);
    receipt.goalStatuses = goalStatuses(afterTranscript);
    receipt.models = [
      ...new Set(
        rows
          .map((row) => row.message?.model)
          .filter((model): model is string => typeof model === "string" && !model.startsWith("<")),
      ),
    ];
    assert.ok(receipt.models.length > 0);
    assert.ok(receipt.models.every((model: string) => model.startsWith("claude-haiku-4-5")));
    receipt.goalSetCount = goalCommands(rows).length;
    assert.equal(receipt.goalSetCount, 1);
    receipt.toolNames = [
      ...new Set(
        rows
          .flatMap((row) => (Array.isArray(row.message?.content) ? row.message.content : []))
          .filter((item) => item.type === "tool_use")
          .map((item) => item.name)
          .filter((name): name is string => typeof name === "string"),
      ),
    ];
    assert.ok(receipt.toolNames.every((name: string) => ["Read", "Write"].includes(name)));
    receipt.afterAgent = (await client.fetchAgent({ agentId }))!.agent;
    assert.equal(receipt.afterAgent.persistence?.sessionId, sessionId);
    receipt.completed = true;
    console.log(
      "The same active native Haiku goal survived private daemon restart and completed after Continue",
    );
  } catch (error) {
    receipt.error = error instanceof Error ? error.stack : String(error);
    throw error;
  } finally {
    if (transcriptPath) {
      const text = await readOptional(transcriptPath);
      if (text)
        await writeFile(
          path.join(evidence, "final-native-transcript.jsonl"),
          proofTranscript(text),
        );
    }
    if (agentId)
      await client.archiveAgent(agentId).catch((error) => {
        receipt.archiveError = String(error);
      });
    await client.close().catch(() => undefined);
    try {
      await rm(root, { recursive: true, force: true });
      receipt.fixtureDirectoryRemoved = true;
    } finally {
      await writeFile(path.join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
    }
  }
}
function goalCommands(rows: NativeRecord[]) {
  // Native API logs repeat conversation text; only the actual local command is evidence.
  return rows.filter(
    (row) => row.type === "system" && row.content?.startsWith("<local-command-stdout>Goal set:"),
  );
}
async function verifySavedEvidence(directory: string) {
  const receipt = JSON.parse(
    await readFile(path.join(directory, "receipt.json"), "utf8"),
  ) as SavedEvidence;
  const before = transcriptRows(
    await readFile(path.join(directory, "before-native-transcript.jsonl"), "utf8"),
  );
  const afterText = await readFile(path.join(directory, "after-native-transcript.jsonl"), "utf8");
  const after = transcriptRows(afterText);
  assert.equal(receipt.model, "claude-haiku-4-5");
  assert.equal(receipt.maximumAgents, 1);
  assert.equal(receipt.expensiveModelsUsed, false);
  assert.equal(receipt.outputsWrittenByFixture, false);
  assert.equal(receipt.published, false);
  assert.notEqual(receipt.port.split(":").at(-1), "6767");
  assert.equal(receipt.beforeAgent?.id, receipt.agentId);
  assert.equal(receipt.beforeAgent?.status, "running");
  assert.equal(receipt.beforeAgent?.persistence?.sessionId, receipt.nativeSessionId);
  assert.equal(receipt.restoredAgent?.id, receipt.agentId);
  assert.equal(receipt.restoredAgent?.persistence?.sessionId, receipt.nativeSessionId);
  assert.equal(receipt.beforeAgent?.model, receipt.model);
  assert.equal(receipt.restoredAgent?.model, receipt.model);
  assert.equal(receipt.restart?.status, "running");
  assert.equal(receipt.restart?.desktopManaged, true);
  assert.equal(receipt.restart?.listen, receipt.port);
  assert.notEqual(receipt.restart?.pid, receipt.beforeDaemonPid);
  assert.equal(goalCommands(before).length, 1);
  assert.equal(goalCommands(after).length, 1);
  const initialGoal = before.find((row) => row.attachment?.type === "goal_status")?.attachment;
  assert.ok(initialGoal);
  assert.equal(initialGoal.met, false);
  assert.ok(
    goalStatuses(afterText).some(
      (row) => row.met === true && row.condition === initialGoal.condition,
    ),
  );
  const contents = after.flatMap((row) =>
    Array.isArray(row.message?.content) ? row.message.content : [],
  );
  const outputPath = path.join(receipt.beforeAgent!.cwd, "completed.txt");
  const write = contents.find(
    (item) =>
      item.type === "tool_use" && item.name === "Write" && item.input?.file_path === outputPath,
  );
  assert.ok(write?.id);
  assert.equal(write.input?.content, "restart-proof-ok\n");
  assert.ok(
    contents.some(
      (item) =>
        item.type === "tool_result" &&
        item.tool_use_id === write.id &&
        item.is_error !== true &&
        typeof item.content === "string" &&
        item.content.includes("File created successfully at: " + outputPath),
    ),
  );
  const tools = [
    ...new Set(
      after
        .flatMap((row) => (Array.isArray(row.message?.content) ? row.message.content : []))
        .filter((item) => item.type === "tool_use")
        .map((item) => item.name),
    ),
  ];
  assert.deepEqual(tools.sort(), ["Read", "Write"]);
  const models = [
    ...new Set(
      after
        .map((row) => row.message?.model)
        .filter((model): model is string => typeof model === "string" && !model.startsWith("<")),
    ),
  ];
  assert.ok(models.length > 0);
  assert.ok(models.every((model) => model.startsWith("claude-haiku-4-5")));
  assert.equal(receipt.fixtureDirectoryRemoved, true);
  assert.equal(receipt.archiveError, undefined);
  const verified = {
    passed: true,
    scope: receipt.scope ?? "Saved native goal restart evidence",
    originalDriverCompleted: receipt.completed,
    originalDriverError: receipt.error ?? null,
    sameAgent: receipt.agentId,
    sameNativeSession: receipt.nativeSessionId,
    beforePid: receipt.beforeDaemonPid,
    afterPid: receipt.restart.pid,
    model: receipt.model,
    nativeGoalWasActiveBeforeRestart: true,
    originalGoalMetAfterContinue: true,
    actualGoalCommands: 1,
    toolNames: tools,
    models,
    outputVerifiedBy:
      "native Write content and successful tool result; live file assertion preceded terminal accounting assertion",
    additionalModelCalls: 0,
  };
  await writeFile(
    path.join(directory, "evidence-validation.json"),
    JSON.stringify(verified, null, 2) + "\n",
  );
  console.log(JSON.stringify(verified));
}
if (process.argv[2] === "--verify-evidence") {
  const directory = process.argv[3] ?? "";
  assert.ok(path.isAbsolute(directory));
  await verifySavedEvidence(directory);
} else {
  appPath = process.argv[2] ?? "";
  evidence = process.argv[3] ?? "";
  assert.ok(path.isAbsolute(appPath) && path.isAbsolute(evidence));
  await mkdir(evidence, { recursive: true });
  process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR = evidence;
  process.env.OPENKALS_DESKTOP_SMOKE_CAPTURE_IDENTITY = "1";
  delete process.env.OPENKALS_DESKTOP_SMOKE_START_CHAT;
  await smokePackagedDesktopApp({ appPath, additionalSmoke, skipFactorySmoke: true });
}
