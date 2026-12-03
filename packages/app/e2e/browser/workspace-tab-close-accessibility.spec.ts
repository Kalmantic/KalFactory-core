import { expect, test } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { ensureSidePanel } from "../support/helpers/workspace-tabs";

test("the desktop tab close X is named, keyboard-visible, and keeps its close action", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const workspace = await seedWorkspace({ repoPrefix: "tab-close-accessibility-" });

  try {
    await page.emulateMedia({ colorScheme: "light" });
    await gotoWorkspace(page, workspace.workspaceId);
    const panel = await ensureSidePanel(page);
    await panel
      .getByTestId("workspace-pane-empty-state")
      .getByRole("button", { name: "Changes" })
      .click();

    const tab = panel.getByTestId("workspace-tab-working_diff");
    await expect(tab).toBeVisible({ timeout: 15_000 });
    const close = panel.locator('[data-testid^="workspace-working-diff-close-"]');
    const tooltip = page.locator(
      '[data-testid^="workspace-working-diff-close-"][data-testid$="-tooltip"]',
    );
    await expect(close).toHaveCount(1);
    await expect(close).toHaveAttribute("aria-label", "Close tab: Working tree diff");
    await expect(close).toHaveAttribute("role", "button");

    await tab.hover();
    await close.hover();
    await expect(tooltip).toContainText("Close tab: Working tree diff", { timeout: 5_000 });
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
    await expect(close.locator("..")).toHaveCSS("opacity", "0");

    await tab.focus();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await expect(close.locator("..")).toHaveCSS("opacity", "1");
    await expect(close).toHaveCSS("outline-style", "solid");
    await expect(close).toHaveCSS("outline-width", "2px");
    await expect(close).toHaveCSS("outline-offset", "2px");
    await expect(tooltip).toHaveCount(0);
    await expect(tooltip).toContainText("Close tab: Working tree diff", { timeout: 5_000 });
    await expect(tooltip).toHaveCSS("background-color", "rgb(241, 244, 235)");
    await expect(tooltip.getByText("Close tab: Working tree diff")).toHaveCSS(
      "color",
      "rgb(20, 18, 13)",
    );
    await page.screenshot({ path: testInfo.outputPath("tab-close-keyboard-focus.png") });

    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(close).toBeFocused();
    await expect(tab).toBeVisible();

    await page.keyboard.press("Tab");
    await expect(close.locator("..")).toHaveCSS("opacity", "0");
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(tab).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await workspace.cleanup();
  }
});
