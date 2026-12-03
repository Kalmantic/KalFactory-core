import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";

test.use({ viewport: { width: 1280, height: 800 }, freshSidebarProfile: true });

test("desktop sidebar expands only when its toggle is activated", async ({ page }) => {
  expect(Number(getE2EDaemonPort())).not.toBe(6767);
  await gotoAppShell(page);
  const sidebar = page.getByTestId("sidebar-sessions");
  const miniRail = page.getByTestId("desktop-sidebar-mini-rail");
  const toggle = page.getByTestId("menu-button").filter({ visible: true });
  await expect(sidebar).not.toBeVisible();
  await expect(toggle).toHaveAttribute("aria-label", "Expand sidebar");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await miniRail.hover();
  await expect(sidebar).not.toBeVisible();
  await toggle.focus();
  await expect(sidebar).not.toBeVisible();
  await page.getByTestId("mini-sidebar-history").click();
  await expect(page).toHaveURL(/\/sessions(?:[/?#]|$)/);
  await expect(sidebar).not.toBeVisible();
  await toggle.click();
  await expect(sidebar).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(sidebar).toBeVisible();
  await toggle.click();
  await page.reload();
  await expect(sidebar).not.toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});
