import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_LIVE_GOAL,
  FACTORY_PLUGIN_ID,
  ensureFactoryFloorPage,
  expectIndependentOpenCodeClaudePair,
  expectStationAndGovernorGoals,
  expectVerifiedOpenCodeDelivery,
  expectVisibleFactoryDocs,
  exists,
  launchCatalogSimpleApp,
  makerCheckerCatchSummaries,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  snapshotFactory,
  waitForFactorySnapshot,
  waitForVerifiedFactoryAfterQuotaWalk,
  watchTasksHaveStationGoals,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 90 * 60 * 1000;

test.describe("Software Factory Station and Governor Goals", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Watch Goals, visible docs, and Maker vs Checker findings stay on Floor", async ({
    page,
    context,
  }, testInfo) => {
    let floor = page;
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f10-station-goals-" });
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
        requestPrefix: `f10-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "focus-list-station-goals",
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      const factory = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };

      const charged = await waitForFactorySnapshot(
        client,
        factory,
        watchTasksHaveStationGoals,
        8 * 60 * 1000,
        "Station and Governor Goals did not land on Watch",
        floor,
      );
      expectStationAndGovernorGoals(charged);
      expect(charged.goal).toContain(FACTORY_LIVE_GOAL);
      expect(charged.goal).not.toMatch(/\{Keyword\} goal:|station\.goal/);

      floor = await ensureFactoryFloorPage(floor, context, launched.workspaceId);
      await openWorkspaceFactoryFloor(floor, launched.workspaceId);
      for (const stationId of ["station_governor", "station_maker", "station_checker"]) {
        await expect(floor.getByTestId(`factory-watch-job-${stationId}`)).toHaveCount(0);
        await floor.getByTestId(`factory-watch-goal-toggle-${stationId}`).click();
      }
      await expect(floor.getByTestId("factory-watch-job-station_governor")).toContainText(
        "Governor goal",
        { timeout: 60_000 },
      );
      await expect(floor.getByTestId("factory-watch-job-station_maker")).toContainText(
        "Implementation goal",
      );
      await expect(floor.getByTestId("factory-watch-job-station_checker")).toContainText(
        "Check goal",
      );
      await expect(floor.getByTestId("factory-watch-job-station_governor")).toContainText(
        "Authorize the Factory plan from the Factory Goal",
      );
      await expect(floor.getByTestId("factory-watch-job-station_maker")).toContainText(
        "Build the app and tests/",
      );
      await expect(floor.getByTestId("factory-watch-job-station_checker")).toContainText(
        "Verdict only",
      );
      await floor.screenshot({
        path: testInfo.outputPath("factory-f10-watch-goals.png"),
        fullPage: true,
      });

      const delivered = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        factory,
        80 * 60 * 1000,
        "Factory did not finish Station Goal proof",
        floor,
      );
      floor = await ensureFactoryFloorPage(floor, context, launched.workspaceId);
      await expectVerifiedOpenCodeDelivery(delivered, launched.cwd);
      await expectVisibleFactoryDocs(launched.cwd);
      expectIndependentOpenCodeClaudePair(delivered);

      const verificationDoc = path.join(launched.cwd, "docs", "verification.md");
      expect(await exists(verificationDoc)).toBe(true);
      const verificationBody = await readFile(verificationDoc, "utf8");
      const catches = makerCheckerCatchSummaries(delivered);
      if (catches.length > 0) {
        expect(verificationBody).toContain("## Maker and Checker findings");
        expect(verificationBody).toContain("OpenCode → Claude");
        for (const summary of catches) {
          expect(verificationBody).toContain(summary);
        }
      }

      await floor.getByTestId("factory-stage-verification").click();
      const findings = floor.getByTestId("factory-verification-findings");
      const pairs = floor.getByTestId("factory-verification-pairs");
      await expect(floor.getByText("Named findings")).toBeVisible({ timeout: 30_000 });
      await expect(findings).toBeVisible();
      await expect(findings.getByText("OpenCode → Claude · independent")).toBeVisible();
      await expect(pairs).toBeVisible();
      await expect(pairs.getByText(/OpenCode/).first()).toBeVisible();
      await expect(pairs.getByText(/Claude/).first()).toBeVisible();
      if (catches.length > 0) {
        for (const summary of catches) {
          await expect(findings.getByText(summary)).toBeVisible();
        }
        await expect(findings.getByText("Checker accepted.", { exact: true })).toHaveCount(0);
      }

      await floor.screenshot({
        path: testInfo.outputPath("factory-f10-verification-findings.png"),
        fullPage: true,
      });

      await floor.getByTestId("factory-stage-floor").click();
      if (catches[0]) {
        await expect(floor.getByTestId("factory-watch-finding-station_maker")).toContainText(
          catches[0],
        );
        await expect(floor.getByTestId("factory-watch-finding-station_checker")).toContainText(
          catches[0],
        );
      }

      await floor.getByTestId("factory-stage-wiki").click();
      await expect(floor.getByText(/Visible Factory pages live in docs/)).toBeVisible();
      await floor.getByTestId("factory-stage-brief").click();
      await expect(floor.getByText("Project brief")).toBeVisible();
      await expect(floor.getByText(FACTORY_LIVE_GOAL, { exact: false }).first()).toBeVisible();

      const stillVerified = await snapshotFactory(client, factory);
      await expectVerifiedOpenCodeDelivery(stillVerified, launched.cwd);
      await expectVisibleFactoryDocs(launched.cwd);
      expectIndependentOpenCodeClaudePair(stillVerified);
      expectStationAndGovernorGoals(stillVerified);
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
