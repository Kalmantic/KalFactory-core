import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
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
const UNSUPPORTED_LEAD =
  "This Factory uses an unsupported configuration version. Start a new run that keeps the brief and project files. Do not resume the old ledger.";
const DAMAGED_LEAD =
  "Factory history is damaged. Start a new run, then confirm recovery. Do not resume the old ledger.";

interface FactoryPreflightResult {
  ok: boolean;
  health: string | null;
  factoryIds: string[];
  resume: string;
  damagedFactories?: Array<{ factoryId: string; health: string }>;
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

test.describe("Software Factory recovery", () => {
  test.describe.configure({ timeout: 240_000 });

  test("shows an unsupported ledger as a new run, not Continue", async ({ page }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await stat(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-recovery-version-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const factoryId = "factory_unsupported01";
    const snapshotPath = path.join(
      workspace.repoPath,
      ".git",
      "openkals",
      "factories",
      factoryId,
      "snapshot.json",
    );
    const bytes = `${JSON.stringify({ schemaVersion: 2, extraFutureField: true })}\n`;

    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
      await mkdir(path.dirname(snapshotPath), { recursive: true });
      await writeFile(snapshotPath, bytes);

      const preflight = (await client.invokePluginRpc(PLUGIN_ID, "factory.preflight", {
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
      })) as FactoryPreflightResult;
      expect(preflight).toMatchObject({
        ok: true,
        health: "unsupported_version",
        resume: "new_linked",
        factoryIds: [],
        damagedFactories: [{ factoryId, health: "unsupported_version" }],
      });
      expect(await readFile(snapshotPath, "utf8")).toBe(bytes);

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
      await expect(page.getByText(UNSUPPORTED_LEAD, { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Start a new run", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue this Factory" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Restart" })).toHaveCount(0);
      expect(await readFile(snapshotPath, "utf8")).toBe(bytes);

      await page.getByRole("button", { name: "Start a new run", exact: true }).click();
      await expect(page.getByText(UNSUPPORTED_LEAD, { exact: true })).toHaveCount(0);
      expect(await readFile(snapshotPath, "utf8")).toBe(bytes);
      const after = (await client.invokePluginRpc(PLUGIN_ID, "factory.preflight", {
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
      })) as FactoryPreflightResult;
      expect(after).toMatchObject({
        health: "unsupported_version",
        resume: "new_linked",
        factoryIds: [],
      });

      await page.screenshot({
        path: testInfo.outputPath("factory-recovery-unsupported.png"),
        fullPage: true,
      });
    } finally {
      await client.removePlugin(PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });

  test("shows a malformed ledger as damaged history that cannot resume", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await stat(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-recovery-corrupt-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const factoryId = "factory_corrupt01";
    const snapshotPath = path.join(
      workspace.repoPath,
      ".git",
      "openkals",
      "factories",
      factoryId,
      "snapshot.json",
    );
    const bytes = '{"schemaVersion":';

    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
      await mkdir(path.dirname(snapshotPath), { recursive: true });
      await writeFile(snapshotPath, bytes);

      const preflight = (await client.invokePluginRpc(PLUGIN_ID, "factory.preflight", {
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
      })) as FactoryPreflightResult;
      expect(preflight).toMatchObject({
        ok: true,
        health: "corrupt",
        resume: "new_linked",
        factoryIds: [],
        damagedFactories: [{ factoryId, health: "corrupt" }],
      });
      expect(await readFile(snapshotPath, "utf8")).toBe(bytes);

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
      await expect(page.getByText(DAMAGED_LEAD, { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Start a new run", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue this Factory" })).toHaveCount(0);
      expect(await readFile(snapshotPath, "utf8")).toBe(bytes);

      await page.screenshot({
        path: testInfo.outputPath("factory-recovery-corrupt.png"),
        fullPage: true,
      });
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
