import { test, expect } from "../../app/e2e/support/fixtures";
import { gotoAppShell, openSettings } from "../../app/e2e/support/helpers/app";

test.describe("Settings sidebar scrolling", () => {
  test.use({ viewport: { width: 900, height: 260 } });

  test("desktop drag region does not cover the scroll body", async ({ page }) => {
    await page.addInitScript(() => {
      window.openkalsDesktop = {
        platform: "darwin",
        accountRequired: false,
        events: { on: () => () => {} },
        invoke: async (command: string) => {
          if (command === "get_desktop_settings") {
            return {
              releaseChannel: "stable",
              daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
            };
          }
          return null;
        },
      };
    });

    await gotoAppShell(page);
    await openSettings(page);

    const sidebar = page.getByTestId("settings-sidebar");
    const filter = page.getByTestId("settings-nav-filter");
    const scrollBody = page.getByTestId("settings-sidebar-scroll-body");
    await expect(sidebar).toBeVisible();
    await expect(filter).toBeVisible();
    await expect(scrollBody).toBeVisible();
    await expect(sidebar.getByRole("heading", { name: "Desktop", exact: true })).toHaveCount(1);
    await expect(sidebar.locator('[data-testid^="settings-nav-item-"]')).toHaveCount(9);
    await expect(sidebar.locator('[data-testid^="settings-host-section-"]')).toHaveCount(11);

    const geometry = await sidebar.evaluate((node) => {
      const scrollBodyElement = node.querySelector<HTMLElement>(
        '[data-testid="settings-sidebar-scroll-body"]',
      );
      if (!scrollBodyElement) return null;

      const scrollerRect = scrollBodyElement.getBoundingClientRect();
      const filterElement = node.querySelector<HTMLElement>('[data-testid="settings-nav-filter"]');
      if (!filterElement) return null;
      const filterRect = filterElement.getBoundingClientRect();
      const dragRegions = [];
      for (const element of node.querySelectorAll<HTMLElement>("*")) {
        if (getComputedStyle(element).getPropertyValue("-webkit-app-region") === "drag") {
          const rect = element.getBoundingClientRect();
          dragRegions.push({ bottom: rect.bottom });
        }
      }

      return {
        scrollBodyTop: scrollerRect.top,
        filterBottom: filterRect.bottom,
        dragRegions,
      };
    });

    expect(geometry).not.toBeNull();
    expect(geometry!.filterBottom).toBeLessThanOrEqual(geometry!.scrollBodyTop + 1);
    expect(geometry!.dragRegions).not.toEqual([]);
    for (const dragRegion of geometry!.dragRegions) {
      expect(dragRegion.bottom).toBeLessThanOrEqual(geometry!.scrollBodyTop + 1);
    }

    const filterBeforeScroll = await filter.boundingBox();
    await scrollBody.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await expect(page.getByTestId("settings-host-section-pair-device")).toBeVisible();
    const filterAfterScroll = await filter.boundingBox();
    expect(filterAfterScroll?.y).toBe(filterBeforeScroll?.y);
  });
});
