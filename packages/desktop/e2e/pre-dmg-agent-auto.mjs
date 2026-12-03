import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import pino from "pino";
import { tmpdir } from "node:os";
import { createTestopenKalsDaemon } from "../../server/src/server/test-utils/openkals-daemon.ts";
import { DaemonClient } from "../../server/src/server/test-utils/daemon-client.ts";
import { CodexAppServerAgentClient } from "../../server/src/server/agent/providers/codex-app-server-agent.ts";
import { ClaudeAgentClient } from "../../server/src/server/agent/providers/claude/agent.ts";

const evidence =
  process.env.OPENKALS_PRE_DMG_EVIDENCE_DIR ??
  (await mkdtemp(path.join(tmpdir(), "software-factory-pre-dmg-evidence-")));
await mkdir(evidence, { recursive: true });
const root = await mkdtemp(path.join(tmpdir(), "software-factory-auto-live-"));
const logger = pino({ level: "silent" });
const choice = process.env.OPENKALS_PRE_DMG_AGENT_CASE ?? "luna-auto";
assert(
  ["luna-auto", "haiku-edits"].includes(choice),
  "Only the pinned cheap test cases are permitted",
);
const claude = choice === "haiku-edits";
const report = {
  root,
  phase: "agent",
  model: claude ? "claude-haiku-4-5" : "gpt-6-luna",
  mode: claude ? "acceptEdits" : "auto",
  maximumTasks: 1,
  maximumRuntimeSeconds: 90,
  expensiveModelsAllowed: false,
  production6767Touched: false,
  passed: false,
  permissions: [],
  error: null,
};
const provider = claude
  ? new ClaudeAgentClient({
      logger,
      runtimeSettings: {
        command: { mode: "append", args: ["--max-budget-usd", "0.12", "--max-turns", "4"] },
        env: { CLAUDE_CODE_SUBAGENT_MODEL: "claude-haiku-4-5" },
      },
    })
  : new CodexAppServerAgentClient(logger);
const daemon = await createTestopenKalsDaemon({
  desktopManaged: true,
  mcpEnabled: false,
  cleanup: false,
  openkalsHomeRoot: path.join(root, "daemon"),
  agentClients: { [claude ? "claude" : "codex"]: provider },
  providerOverrides: Object.fromEntries(
    ["claude", "codex", "pi", "opencode", "omp", "copilot", "agy"].map((id) => [
      id,
      { enabled: id === (claude ? "claude" : "codex") },
    ]),
  ),
});
assert.notEqual(daemon.port, 6767);
const client = new DaemonClient({
  url: `ws://127.0.0.1:${daemon.port}/ws`,
  clientId: "auto-live",
  reconnect: { enabled: false },
});
try {
  await client.connect();
  assert.equal((await client.getSteering()).access.status, "owner");
  await client.fetchAgents({ subscribe: { subscriptionId: "auto-live" } });
  client.on((event) => {
    if (event.type === "agent_permission_request")
      report.permissions.push({ agentId: event.agentId, name: event.request.name });
  });
  const cwd = path.join(root, "agent");
  await mkdir(cwd);
  const agent = await client.createAgent({
    provider: claude ? "claude" : "codex",
    model: report.model,
    ...(claude ? {} : { thinkingOptionId: "low" }),
    modeId: report.mode,
    cwd,
    title: "Pre-DMG Auto smoke",
    openkalsTools: "none",
    initialPrompt:
      "Create a file named proof.txt containing exactly auto-mode-ok followed by a newline. Use one Write tool call, do no other work and do not delegate. Then reply DONE.",
    systemPrompt:
      "You are running a tiny isolated regression. Only modify proof.txt in the current directory. Never start other agents.",
  });
  report.agentId = agent.id;
  let completed = false;
  const until = Date.now() + 90000;
  while (Date.now() < until) {
    const current = (await client.fetchAgent({ agentId: agent.id })).agent;
    report.lastState = {
      status: current.status,
      model: current.model,
      modeId: current.currentModeId,
      error: current.lastError,
    };
    if (current.status === "error") throw Error(current.lastError || "Agent failed");
    let proof = null;
    try {
      proof = await readFile(path.join(cwd, "proof.txt"), "utf8");
    } catch {}
    if (proof !== null && current.status === "idle") {
      assert.equal(proof, "auto-mode-ok\n");
      assert.equal(current.currentModeId, report.mode);
      assert.equal(current.model, report.model);
      completed = true;
      break;
    }
    await pause(250);
  }
  assert(completed, "Luna Auto agent did not finish within 90 seconds");
  assert.equal(report.permissions.length, 0, "Auto turn required manual permission");
  report.passed = true;
  console.log(
    `Live ${report.model} ${report.mode} agent created its file without manual permission. Evidence: ${evidence}`,
  );
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await client.close();
  await daemon.close();
  await writeFile(
    path.join(evidence, `agent-${choice}.json`),
    JSON.stringify(report, null, 2) + "\n",
  );
}
