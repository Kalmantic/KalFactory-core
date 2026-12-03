import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openSettingsSection } from "../support/helpers/settings";

// The name and the version are separate cells of a key/value row, so they meet with no space
// between them in the row's text content.
const EXPECTED_PRODUCT_NAME =
  process.env.OPENKALS_DISTRIBUTION === "official" ? "open-Factory" : "openKals";
const APP_VERSION = new RegExp(
  `^${EXPECTED_PRODUCT_NAME.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*v\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$`,
);

async function openHelpMenu(page: Page): Promise<void> {
  await page.getByTestId("sidebar-help").click();
  await expect(page.getByTestId("sidebar-help-menu")).toBeVisible();
}

async function expectSettledHelpMenu(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.getByTestId("sidebar-help-menu").evaluate((element) => {
        let opacity = 1;
        for (let current: Element | null = element; current; current = current.parentElement)
          opacity *= Number.parseFloat(getComputedStyle(current).opacity);
        return opacity;
      }),
    )
    .toBeGreaterThanOrEqual(0.99);
}

async function expectDiagnosticReport(page: Page): Promise<void> {
  const sheet = page.getByTestId("app-diagnostic-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Copy diagnostic" })).toBeEnabled();
  await expect(page.getByText(/App version:/).first()).toBeVisible();
}

async function closeSheet(page: Page, testID: string): Promise<void> {
  const sheet = page.getByTestId(testID);
  await sheet.getByLabel("Close").click();
  await expect(sheet).not.toBeVisible();
}

test("opens troubleshooting tools from the sidebar help menu", async ({ page }) => {
  await gotoAppShell(page);
  await expect(page.getByTestId("sidebar-help")).toBeVisible();

  await openHelpMenu(page);
  const triggerBox = await page.getByTestId("sidebar-help").evaluate((element) => {
    const { y, height } = element.getBoundingClientRect();
    return { y, height };
  });
  const menuBox = await page.getByTestId("sidebar-help-menu").evaluate((element) => {
    const { y, height } = element.getBoundingClientRect();
    return { y, height };
  });
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(triggerBox.y);
  await expect(page.getByText("Help", { exact: true })).toBeVisible();
  await expect(page.getByTestId("sidebar-help-version")).toHaveText(APP_VERSION);

  await page.getByTestId("sidebar-help-diagnostics").click();
  await expectDiagnosticReport(page);
  await closeSheet(page, "app-diagnostic-sheet");

  await openHelpMenu(page);
  await page.getByTestId("sidebar-help-shortcuts").click();
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toBeVisible();
  await closeSheet(page, "keyboard-shortcuts-dialog");
});

test("advertises the effective keyboard shortcut from the sidebar Help menu", async ({
  page,
}, testInfo) => {
  await gotoAppShell(page);
  await openHelpMenu(page);

  const shortcuts = page.getByTestId("sidebar-help-shortcuts");
  await expect(shortcuts).toBeVisible();
  await expectSettledHelpMenu(page);
  const badge = shortcuts.getByText("?", { exact: true });
  const label = shortcuts.getByText("Keyboard shortcuts", { exact: true });
  const [badgeBox, labelBox, rowBox] = await Promise.all([
    badge.boundingBox(),
    label.boundingBox(),
    shortcuts.boundingBox(),
  ]);
  expect(badgeBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  expect(rowBox).not.toBeNull();
  expect(badgeBox!.x).toBeGreaterThan(labelBox!.x + labelBox!.width);
  expect(badgeBox!.x + badgeBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width);
  const badgeColor = await badge.evaluate((element) => getComputedStyle(element).color);
  const mutedHintColor = await page
    .getByTestId("sidebar-help-version")
    .getByText(/^v\d/)
    .evaluate((element) => getComputedStyle(element).color);
  expect(badgeColor).toBe(mutedHintColor);
  const rowScreenshot = testInfo.outputPath("help-shortcuts-row.png");
  await page.screenshot({ path: rowScreenshot });
  await testInfo.attach("help-shortcuts-row", {
    path: rowScreenshot,
    contentType: "image/png",
  });
  await expect(shortcuts.getByText("?", { exact: true })).toBeVisible();
  await expect(shortcuts).toHaveAccessibleName("Keyboard shortcuts ?");

  await shortcuts.click();
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toBeVisible();
  await closeSheet(page, "keyboard-shortcuts-dialog");

  await openHelpMenu(page);
  await page.keyboard.press("Shift+?");
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toBeVisible();
});

test("keeps the Help shortcut row actionable when its key is unassigned", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "@openkals:keyboard-shortcut-overrides",
      JSON.stringify({ "shortcuts-dialog-toggle-question-mark": null }),
    );
  });
  await gotoAppShell(page);
  await openHelpMenu(page);

  const shortcuts = page.getByTestId("sidebar-help-shortcuts");
  await expect(shortcuts).toBeVisible();
  await expectSettledHelpMenu(page);
  await expect(shortcuts).toHaveAccessibleName("Keyboard shortcuts");
  await expect(shortcuts.getByText("?", { exact: true })).toHaveCount(0);
  const unassignedScreenshot = testInfo.outputPath("help-shortcuts-unassigned.png");
  await page.screenshot({ path: unassignedScreenshot });
  await testInfo.attach("help-shortcuts-unassigned", {
    path: unassignedScreenshot,
    contentType: "image/png",
  });

  await shortcuts.click();
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toBeVisible();
  await closeSheet(page, "keyboard-shortcuts-dialog");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  await openHelpMenu(page);
  await expect(page.getByTestId("sidebar-help-shortcuts")).toHaveCount(0);
  await expectSettledHelpMenu(page);
  const compactScreenshot = testInfo.outputPath("help-shortcuts-compact.png");
  await page.screenshot({ path: compactScreenshot });
  await testInfo.attach("help-shortcuts-compact", {
    path: compactScreenshot,
    contentType: "image/png",
  });
});

test("uses a persisted reassignment for the Help shortcut badge and key", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
    localStorage.setItem(
      "@openkals:keyboard-shortcut-overrides",
      JSON.stringify({ "shortcuts-dialog-toggle-question-mark": "Alt+Shift+K" }),
    );
  });
  await gotoAppShell(page);
  await openHelpMenu(page);

  const shortcuts = page.getByTestId("sidebar-help-shortcuts");
  await expectSettledHelpMenu(page);
  await expect(shortcuts.getByText("⌥⇧K", { exact: true })).toBeVisible();
  await expect(shortcuts).toHaveAccessibleName("Keyboard shortcuts ⌥⇧K");
  await expect(shortcuts.getByText("?", { exact: true })).toHaveCount(0);
  const reassignedScreenshot = testInfo.outputPath("help-shortcuts-reassigned.png");
  await page.screenshot({ path: reassignedScreenshot });
  await testInfo.attach("help-shortcuts-reassigned", {
    path: reassignedScreenshot,
    contentType: "image/png",
  });

  await page.keyboard.press("Shift+?");
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toHaveCount(0);
  await expect(page.getByTestId("sidebar-help-menu")).toBeVisible();
  await page.keyboard.press("Alt+Shift+K");
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toBeVisible();
  await closeSheet(page, "keyboard-shortcuts-dialog");

  await expect(page.getByTestId("sidebar-help-menu")).toBeVisible();
  await shortcuts.click();
  await expect(page.getByTestId("keyboard-shortcuts-dialog")).toBeVisible();
});

test("searches keyboard shortcuts from the sidebar help menu", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
  });
  await gotoAppShell(page);
  await openHelpMenu(page);
  await page.getByTestId("sidebar-help-shortcuts").click();

  const dialog = page.getByTestId("keyboard-shortcuts-dialog");
  const search = page.getByPlaceholder("Search shortcuts");

  await search.fill("command+n");
  await expect(dialog.getByText("New project", { exact: true })).toBeVisible();

  await search.fill("interrupt");

  await expect(dialog.getByText("Interrupt agent", { exact: true })).toBeVisible();
  await expect(dialog.getByText("New project", { exact: true })).toHaveCount(0);

  await search.fill("no matching shortcut");
  await expect(dialog.getByText("No results found", { exact: true })).toBeVisible();

  await search.fill("");
  await expect(dialog.getByText("New project", { exact: true })).toBeVisible();
});

test("keeps diagnostics available from Settings after globalizing the sheet", async ({ page }) => {
  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsSection(page, "diagnostics");

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expectDiagnosticReport(page);
});

test.describe("compact sidebar help", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("offers diagnostics without advertising disabled keyboard shortcuts", async ({ page }) => {
    await gotoAppShell(page);
    await page.getByRole("button", { name: "Open menu", exact: true }).click();

    await openHelpMenu(page);
    await expect(page.getByTestId("sidebar-help-shortcuts")).toHaveCount(0);
    await page.getByTestId("sidebar-help-diagnostics").click();
    await expectDiagnosticReport(page);
  });
});
