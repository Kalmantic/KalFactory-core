import { access } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PLUGIN_ID,
  expectVerifiedOpenCodeDelivery,
  factoryReachedTerminal,
  invokeFactoryRpc,
  launchCatalogSimpleApp,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  requireOk,
  snapshotFactory,
  waitForFactorySnapshot,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 90 * 60 * 1000;

test.describe("Software Factory Output preview", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Start, stop, and restart the proven app from Output without resuming Factory", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f09-preview-" });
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
        requestPrefix: `f09-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "focus-list-preview",
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      const factory = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };

      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      const delivered = await waitForFactorySnapshot(
        client,
        factory,
        factoryReachedTerminal,
        70 * 60 * 1000,
        "Factory did not finish before Output",
        page,
      );
      await expectVerifiedOpenCodeDelivery(delivered, launched.cwd);

      await page.getByRole("tab", { name: "Output", exact: true }).click();
      const started = requireOk(
        await invokeFactoryRpc(client, "factory.run", factory),
        "factory.run",
      );
      expect(started.snapshot?.status).toBe("verified");
      expect(started.snapshot?.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      await expect(page.getByRole("button", { name: "Stop app", exact: true })).toBeVisible({
        timeout: 60_000,
      });
      await page.screenshot({
        path: testInfo.outputPath("factory-f09-started.png"),
        fullPage: true,
      });

      await page.getByRole("button", { name: "Stop app", exact: true }).click();
      const stopped = await waitForFactorySnapshot(
        client,
        factory,
        (snapshot) => snapshot.status === "verified" && snapshot.previewUrl == null,
        60_000,
        "Output did not stop the app",
        page,
      );
      expect(stopped.status).toBe("verified");
      await expect(page.getByRole("button", { name: "Start this app", exact: true })).toBeVisible({
        timeout: 60_000,
      });

      await page.getByRole("button", { name: "Start this app", exact: true }).click();
      const restarted = await waitForFactorySnapshot(
        client,
        factory,
        (snapshot) =>
          snapshot.status === "verified" && Boolean(snapshot.previewUrl?.startsWith("http://")),
        60_000,
        "Output did not restart the app",
        page,
      );
      expect(restarted.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect((await snapshotFactory(client, factory)).status).toBe("verified");
      await page.screenshot({
        path: testInfo.outputPath("factory-f09-restarted.png"),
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
