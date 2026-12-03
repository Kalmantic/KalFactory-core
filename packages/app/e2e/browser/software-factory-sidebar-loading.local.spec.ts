import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";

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
  test(`selected-host Factory list waits for its first workspace snapshot at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const serverId = getServerId();
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const config = await client.getDaemonConfig();

    try {
      expect((await client.listProjects()).projects).toEqual([]);
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);

      await page.addInitScript((hostId) => {
        localStorage.setItem(
          "sidebar-view",
          JSON.stringify({
            state: {
              groupMode: "project",
              hostFilters: [hostId],
              projectFilters: [],
              labelFilter: { labels: [] },
            },
            version: 6,
          }),
        );
      }, serverId);
      const gate = await installDaemonWebSocketGate(page);
      gate.holdNextServerMessage("fetch_workspaces_response");

      await gotoAppShell(page);
      await gate.waitForHeldServerMessage("fetch_workspaces_response");
      await showSidebar(page);

      const display = page
        .getByTestId("sidebar-display-preferences-menu")
        .filter({ visible: true });
      const loading = page.getByTestId("sidebar-project-loading-state").filter({ visible: true });
      await expect(display).toBeVisible();
      await expect(loading).toBeVisible();
      await expect(loading.getByText("Loading...")).toBeVisible();
      await expect(loading.getByRole("button")).toHaveCount(0);
      await expect(
        page.getByTestId("sidebar-project-empty-state").filter({ visible: true }),
      ).toBeHidden();
      await expect(page.getByText("No Factories yet", { exact: true })).toBeHidden();
      await expect
        .poll(async () => {
          const bounds = await loading.boundingBox();
          return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width;
        })
        .toBe(true);
      const loadingBounds = await loading.boundingBox();
      expect(loadingBounds).not.toBeNull();
      expect(loadingBounds!.y).toBeGreaterThanOrEqual(0);
      expect(loadingBounds!.y).toBeLessThan(viewport.height);
      const loadingScreenshot = testInfo.outputPath(`factory-list-loading-${viewport.name}.png`);
      await page.screenshot({ path: loadingScreenshot, fullPage: true });

      gate.releaseHeldServerMessage("fetch_workspaces_response");
      const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
      await expect(loading).toBeHidden();
      await expect(empty).toBeVisible();
      await expect(empty.getByText("No Factories yet")).toBeVisible();
      const newFactory = empty.getByRole("button", { name: "New Factory" });
      await expect(newFactory).toBeVisible();
      await expect(display).toBeVisible();
      const actionBounds = await newFactory.boundingBox();
      expect(actionBounds).not.toBeNull();
      expect(actionBounds!.x).toBeGreaterThanOrEqual(0);
      expect(actionBounds!.x + actionBounds!.width).toBeLessThanOrEqual(viewport.width);
      expect(actionBounds!.y).toBeGreaterThanOrEqual(0);
      expect(actionBounds!.y + actionBounds!.height).toBeLessThanOrEqual(viewport.height);
      const emptyScreenshot = testInfo.outputPath(`factory-list-empty-${viewport.name}.png`);
      await page.screenshot({ path: emptyScreenshot, fullPage: true });

      const manifest = testInfo.outputPath(`factory-list-loading-${viewport.name}-boundary.json`);
      await writeFile(
        manifest,
        `${JSON.stringify(
          {
            viewport,
            serverId,
            heldResponse: "fetch_workspaces_response",
            loading: {
              label: "Loading...",
              filterMenuVisible: true,
              noFactoriesVisible: false,
              sidebarActionVisible: false,
              bounds: loadingBounds,
              screenshot: loadingScreenshot,
            },
            loaded: {
              title: "No Factories yet",
              action: "New Factory",
              filterMenuVisible: true,
              bounds: actionBounds,
              screenshot: emptyScreenshot,
            },
          },
          null,
          2,
        )}\n`,
      );
      await testInfo.attach(`factory-list-loading-${viewport.name}-boundary`, {
        path: manifest,
        contentType: "application/json",
      });
      await testInfo.attach(`factory-list-loading-${viewport.name}`, {
        path: loadingScreenshot,
        contentType: "image/png",
      });
      await testInfo.attach(`factory-list-empty-${viewport.name}`, {
        path: emptyScreenshot,
        contentType: "image/png",
      });
    } finally {
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: config.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
    }
  });
}
