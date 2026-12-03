import path from "node:path";
import { expect, test } from "../support/fixtures";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import { composerLocator } from "../support/helpers/composer";

function sessionMessage(raw: string | Buffer): Record<string, unknown> | null {
  try {
    const envelope = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as {
      type?: unknown;
      message?: unknown;
    };
    return envelope.type === "session" && envelope.message && typeof envelope.message === "object"
      ? (envelope.message as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

test("squad history reads only explicitly selected sessions and only after the user opens the picker", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const pluginRoot = path.resolve(process.cwd(), "../../..", "Software-Factory-Plugins");
  const workspace = await seedWorkspace({ repoPrefix: "factory-squad-history-" });
  const installClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const calls: Array<{ type: string; method?: string; input?: unknown; agentId?: string }> = [];
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => {
      const message = sessionMessage(raw);
      if (message) {
        const request = message as {
          type?: string;
          method?: string;
          input?: unknown;
          agentId?: string;
        };
        if (
          request.type === "fetch_agent_history_request" ||
          request.type === "fetch_agent_timeline_request" ||
          request.type === "plugin.rpc.invoke.request"
        ) {
          calls.push({
            type: request.type,
            method: request.method,
            input: request.input,
            agentId: request.agentId,
          });
        }
      }
      server.send(raw);
    });
    server.onMessage((raw) => ws.send(raw));
  });

  try {
    const source = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "History source alpha",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Source response." },
      initialPrompt: "Distinctive source excerpt: build a calendar importer.",
    });
    await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "History source beta",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Another response." },
      initialPrompt: "Unselected source excerpt: build a reporting dashboard.",
    });
    const target = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Squad proposal chat",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Current response." },
      initialPrompt: "Current project chat.",
    });

    const beforeAgents = (await workspace.client.fetchAgents()).entries.map(
      ({ agent }) => agent.id,
    );
    await installClient.patchDaemonConfig({ pluginsEnabled: true });
    await installClient.installDirectoryPlugin(path.resolve(pluginRoot), "software-factory");
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.reload();
    await waitForSidebarHydration(page);
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: target.id });
    await expect(page.getByTestId("message-input-root").filter({ visible: true })).toBeVisible();
    calls.length = 0;

    const historyItem = page.getByTestId("message-input-attachment-menu-item-squad-history");
    await expect(historyItem).toHaveCount(0);
    // Nothing in the history feature should enumerate or read sessions until its explicit action.
    expect(calls.filter(({ type }) => type === "fetch_agent_history_request")).toEqual([]);
    expect(calls.filter(({ type }) => type === "plugin.rpc.invoke.request")).toEqual([]);

    await page.getByTestId("message-input-attach-button").click();
    await expect(historyItem).toBeVisible();
    expect(calls.filter(({ type }) => type === "plugin.rpc.invoke.request")).toEqual([]);

    await historyItem.click();
    const sheet = page.getByTestId("squad-history-sheet");
    await expect(sheet).toBeVisible();
    await expect
      .poll(() => calls.filter(({ type }) => type === "fetch_agent_history_request").length)
      .toBe(1);
    await expect(page.getByTestId("squad-history-use")).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: "History source alpha" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "History source beta" })).toBeVisible();
    expect(calls.filter(({ type }) => type === "plugin.rpc.invoke.request")).toEqual([]);

    await page.getByRole("checkbox", { name: "History source alpha" }).click();
    await page.getByTestId("squad-history-use").click();
    await expect(sheet).toBeHidden();
    const read = calls.filter(({ method }) => method === "factory.squad.history.read");
    expect(read).toHaveLength(1);
    expect(read[0]?.input).toMatchObject({
      workspaceId: workspace.workspaceId,
      selected: [{ agentId: source.id, workspaceId: workspace.workspaceId }],
    });

    // Let the sheet close and its effects settle; successful use must not cancel
    // the authorization needed by the drafted proposal.
    await page.waitForTimeout(500);
    const authorizations = calls.filter(
      ({ method }) => method === "factory.squad.history.authorize",
    );
    expect(authorizations).toHaveLength(1);
    expect(authorizations[0]?.input).toMatchObject({
      agentId: target.id,
      selectionId: expect.any(String),
    });
    expect(
      (authorizations[0]?.input as Record<string, unknown> | undefined)?.clearIfSelectionId,
    ).toBeUndefined();
    const draft = await composerLocator(page).filter({ visible: true }).first().inputValue();
    expect(draft).toContain("Distinctive source excerpt: build a calendar importer.");
    expect(draft).toContain(source.id);
    expect(draft).toContain("citations[station.id]");
    expect(draft).not.toContain("Unselected source excerpt: build a reporting dashboard.");
    // The plugin host's `timeline.refetch` call is not on this app WebSocket. The
    // selected-only RPC payload is the browser-observable read boundary; the
    // plugin service unit test asserts exactly one underlying read for this ID.
    expect(
      calls.filter(({ method }) =>
        [
          "factory.template.save",
          "factory.prepare",
          "factory.start",
          "factory.squad.propose",
        ].includes(method ?? ""),
      ),
    ).toEqual([]);
    expect((await workspace.client.fetchAgents()).entries.map(({ agent }) => agent.id)).toEqual(
      beforeAgents,
    );
  } finally {
    await installClient.close().catch(() => undefined);
    await workspace.cleanup();
  }
});

test("an abandoned history selection cannot insert into a different chat", async ({ page }) => {
  test.setTimeout(120_000);
  const pluginRoot = path.resolve(process.cwd(), "../../..", "Software-Factory-Plugins");
  const workspace = await seedWorkspace({ repoPrefix: "factory-squad-history-stale-" });
  const installClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  let resolveReadSeen!: () => void;
  const readSeen = new Promise<void>((resolve) => {
    resolveReadSeen = resolve;
  });
  let releaseReadResponse!: () => void;
  const heldResponse = new Promise<void>((resolve) => {
    releaseReadResponse = resolve;
  });
  let readRequestId: string | null = null;
  let releaseResponseSeen!: () => void;
  const responseForwarded = new Promise<void>((resolve) => {
    releaseResponseSeen = resolve;
  });
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    server.onMessage(async (raw) => {
      const message = sessionMessage(raw);
      const payload = message?.payload as Record<string, unknown> | undefined;
      if (message?.type === "plugin.rpc.invoke.response" && payload?.requestId === readRequestId) {
        resolveReadSeen();
        await heldResponse;
        releaseResponseSeen();
      }
      ws.send(raw);
    });
    ws.onMessage((raw) => {
      const message = sessionMessage(raw);
      if (
        message?.type === "plugin.rpc.invoke.request" &&
        message.method === "factory.squad.history.read" &&
        typeof message.requestId === "string"
      ) {
        readRequestId = message.requestId;
      }
      server.send(raw);
    });
  });

  try {
    await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Delayed source",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Source response." },
      initialPrompt: "Only this delayed source should be selected.",
    });
    const originalChat = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Original chat",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Chat response." },
      initialPrompt: "Original chat.",
    });
    const otherChat = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Other chat",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Other response." },
    });
    await installClient.patchDaemonConfig({ pluginsEnabled: true });
    if (
      !(await (installClient as unknown as DaemonClient).listPlugins()).some(
        (plugin) => plugin.id === "software-factory",
      )
    ) {
      await installClient.installDirectoryPlugin(path.resolve(pluginRoot), "software-factory");
    }
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.reload();
    await waitForSidebarHydration(page);
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: originalChat.id });

    await page.getByTestId("message-input-attach-button").click();
    await page.getByTestId("message-input-attachment-menu-item-squad-history").click();
    await expect(page.getByRole("checkbox", { name: "Delayed source" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Delayed source" }).click();
    await page.getByTestId("squad-history-use").click();
    await readSeen;

    const sheet = page.getByTestId("squad-history-sheet");
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: otherChat.id });
    const input = composerLocator(page).filter({ visible: true }).first();
    await expect(input).toBeVisible();
    releaseReadResponse();
    await responseForwarded;
    await expect(input).toHaveValue("");
    await expect(input).not.toHaveValue(/Only this delayed source should be selected/);
    await expect(page.getByTestId("squad-history-sheet")).toBeHidden();
  } finally {
    releaseReadResponse?.();
    await installClient.close().catch(() => undefined);
    await workspace.cleanup();
  }
});

test("an abandoned authorization clears only its own selection after changing chats", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const pluginRoot = path.resolve(process.cwd(), "../../..", "Software-Factory-Plugins");
  const workspace = await seedWorkspace({ repoPrefix: "factory-squad-history-stale-" });
  const installClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  let resolveReadSeen!: () => void;
  const readSeen = new Promise<void>((resolve) => {
    resolveReadSeen = resolve;
  });
  let releaseReadResponse!: () => void;
  const heldResponse = new Promise<void>((resolve) => {
    releaseReadResponse = resolve;
  });
  let readRequestId: string | null = null;
  const authorizationInputs: Array<Record<string, unknown>> = [];
  let releaseResponseSeen!: () => void;
  const responseForwarded = new Promise<void>((resolve) => {
    releaseResponseSeen = resolve;
  });
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    server.onMessage(async (raw) => {
      const message = sessionMessage(raw);
      const payload = message?.payload as Record<string, unknown> | undefined;
      if (message?.type === "plugin.rpc.invoke.response" && payload?.requestId === readRequestId) {
        resolveReadSeen();
        await heldResponse;
        releaseResponseSeen();
      }
      ws.send(raw);
    });
    ws.onMessage((raw) => {
      const message = sessionMessage(raw);
      if (
        message?.type === "plugin.rpc.invoke.request" &&
        message.method === "factory.squad.history.authorize"
      ) {
        const input = message.input as Record<string, unknown>;
        authorizationInputs.push(input);
        if (typeof input.selectionId === "string" && typeof message.requestId === "string") {
          readRequestId = message.requestId;
        }
      }
      server.send(raw);
    });
  });

  try {
    await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Delayed source",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Source response." },
      initialPrompt: "Only this delayed source should be selected.",
    });
    const originalChat = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Original chat",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Chat response." },
      initialPrompt: "Original chat.",
    });
    const otherChat = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Other chat",
      model: "one-minute-stream",
      modeId: "load-test",
      featureValues: { mockAssistantResponse: "Other response." },
    });
    await installClient.patchDaemonConfig({ pluginsEnabled: true });
    if (
      !(await (installClient as unknown as DaemonClient).listPlugins()).some(
        (plugin) => plugin.id === "software-factory",
      )
    ) {
      await installClient.installDirectoryPlugin(path.resolve(pluginRoot), "software-factory");
    }
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.reload();
    await waitForSidebarHydration(page);
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: originalChat.id });

    await page.getByTestId("message-input-attach-button").click();
    await page.getByTestId("message-input-attachment-menu-item-squad-history").click();
    await expect(page.getByRole("checkbox", { name: "Delayed source" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Delayed source" }).click();
    await page.getByTestId("squad-history-use").click();
    await readSeen;

    const sheet = page.getByTestId("squad-history-sheet");
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: otherChat.id });
    const input = composerLocator(page).filter({ visible: true }).first();
    await expect(input).toBeVisible();
    releaseReadResponse();
    await responseForwarded;
    await expect(input).toHaveValue("");
    await expect(input).not.toHaveValue(/Only this delayed source should be selected/);
    await expect(page.getByTestId("squad-history-sheet")).toBeHidden();
    const first = authorizationInputs.find((entry) => typeof entry.selectionId === "string");
    expect(first?.agentId).toBe(originalChat.id);
    await expect
      .poll(() =>
        authorizationInputs.some(
          (entry) =>
            entry.agentId === originalChat.id && entry.clearIfSelectionId === first?.selectionId,
        ),
      )
      .toBe(true);
  } finally {
    releaseReadResponse?.();
    await installClient.close().catch(() => undefined);
    await workspace.cleanup();
  }
});
