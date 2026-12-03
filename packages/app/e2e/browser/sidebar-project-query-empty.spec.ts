import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { closeCommandCenter, openCommandCenter } from "../support/helpers/command-center";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";

const MATCHING_LABEL = "TC003 selected";
const NO_MATCH_QUERY = "zz-no-such-factory-52914";

async function showSidebar(page: Page): Promise<void> {
  const display = page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true });
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") {
    await toggle.click();
  }
  await expect(display).toBeVisible({ timeout: 60_000 });
}

async function closeDisplayPreferences(page: Page): Promise<void> {
  const sheetBackdrop = page.getByRole("button", { name: "Bottom sheet backdrop" });
  if (await sheetBackdrop.isVisible()) {
    await sheetBackdrop.click({ force: true });
  } else {
    await page.keyboard.press("Escape");
  }
  await expect(sheetBackdrop).toBeHidden();
  await expect(
    page.getByTestId("sidebar-display-preferences-content").filter({ visible: true }),
  ).toBeHidden();
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  test(`TC-003 query-empty state clears list filters at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const serverId = getServerId();
    const seeded = await seedWorkspace({ repoPrefix: `sidebar-query-empty-${viewport.name}-` });
    const workspaceRow = page.getByTestId(
      `sidebar-workspace-row-${serverId}:${seeded.workspaceId}`,
    );

    try {
      await seeded.client.setWorkspaceLabel({
        workspaceId: seeded.workspaceId,
        label: { name: MATCHING_LABEL, color: "red" },
        assigned: true,
      });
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
      await gotoAppShell(page);
      await showSidebar(page);
      await expect(workspaceRow).toBeVisible({ timeout: 30_000 });

      // Keep a matching label filter active so Clear filters must clear both sources of narrowing.
      await page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true }).click();
      await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
      const labelOption = page.getByTestId(`sidebar-label-filter-option-${MATCHING_LABEL}`);
      await expect(labelOption).toBeVisible();
      await labelOption.click();
      await expect(labelOption).toHaveAttribute("aria-checked", "true");
      await closeDisplayPreferences(page);
      await expect(workspaceRow).toBeVisible();

      const originUrl = page.url();
      const query = page.getByTestId("sidebar-project-query").filter({ visible: true });
      await expect(query).toBeVisible();
      await expect(query).toHaveAccessibleName("Search projects...");
      await query.focus();
      await expect(query).toBeFocused();
      await query.fill(NO_MATCH_QUERY);
      await expect(query).toHaveValue(NO_MATCH_QUERY);

      const filteredEmpty = page.getByTestId("sidebar-filter-empty-state").filter({
        visible: true,
      });
      await expect(filteredEmpty).toBeVisible();
      await expect(filteredEmpty.getByText("No matching Factories", { exact: true })).toBeVisible();
      await expect(
        filteredEmpty.getByText("Change the search or filters", { exact: true }),
      ).toBeVisible();
      const clearFilters = filteredEmpty.getByRole("button", { name: "Clear filters" });
      await expect(clearFilters).toBeVisible();
      await expect(clearFilters).toBeInViewport();
      await expect(query).toBeInViewport();
      await expect(page.getByTestId("sidebar-display-preferences-menu")).toBeVisible();
      await expect(workspaceRow).toHaveCount(0);
      await expect(page.getByTestId("sidebar-project-empty-state")).toHaveCount(0);
      await expect(page.getByTestId("sidebar-project-loading-state")).toHaveCount(0);
      await expect(page.getByTestId("sidebar-host-offline")).toHaveCount(0);
      const emptyScreenshot = await page.screenshot({
        path: testInfo.outputPath(`sidebar-query-empty-${viewport.name}.png`),
        fullPage: true,
      });
      await testInfo.attach(`sidebar-query-empty-${viewport.name}`, {
        body: emptyScreenshot,
        contentType: "image/png",
      });

      await clearFilters.click();
      await expect(filteredEmpty).toHaveCount(0);
      await expect(query).toHaveValue("");
      await expect(workspaceRow).toBeVisible({ timeout: 30_000 });
      expect(page.url()).toBe(originUrl);
      const restoredScreenshot = await page.screenshot({
        path: testInfo.outputPath(`sidebar-query-restored-${viewport.name}.png`),
        fullPage: true,
      });
      await testInfo.attach(`sidebar-query-restored-${viewport.name}`, {
        body: restoredScreenshot,
        contentType: "image/png",
      });

      const savedHostFilters = await page.evaluate(() => {
        const value = localStorage.getItem("sidebar-view");
        if (!value) return null;
        return (JSON.parse(value) as { state?: { hostFilters?: string[] } }).state?.hostFilters;
      });
      expect(savedHostFilters).toEqual([serverId]);

      await page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true }).click();
      await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
      await expect(
        page.getByTestId(`sidebar-label-filter-option-${MATCHING_LABEL}`),
      ).toHaveAttribute("aria-checked", "false");
      await closeDisplayPreferences(page);

      const commandCenter = await openCommandCenter(page);
      await expect(commandCenter.getByTestId("command-center-input")).toBeFocused();
      await closeCommandCenter(page);
      await expect(query).toHaveValue("");
    } finally {
      await seeded.cleanup();
    }
  });
}
