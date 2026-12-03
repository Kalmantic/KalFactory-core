import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { addConnectedHostAndReload, toggleHostFilter } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";

const SECONDARY_HOST_ID = "new-factory-empty-secondary";
const SECONDARY_LABEL = "Empty Factory Host";

async function showSidebar(page: Page): Promise<void> {
  const display = page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true });
  if (await display.count()) return;
  await page.getByTestId("menu-button").click();
  await expect(display).toBeVisible();
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  test(`New Factory uses the selected empty host at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const primaryHostId = getServerId();
    const seeded = await seedWorkspace({ repoPrefix: "new-factory-selected-host-" });
    const secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID);
    const primaryClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const secondaryClient = await connectNewWorkspaceDaemonClient({
      port: secondary.port,
      ownProjects: false,
    });
    const primaryConfig = await primaryClient.getDaemonConfig();
    const secondaryConfig = await secondaryClient.getDaemonConfig();

    try {
      await primaryClient.patchDaemonConfig({ pluginsEnabled: true });
      await secondaryClient.patchDaemonConfig({ pluginsEnabled: true });
      await primaryClient.installDirectoryPlugin(pluginRoot);
      await secondaryClient.installDirectoryPlugin(pluginRoot);

      // The current route remains on A while only B's empty project list is visible.
      const primaryRoute = buildHostWorkspaceRoute(primaryHostId, seeded.workspaceId);
      await gotoAppShell(page);
      if (viewport.name === "compact") {
        await showSidebar(page);
      }
      await waitForWorkspaceInSidebar(page, {
        serverId: primaryHostId,
        workspaceId: seeded.workspaceId,
      });
      await switchWorkspaceViaSidebar({
        page,
        serverId: primaryHostId,
        workspaceId: seeded.workspaceId,
      });
      await expect(page).toHaveURL(primaryRoute);
      await addConnectedHostAndReload(page, {
        serverId: secondary.serverId,
        label: SECONDARY_LABEL,
        port: secondary.port,
      });
      if (viewport.name === "compact") {
        await showSidebar(page);
      } else {
        await expect(
          page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true }),
        ).toBeVisible({ timeout: 30_000 });
      }
      await page.getByTestId("sidebar-display-preferences-menu").click();
      const hostFilterBranch = page.getByTestId("sidebar-display-host-filter");
      await expect(hostFilterBranch).toBeVisible();
      await hostFilterBranch.click();
      await toggleHostFilter(page, secondary.serverId);
      const sheetBackdrop = page.getByRole("button", { name: "Bottom sheet backdrop" });
      if (await sheetBackdrop.isVisible()) {
        await sheetBackdrop.click({ force: true });
        await expect(sheetBackdrop).toBeHidden();
      } else {
        await page.keyboard.press("Escape");
      }

      const emptyState = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
      await expect(emptyState).toBeVisible({ timeout: 60_000 });
      const newFactory = emptyState.getByRole("button", { name: "New Factory" });
      await expect(newFactory).toBeVisible({ timeout: 60_000 });
      const actionBounds = await newFactory.boundingBox();
      expect(actionBounds).not.toBeNull();
      expect(actionBounds!.y).toBeGreaterThanOrEqual(0);
      expect(actionBounds!.y + actionBounds!.height).toBeLessThanOrEqual(viewport.height);
      await expect(page).toHaveURL(primaryRoute);
      const primaryProjectsBefore = (await primaryClient.listProjects()).projects.length;
      const emptyScreenshot = testInfo.outputPath(`selected-host-empty-${viewport.name}.png`);
      await page.screenshot({ path: emptyScreenshot, fullPage: true });

      await newFactory.click();
      await expect(page).toHaveURL(
        `/h/${secondary.serverId}/plugin/software-factory/sidebar/factory`,
        { timeout: 30_000 },
      );
      await expect(page.getByTestId("factory-new-default").filter({ visible: true })).toBeVisible({
        timeout: 30_000,
      });
      expect((await primaryClient.listProjects()).projects.length).toBe(primaryProjectsBefore);

      const screenshot = await page.screenshot({
        path: testInfo.outputPath(`selected-host-${viewport.name}.png`),
        fullPage: true,
      });
      await testInfo.attach(`selected-host-${viewport.name}`, {
        body: screenshot,
        contentType: "image/png",
      });
      const boundaryManifest = testInfo.outputPath(`selected-host-${viewport.name}-boundary.json`);
      await writeFile(
        boundaryManifest,
        `${JSON.stringify(
          {
            viewport,
            primaryHostId,
            secondaryHostId: secondary.serverId,
            primaryRoute,
            resultRoute: new URL(page.url()).pathname,
            primaryProjectsBefore,
            primaryProjectsAfter: (await primaryClient.listProjects()).projects.length,
            secondaryProjectsAfter: (await secondaryClient.listProjects()).projects.length,
            actionBounds,
          },
          null,
          2,
        )}\n`,
      );
      await testInfo.attach(`selected-host-${viewport.name}-boundary`, {
        path: boundaryManifest,
        contentType: "application/json",
      });
    } finally {
      await primaryClient.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await secondaryClient.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await primaryClient
        .patchDaemonConfig({ pluginsEnabled: primaryConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await secondaryClient
        .patchDaemonConfig({ pluginsEnabled: secondaryConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await primaryClient.close().catch(() => undefined);
      await secondaryClient.close().catch(() => undefined);
      await secondary.close().catch(() => undefined);
      await seeded.cleanup().catch(() => undefined);
    }
  });
}
