import { access } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const screenshot = testInfo.outputPath(name);
  await page.screenshot({ path: screenshot });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
}

test("New owns Factory creation while History and Schedules stay in lower navigation", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(20_000);
  const daemonPort = Number(process.env.E2E_DAEMON_PORT);
  expect(daemonPort).toBeGreaterThan(0);
  expect(daemonPort).not.toBe(6767);

  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const workspace = await seedWorkspace({ repoPrefix: "factory-sidebar-create-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await expect(page.getByTestId("sidebar-new-factory")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-new")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-new-chat")).toBeVisible();
    await expect(page.getByTestId("sidebar-home")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const closeBounds = await page.getByTestId("sidebar-close").boundingBox();
    const searchBounds = await page.getByTestId("sidebar-command-center-search").boundingBox();
    if (!closeBounds || !searchBounds) throw new Error("Compact sidebar controls are not laid out");
    expect(closeBounds.y + closeBounds.height).toBeLessThan(searchBounds.y);
    await page.getByTestId("sidebar-close").click();
    await page.setViewportSize({ width: 1280, height: 800 });

    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await page.reload();
    await waitForSidebarHydration(page);

    const primaryNav = page.getByTestId("sidebar-primary-navigation");
    const secondaryNav = page.getByTestId("sidebar-secondary-navigation");
    await expect(primaryNav.getByRole("button")).toHaveCount(3);
    await expect(primaryNav.getByTestId("sidebar-new")).toBeVisible();
    await expect(primaryNav.getByTestId("sidebar-new-chat")).toBeVisible();
    await expect(primaryNav.getByTestId("sidebar-factory-impact")).toBeVisible();
    await expect(secondaryNav.getByTestId("sidebar-sessions")).toBeVisible();
    await expect(secondaryNav.getByTestId("sidebar-schedules")).toBeVisible();
    const primaryBounds = await primaryNav.boundingBox();
    const secondaryBounds = await secondaryNav.boundingBox();
    if (!primaryBounds || !secondaryBounds) throw new Error("Sidebar navigation is not laid out");
    expect(primaryBounds.y + primaryBounds.height).toBeLessThan(secondaryBounds.y);
    await expect(page.getByTestId("sidebar-new-factory")).toHaveCount(0);

    const sidebarToggle = page.getByTestId("menu-button").filter({ visible: true });
    await sidebarToggle.click();
    const miniRail = page.getByTestId("desktop-sidebar-mini-rail");
    await expect(miniRail).toBeVisible();
    await expect(miniRail.getByTestId("mini-sidebar-new")).toBeVisible();
    await expect(miniRail.getByTestId("mini-sidebar-new-chat")).toBeVisible();
    await expect(miniRail.getByTestId("mini-sidebar-impact")).toBeVisible();
    await capture(page, testInfo, "factory-icon-rail-wide-light.png");
    await miniRail.getByTestId("mini-sidebar-new").focus();
    await miniRail.getByTestId("mini-sidebar-new").press("Enter");
    await expect(page.getByTestId("plugin-sidebar-software-factory-factory")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sidebar-new-menu-backdrop")).not.toBeVisible();
    await sidebarToggle.click();
    await expect(primaryNav).toBeVisible();

    const newBounds = await page.getByTestId("sidebar-new").boundingBox();
    if (!newBounds) throw new Error("New trigger is not laid out");
    await page.mouse.move(newBounds.x + newBounds.width / 2, newBounds.y + newBounds.height / 2);
    const factoryAction = page.getByTestId("plugin-sidebar-software-factory-factory");
    await expect(factoryAction).toContainText("Build Something New");
    await expect(page.getByTestId("plugin-sidebar-software-factory-pr")).toContainText(
      "Work on a PR",
    );
    await expect(page.getByTestId("plugin-sidebar-software-factory-agent")).toContainText(
      "Plan with an Agent",
    );
    await expect(page.getByTestId("sidebar-global-new-workspace")).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .getByTestId("sidebar-new-menu")
          .evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe("1");
    await capture(page, testInfo, "new-menu-wide-light.png");
    await factoryAction.focus();
    await expect(factoryAction).toBeFocused();
    await factoryAction.press("Enter");
    await expect(page.getByTestId("factory-new-default").filter({ visible: true })).toBeVisible({
      timeout: 30_000,
    });

    await page.mouse.click(1100, 100);
    await expect(page.getByTestId("sidebar-new-menu-backdrop")).not.toBeVisible();
    await page.getByTestId("sidebar-home").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await expect(page.getByTestId("sidebar-close")).toBeInViewport();
    await expect(page.getByTestId("sidebar-primary-navigation").getByRole("button")).toHaveCount(3);
    await expect(page.getByTestId("sidebar-secondary-navigation")).toBeInViewport();
    await page.getByTestId("sidebar-new").click();
    await expect(page.getByTestId("plugin-sidebar-software-factory-factory")).toBeInViewport();
    await capture(page, testInfo, "new-menu-compact-light.png");
    await page.getByTestId("plugin-sidebar-software-factory-factory").click();
    await expect(page.getByTestId("factory-new-default").filter({ visible: true })).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await workspace.cleanup().catch(() => undefined);
  }
});
