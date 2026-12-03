import { access } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PLUGIN_ID,
  exists,
  launchCatalogSimpleApp,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinCodexClaudeSlots,
  snapshotFactory,
  taskByRole,
  waitForFactorySnapshot,
  waitForVerifiedFactoryAfterQuotaWalk,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 90 * 60 * 1000;

test.describe("Software Factory Codex smoke", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Codex Maker starts and an independent Claude Checker finishes verified", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-codex-smoke-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    let factoryProjectId: string | null = null;

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
      });
      await client.installDirectoryPlugin(pluginRoot);
      await pinCodexClaudeSlots(client);
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `codex-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "codex-health",
        shortGoal: "Build a tested focus-list app. Stay local. Do not deploy.",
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

      const making = await waitForFactorySnapshot(
        client,
        factory,
        (snapshot) => {
          const maker = taskByRole(snapshot, "implementation");
          return (
            snapshot.status === "running" &&
            Boolean(maker?.provider?.startsWith("codex/")) &&
            (maker?.status === "started" ||
              maker?.status === "running" ||
              maker?.status === "starting")
          );
        },
        20 * 60 * 1000,
        "Codex Maker did not start",
        page,
      );
      expect(taskByRole(making, "implementation")?.provider?.startsWith("codex/")).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath("factory-codex-maker-started.png"),
        fullPage: true,
      });

      const finished = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        factory,
        80 * 60 * 1000,
        "Codex Factory did not finish",
        page,
      );
      await page.screenshot({
        path: testInfo.outputPath("factory-codex-verified.png"),
        fullPage: true,
      });
      const latest = await snapshotFactory(client, factory);
      expect({
        status: latest.status,
        error: latest.error,
        deliveryLabel: latest.deliveryLabel,
        makers: latest.watch.tasks
          .filter((task) => task.role === "implementation")
          .map((task) => ({ status: task.status, provider: task.provider })),
        checkers: latest.watch.tasks
          .filter((task) => task.role === "checking")
          .map((task) => ({ status: task.status, provider: task.provider })),
      }).toEqual({
        status: "verified",
        error: null,
        deliveryLabel: "verified",
        makers: [{ status: "completed", provider: expect.stringMatching(/^codex\//) }],
        checkers: [{ status: "completed", provider: expect.stringMatching(/^claude\//) }],
      });
      expect(
        (await exists(path.join(launched.cwd, "docs", "plan.md"))) ||
          (await exists(path.join(launched.cwd, "openwiki", "plan.md"))),
      ).toBe(true);
      const roleByStationId = new Map(latest.watch.tasks.map((task) => [task.id, task.role]));
      expect(
        latest.watch.handoffs?.some(
          (handoff) => roleByStationId.get(handoff.targetStationId) === "checking",
        ),
      ).toBe(true);
      expect(finished.status).toBe("verified");
    } finally {
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({
          pluginsEnabled: previousConfig.config.pluginsEnabled ?? false,
        })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });
});
