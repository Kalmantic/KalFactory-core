import { stat } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PLUGIN_ID,
  exists,
  expectVerifiedOpenCodeDelivery,
  factoryReachedTerminal,
  invokeFactoryRpc,
  launchCatalogSimpleApp,
  makerCompletedBeforeChecker,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  snapshotFactory,
  taskByRole,
  waitForFactorySnapshot,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 90 * 60 * 1000;

test.describe("Software Factory Stop and Restart", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Stop after Maker, reopen, reject a stale Restart, then finish Checker without a second Maker", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await stat(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f03-stop-restart-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    let factoryProjectId: string | null = null;

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      await pinOpenCodeClaudeSlots(client);
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `f03-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      const factory = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };

      const beforeStop = await waitForFactorySnapshot(
        client,
        factory,
        makerCompletedBeforeChecker,
        25 * 60 * 1000,
        "Maker did not complete before Checker",
        page,
      );
      expect(taskByRole(beforeStop, "implementation")?.provider?.startsWith("opencode/")).toBe(
        true,
      );
      expect(taskByRole(beforeStop, "checking")?.status).not.toBe("completed");
      expect(
        (await exists(path.join(launched.cwd, "server.mjs"))) ||
          (await exists(path.join(launched.cwd, "server.js"))),
      ).toBe(true);

      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      await page.getByRole("button", { name: "Stop Factory", exact: true }).click();
      await expect(
        page.getByText("Factory stopped · Restart to continue", { exact: true }),
      ).toBeVisible({ timeout: 120_000 });
      await page.screenshot({
        path: testInfo.outputPath("factory-f03-stopped.png"),
        fullPage: true,
      });

      const archived = await snapshotFactory(client, factory);
      expect(archived.status).toBe("archived");
      expect(archived.pendingDecision?.id).toBe("archived_restart");
      expect(taskByRole(archived, "implementation")?.status).toBe("completed");
      expect(taskByRole(archived, "checking")?.status).not.toBe("completed");

      const stale = await invokeFactoryRpc(client, "factory.command", {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
        command: {
          id: `stale-restart-${launched.factoryId}`,
          expectedRevision: archived.revision - 1,
          kind: "accept_plan",
        },
      });
      expect(stale).toMatchObject({ ok: false, code: "stale_revision" });
      expect(stale.message).toMatch(/expected revision|Refresh before continuing/);
      expect(taskByRole(await snapshotFactory(client, factory), "implementation")?.status).toBe(
        "completed",
      );

      await page.getByRole("button", { name: "Restart", exact: true }).click();
      await expect(
        page.getByText("Factory stopped · Restart to continue", { exact: true }),
      ).toHaveCount(0, { timeout: 60_000 });

      const delivered = await waitForFactorySnapshot(
        client,
        factory,
        factoryReachedTerminal,
        55 * 60 * 1000,
        "Factory did not finish after Restart",
        page,
      );
      await expectVerifiedOpenCodeDelivery(delivered, launched.cwd);
      await page.screenshot({
        path: testInfo.outputPath("factory-f03-verified.png"),
        fullPage: true,
      });
    } finally {
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });
});
