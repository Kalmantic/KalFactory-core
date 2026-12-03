import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenter } from "../support/helpers/command-center";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const PLUGIN_ID = "software-factory";

interface FactoryRpcResult {
  ok: boolean;
  message: string | null;
  snapshot: {
    factoryId: string;
    revision: number;
  } | null;
}

interface FactorySettingsResult {
  ok: boolean;
  message: string | null;
  liveProviders: Array<{ provider: string }>;
}

interface FactoryPreflightResult {
  ok: boolean;
  factoryIds: string[];
  savedRuns?: Array<{
    factoryId: string;
    status: string;
    revision: number;
  }>;
  quarantinedRuns?: Array<{ quarantineId: string }>;
}

async function openFactoryFloor(page: Page): Promise<void> {
  const commandCenter = await openCommandCenter(page);
  await commandCenter.getByTestId("command-center-input").fill("Open Factory");
  await commandCenter.getByRole("button", { name: "Open Factory", exact: true }).click();
  await expect(commandCenter).not.toBeVisible();
  await expect(page.getByRole("tablist").getByText("Agent Squad", { exact: true })).toBeVisible();
}

function pairedFactoryPluginRoot(): string {
  const hostRoot = path.resolve(process.cwd(), "../..");
  const hostName = path.basename(hostRoot);
  if (!hostName.startsWith("openKals")) {
    throw new Error(`Cannot derive paired Factory plugin from ${hostRoot}`);
  }
  return path.join(
    path.dirname(hostRoot),
    `Software-Factory-Plugins${hostName.slice("openKals".length)}`,
  );
}

test.describe("Software Factory saved runs", () => {
  test.describe.configure({ timeout: 240_000 });

  test("opens only the primary run, quarantines old ledgers, and restores them", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await stat(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-saved-runs-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();

    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
      const settings = (await client.invokePluginRpc(
        PLUGIN_ID,
        "factory.settings.get",
        {},
      )) as FactorySettingsResult;
      if (!settings.ok || settings.liveProviders.length === 0) {
        throw new Error(settings.message ?? "No live Factory provider is available");
      }
      const providerPool = settings.liveProviders.map((item) => item.provider);
      const createRun = async (
        goal: string,
      ): Promise<NonNullable<FactoryRpcResult["snapshot"]>> => {
        const result = (await client.invokePluginRpc(PLUGIN_ID, "factory.start", {
          cwd: workspace.repoPath,
          workspaceId: workspace.workspaceId,
          goal,
          packId: "software-application.v1",
          defaultMakerProvider: providerPool[0],
          providerPool,
        })) as FactoryRpcResult;
        if (!result.ok || !result.snapshot) {
          throw new Error(result.message ?? `Could not create ${goal}`);
        }
        return result.snapshot;
      };
      const archiveRun = async (
        snapshot: NonNullable<FactoryRpcResult["snapshot"]>,
      ): Promise<void> => {
        const result = (await client.invokePluginRpc(PLUGIN_ID, "factory.command", {
          cwd: workspace.repoPath,
          workspaceId: workspace.workspaceId,
          factoryId: snapshot.factoryId,
          command: {
            id: `archive-${snapshot.factoryId}`,
            expectedRevision: snapshot.revision,
            kind: "archive",
          },
        })) as FactoryRpcResult;
        if (!result.ok) throw new Error(result.message ?? "Could not archive saved run");
      };

      const first = await createRun("Build the first saved timer");
      await archiveRun(first);
      const second = await createRun("Build the second saved timer");
      await archiveRun(second);
      await createRun("Build the primary saved timer");

      const gitCommonDir = path.join(workspace.repoPath, ".git");
      const firstRoot = path.join(gitCommonDir, "openkals", "factories", first.factoryId);
      const secondRoot = path.join(gitCommonDir, "openkals", "factories", second.factoryId);
      const historicalBytes = {
        firstLease: await readFile(path.join(firstRoot, "lease.json")),
        firstSnapshot: await readFile(path.join(firstRoot, "snapshot.json")),
        secondLease: await readFile(path.join(secondRoot, "lease.json")),
        secondSnapshot: await readFile(path.join(secondRoot, "snapshot.json")),
      };

      await gotoAppShell(page);
      await waitForWorkspaceInSidebar(page, {
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });
      await switchWorkspaceViaSidebar({
        page,
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });
      await openFactoryFloor(page);
      await expect(page.getByText("Build the primary saved timer", { exact: true })).toBeVisible();
      expect(await readFile(path.join(firstRoot, "lease.json"))).toEqual(
        historicalBytes.firstLease,
      );
      expect(await readFile(path.join(firstRoot, "snapshot.json"))).toEqual(
        historicalBytes.firstSnapshot,
      );
      expect(await readFile(path.join(secondRoot, "lease.json"))).toEqual(
        historicalBytes.secondLease,
      );
      expect(await readFile(path.join(secondRoot, "snapshot.json"))).toEqual(
        historicalBytes.secondSnapshot,
      );

      await page.getByRole("button", { name: "Choose a saved Factory", exact: true }).click();
      await expect(page.getByText("Build the first saved timer", { exact: true })).toBeVisible();
      await expect(page.getByText("Build the second saved timer", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Clean up 2 older saved runs" }).click();
      await page
        .getByRole("button", { name: "Move 2 runs to recovery storage", exact: true })
        .click();
      await expect(page.getByRole("button", { name: "Restore saved run" })).toHaveCount(2);
      await expect(readFile(path.join(firstRoot, "snapshot.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(path.join(secondRoot, "snapshot.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });

      await page.getByRole("button", { name: "Restore saved run" }).first().click();
      await expect(page.getByRole("button", { name: "Restoring…" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Restoring…" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Restore saved run" })).toHaveCount(1);
      const afterRestore = (await client.invokePluginRpc(PLUGIN_ID, "factory.preflight", {
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
      })) as FactoryPreflightResult;
      expect(afterRestore.ok).toBe(true);
      expect(
        afterRestore.factoryIds.filter((id) => id === first.factoryId || id === second.factoryId),
      ).toHaveLength(1);
      expect(afterRestore.quarantinedRuns).toHaveLength(1);

      await page.screenshot({
        path: testInfo.outputPath("factory-saved-runs-wide.png"),
        fullPage: true,
      });
      const routeBeforeCompact = page.url();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page).toHaveURL(routeBeforeCompact);
      await expect(page.getByText("Workspace unavailable", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Restore saved run" })).toHaveCount(1);
      await page.screenshot({
        path: testInfo.outputPath("factory-saved-runs-compact.png"),
        fullPage: true,
      });

      const cleanupButton = page.getByRole("button", {
        name: "Clean up 1 older saved run",
        exact: true,
      });
      await cleanupButton.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", { name: "Move 1 run to recovery storage", exact: true }),
      ).toBeVisible();
      const keepButton = page.getByRole("button", { name: "Keep saved runs", exact: true });
      await keepButton.focus();
      await page.keyboard.press("Enter");
      await expect(cleanupButton).toBeVisible();

      await page.evaluate(() => {
        const key = "@openkals:app-settings";
        const current = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...current, theme: "dark" }));
      });
      const compactRoute = page.url();
      await page.reload();
      await expect(page).toHaveURL(compactRoute);
      await expect(page.getByText("Workspace unavailable", { exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Choose a saved Factory", exact: true }).click();
      await expect(page.getByRole("button", { name: "Restore saved run" })).toHaveCount(1);
      await expect(cleanupButton).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("factory-saved-runs-compact-dark.png"),
        fullPage: true,
      });

      const beforeStaleCleanup = (await client.invokePluginRpc(PLUGIN_ID, "factory.preflight", {
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
      })) as FactoryPreflightResult;
      const cleanupTarget = beforeStaleCleanup.savedRuns?.find(
        (run) =>
          run.status === "archived" &&
          (run.factoryId === first.factoryId || run.factoryId === second.factoryId),
      );
      if (!cleanupTarget) throw new Error("Restored cleanup candidate is missing");
      const changed = (await client.invokePluginRpc(PLUGIN_ID, "factory.command", {
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        factoryId: cleanupTarget.factoryId,
        command: {
          id: `touch-${cleanupTarget.factoryId}`,
          expectedRevision: cleanupTarget.revision,
          kind: "archive",
        },
      })) as FactoryRpcResult;
      if (!changed.ok) throw new Error(changed.message ?? "Could not change saved run");

      await cleanupButton.click();
      await page
        .getByRole("button", { name: "Move 1 run to recovery storage", exact: true })
        .click();
      await expect(
        page.getByText("This saved Factory changed. Refresh before cleaning it up.", {
          exact: true,
        }),
      ).toBeVisible();

      await page.reload();
      await page.getByRole("button", { name: "Choose a saved Factory", exact: true }).click();
      await page.getByRole("button", { name: "Clean up 1 older saved run", exact: true }).click();
      await page
        .getByRole("button", { name: "Move 1 run to recovery storage", exact: true })
        .click();
      await expect(page.getByRole("button", { name: "Restore saved run" })).toHaveCount(2);
    } finally {
      await client.removePlugin(PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });
});
