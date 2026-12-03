import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { experimental_createMCPClient } from "ai";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "vitest";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestopenKalsDaemon } from "../../test-utils/openkals-daemon.js";

const template = {
  name: "Review team",
  description: "Build and review",
  executionProfile: "app-maker-checker.v1",
  target: "existing_workspace",
  defaultModelChoice: { mode: "require", binding: "claude/haiku" },
  stations: [
    {
      id: "maker",
      name: "Maker",
      role: "maker",
      instructions: "Build it",
      authority: "write",
      binding: { kind: "general" },
      checks: [],
    },
    {
      id: "checker",
      name: "Checker",
      role: "checker",
      instructions: "Review it",
      authority: "verify",
      binding: { kind: "general" },
      checks: ["maker"],
    },
  ],
  dependencies: [{ from: "maker", to: "checker", condition: "success" }],
  layout: { maker: { column: 0, order: 0 }, checker: { column: 1, order: 0 } },
  limits: { maxConcurrentStations: 1, stationTimeoutMinutes: 30 },
};

test("agent tools require a real app-session confirmation before the fixed Factory save", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "squad-bridge-"));
  const pluginDir = path.join(directory, "plugin");
  const projectDir = path.join(directory, "project");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(pluginDir);
  await mkdir(projectDir);
  await writeFile(
    path.join(pluginDir, "openkals-plugin.json"),
    JSON.stringify({ id: "software-factory" }),
  );
  await writeFile(
    path.join(pluginDir, "index.ts"),
    `
import { defineRpc } from "@openkals/plugin"; import { z } from "zod";
const validation = defineRpc({ name: "factory.template.validate", input: z.object({ template: z.unknown() }).strict(), output: z.object({ ok: z.boolean(), message: z.null(), validation: z.object({ valid: z.boolean(), runnable: z.boolean(), issues: z.array(z.unknown()) }) }) });
const save = defineRpc({ name: "factory.template.save", input: z.object({ template: z.unknown() }).strict(), output: z.object({ ok: z.boolean(), message: z.null(), template: z.unknown() }) });
const list = defineRpc({ name: "test.saved", input: z.object({}).strict(), output: z.object({ templates: z.array(z.unknown()) }) });
export default function(plugin) { const templates = []; plugin.handle(validation, () => ({ ok: true, message: null, validation: { valid: true, runnable: true, issues: [] } })); plugin.handle(save, ({template}) => { const saved = { ...template, revision: 1 }; templates.push(saved); return { ok: true, message: null, template: saved }; }); plugin.handle(list, () => ({ templates })); return () => undefined; }
`,
  );
  const daemon = await createTestopenKalsDaemon();
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "1.2.95",
  });
  let mcp: Awaited<ReturnType<typeof experimental_createMCPClient>> | undefined;
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginDir);
    const workspace = await client.createWorkspace({
      source: { kind: "directory", path: projectDir },
    });
    if (!workspace.workspace) throw new Error("workspace creation failed");
    const agent = await client.createAgent({
      provider: "claude",
      model: "haiku",
      cwd: projectDir,
      workspaceId: workspace.workspace.id,
    });
    const source = await client.createAgent({
      provider: "claude",
      model: "haiku",
      cwd: projectDir,
      workspaceId: workspace.workspace.id,
      title: "Selected source",
    });
    await client.sendAgentMessage(source.id, "A bounded source idea.");
    await client.waitForFinish(source.id, 30_000);
    const sourceRow = daemon.daemon.agentManager
      .fetchTimeline(source.id, { direction: "tail", limit: 40 })
      .rows.find(
        (row) => row.item.type === "user_message" && row.item.text === "A bounded source idea.",
      );
    if (!sourceRow) throw new Error("Source message missing");
    const hostId = client.getLastServerInfoMessage()?.serverId;
    if (!hostId) throw new Error("Host ID missing");
    const citation = {
      hostId,
      agentId: source.id,
      workspaceId: workspace.workspace.id,
      title: "Selected source",
      sequenceStart: sourceRow.seq,
      sequenceEnd: sourceRow.seq,
      timestamp: sourceRow.timestamp,
      excerptSha256: createHash("sha256").update("A bounded source idea.").digest("hex"),
    };
    await expect(
      client.authorizeSquadHistory(agent.id, [{ ...citation, excerptSha256: "0".repeat(64) }]),
    ).rejects.toThrow("citation is invalid");
    await client.authorizeSquadHistory(agent.id, [citation], { selectionId: "older" });
    await client.authorizeSquadHistory(agent.id, [citation], { selectionId: "newer" });
    // A delayed cleanup from the older UI request must not revoke the newer selection.
    await client.authorizeSquadHistory(agent.id, [], { clearIfSelectionId: "older" });
    mcp = await experimental_createMCPClient({
      transport: new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${daemon.port}/mcp/agents?callerAgentId=${agent.id}`),
      ),
    });
    const proposal = await mcp.callTool({
      name: "propose_squad",
      args: { template, citations: { maker: [citation], checker: [citation] } },
    });
    expect(proposal.isError, JSON.stringify(proposal)).not.toBe(true);
    const result = proposal.structuredContent as { digest: string; phrase: string };
    expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(daemon.daemon.agentManager.getTimeline(agent.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "assistant_message",
          text: expect.stringContaining("Review it"),
        }),
      ]),
    );
    expect(
      (await mcp.callTool({ name: "confirm_squad_proposal", args: { digest: result.digest } }))
        .isError,
    ).toBe(true);
    await mcp.callTool({
      name: "send_agent_prompt",
      args: { agentId: agent.id, prompt: result.phrase, background: false, notifyOnFinish: false },
    });
    expect(
      (await mcp.callTool({ name: "confirm_squad_proposal", args: { digest: result.digest } }))
        .isError,
    ).toBe(true);
    expect(await client.invokePluginRpc("software-factory", "test.saved", {})).toEqual({
      templates: [],
    });
    await client.sendAgentMessage(agent.id, result.phrase);
    const confirmed = await mcp.callTool({
      name: "confirm_squad_proposal",
      args: { digest: result.digest },
    });
    expect(confirmed.isError).not.toBe(true);
    expect(await client.invokePluginRpc("software-factory", "test.saved", {})).toMatchObject({
      templates: [
        {
          name: "Review team",
          origin: { kind: "user" },
          projectScope: { projectId: workspace.workspace.projectId },
          roleCitations: { maker: [citation], checker: [citation] },
          stations: [{ name: "Maker" }, { name: "Checker" }],
        },
      ],
    });
    expect(daemon.daemon.agentManager.listAgents()).toHaveLength(2);
  } finally {
    await mcp?.close();
    await client.close();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
