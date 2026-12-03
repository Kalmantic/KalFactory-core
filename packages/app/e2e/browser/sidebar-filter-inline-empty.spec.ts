import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";

const UNUSED_LABEL = "Unused";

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
  test(`inline label-filter empty state clears the filter at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const serverId = getServerId();
    const seeded = await seedWorkspace({ repoPrefix: `sidebar-filter-empty-${viewport.name}-` });
    const workspaceRow = page.getByTestId(
      `sidebar-workspace-row-${serverId}:${seeded.workspaceId}`,
    );

    try {
      // Keep an unused label in the real daemon catalog so selecting it hides a loaded row.
      await seeded.client.setWorkspaceLabel({
        workspaceId: seeded.workspaceId,
        label: { name: UNUSED_LABEL, color: "red" },
        assigned: true,
      });
      await seeded.client.setWorkspaceLabel({
        workspaceId: seeded.workspaceId,
        label: { name: UNUSED_LABEL, color: "red" },
        assigned: false,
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

      await page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true }).click();
      await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
      const unusedOption = page.getByTestId(`sidebar-label-filter-option-${UNUSED_LABEL}`);
      await expect(unusedOption).toBeVisible();
      await unusedOption.click();
      await expect(unusedOption).toHaveAttribute("aria-checked", "true");
      await closeDisplayPreferences(page);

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
      await expect(workspaceRow).toHaveCount(0);
      await expect(page.getByTestId("sidebar-project-empty-state")).toHaveCount(0);
      await expect(page.getByTestId("sidebar-display-preferences-menu")).toBeVisible();
      const filteredScreenshot = await page.screenshot({
        path: testInfo.outputPath(`sidebar-filter-empty-${viewport.name}.png`),
        fullPage: true,
      });
      await testInfo.attach(`sidebar-filter-empty-${viewport.name}`, {
        body: filteredScreenshot,
        contentType: "image/png",
      });

      await clearFilters.click();
      await expect(filteredEmpty).toHaveCount(0);
      await expect(workspaceRow).toBeVisible({ timeout: 30_000 });
      const restoredScreenshot = await page.screenshot({
        path: testInfo.outputPath(`sidebar-filter-restored-${viewport.name}.png`),
        fullPage: true,
      });
      await testInfo.attach(`sidebar-filter-restored-${viewport.name}`, {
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
      await expect(page.getByTestId(`sidebar-label-filter-option-${UNUSED_LABEL}`)).toHaveAttribute(
        "aria-checked",
        "false",
      );
    } finally {
      await seeded.cleanup();
    }
  });
}
