import { access } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PLUGIN_ID,
  expectVerifiedOpenCodeDelivery,
  factoryReachedTerminal,
  launchCatalogSimpleApp,
  makerControl,
  makerIsRunning,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  requireOk,
  secondHostedOpencode,
  stationControl,
  stationControls,
  taskByRole,
  waitForFactorySnapshot,
  waitForMakerPaused,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 90 * 60 * 1000;

test.describe("Software Factory pause and switch", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Pause a live OpenCode Maker, switch models, then finish independent Claude Checker", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f06-pause-switch-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    let factoryProjectId: string | null = null;

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      const pinned = await pinOpenCodeClaudeSlots(client);
      const settings = requireOk(
        (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {})) as {
          ok: boolean;
          message: string | null;
          liveProviders: Array<{ provider: string }>;
        },
        "factory.settings.get",
      );
      const replacement = secondHostedOpencode(settings.liveProviders, pinned.opencode);
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `f06-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "focus-list-pause",
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      const factory = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };

      const running = await waitForFactorySnapshot(
        client,
        factory,
        makerIsRunning,
        20 * 60 * 1000,
        "OpenCode Maker did not start",
      );
      expect(taskByRole(running, "implementation")?.provider).toBe(pinned.opencode);

      const live = requireOk(
        await stationControls(client, factory),
        "factory.station.controls.get",
      );
      const maker = makerControl(live);
      if (live.snapshot?.activityRevision === undefined) {
        throw new Error("Running Maker activity revision was missing");
      }
      requireOk(
        await stationControl(client, {
          ...factory,
          command: {
            id: `pause_${launched.factoryId}`,
            kind: "pause",
            stationId: maker.stationId,
            expectedGeneration: maker.generation,
            expectedActivityRevision: live.snapshot.activityRevision,
          },
        }),
        "factory.station.control pause",
      );
      const pausedLive = await waitForMakerPaused(client, factory, 20 * 60 * 1000);
      expect(makerControl(pausedLive).controlState).toBe("paused");
      if (pausedLive.snapshot?.activityRevision === undefined) {
        throw new Error("Paused Maker activity revision was missing");
      }
      expect(taskByRole(pausedLive.snapshot, "checking")?.status).not.toBe("completed");

      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      await expect(page.getByRole("button", { name: "Resume Factory", exact: true })).toBeVisible({
        timeout: 60_000,
      });
      await page.screenshot({
        path: testInfo.outputPath("factory-f06-paused.png"),
        fullPage: true,
      });

      const pausedMaker = makerControl(pausedLive);
      const stale = await stationControl(client, {
        ...factory,
        command: {
          id: `stale-switch-${launched.factoryId}`,
          kind: "switch_provider",
          stationId: pausedMaker.stationId,
          expectedGeneration: pausedMaker.generation,
          expectedActivityRevision: running.activityRevision ?? 0,
          provider: replacement,
        },
      });
      expect(stale).toMatchObject({ ok: false, code: "stale_revision" });

      const steered = requireOk(
        await stationControl(client, {
          ...factory,
          command: {
            id: `steer_${launched.factoryId}`,
            kind: "steer",
            stationId: pausedMaker.stationId,
            expectedGeneration: pausedMaker.generation,
            expectedActivityRevision: pausedLive.snapshot.activityRevision,
            text: "Keep the captured product and finish the primary page.",
          },
        }),
        "factory.station.control steer",
      );
      if (steered.snapshot?.activityRevision === undefined) {
        throw new Error("Steered Maker activity revision was missing");
      }
      const switched = requireOk(
        await stationControl(client, {
          ...factory,
          command: {
            id: `switch_${launched.factoryId}`,
            kind: "switch_provider",
            stationId: pausedMaker.stationId,
            expectedGeneration: pausedMaker.generation,
            expectedActivityRevision: steered.snapshot.activityRevision,
            provider: replacement,
          },
        }),
        "factory.station.control switch_provider",
      );
      expect(makerControl(switched)).toMatchObject({
        provider: replacement,
        controlState: "paused",
      });
      if (switched.snapshot?.activityRevision === undefined) {
        throw new Error("Switched Maker activity revision was missing");
      }
      requireOk(
        await stationControl(client, {
          ...factory,
          command: {
            id: `resume_${launched.factoryId}`,
            kind: "resume",
            stationId: pausedMaker.stationId,
            expectedGeneration: pausedMaker.generation,
            expectedActivityRevision: switched.snapshot.activityRevision,
          },
        }),
        "factory.station.control resume",
      );

      const delivered = await waitForFactorySnapshot(
        client,
        factory,
        factoryReachedTerminal,
        35 * 60 * 1000,
        "Factory did not finish after Resume",
      );
      await expectVerifiedOpenCodeDelivery(delivered, launched.cwd);
      expect(taskByRole(delivered, "implementation")?.provider).toBe(replacement);
      await page.screenshot({
        path: testInfo.outputPath("factory-f06-verified.png"),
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
