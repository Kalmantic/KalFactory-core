import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsSection } from "../support/helpers/settings";

const APP_SETTINGS_KEY = "@openkals:app-settings";

async function focusWithKeyboard(page: Page, label: string) {
  const target = page.getByLabel(label, { exact: true });
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) {
      return target;
    }
  }
  throw new Error(`${label} was not reachable in 50 keyboard Tab presses`);
}

async function expectEntryAnimationStable(element: Locator): Promise<void> {
  await expect(element).toBeVisible();
  await expect
    .poll(
      () =>
        element.evaluate(async (node) => {
          const sample = () => {
            const style = getComputedStyle(node);
            const rect = node.getBoundingClientRect();
            return {
              opacity: style.opacity,
              frame: [style.transform, rect.x, rect.y, rect.width, rect.height].join("|"),
            };
          };
          const before = sample();
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const after = sample();
          return { opaque: after.opacity === "1", unchanged: before.frame === after.frame };
        }),
      { timeout: 10_000 },
    )
    .toEqual({ opaque: true, unchanged: true });
}

test("groups the exact theme order and selects System from the keyboard", async ({
  page,
}, testInfo) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  const themeTrigger = await focusWithKeyboard(page, "Theme: System");
  await page.keyboard.press("Enter");

  const menu = page.getByTestId("appearance-theme-menu");
  await expect(menu).toBeVisible();
  const familyName = "Quiet Factory — Lemon";
  const familyGroup = menu.getByRole("group", { name: familyName, exact: true });
  await expect(familyGroup).toBeVisible();
  await expect(menu.getByRole("heading", { name: familyName, exact: true })).toBeVisible();
  await expect(familyGroup.getByRole("menuitem")).toHaveCount(3);
  expect(await familyGroup.getByRole("menuitem").allTextContents()).toEqual([
    "Light",
    "Dark",
    "System",
  ]);
  expect(
    await menu.getByRole("menuitem").evaluateAll((items) =>
      items.map((item) => ({
        label: item.textContent?.trim() ?? "",
        checked: item.getAttribute("aria-checked"),
      })),
    ),
  ).toEqual([
    { label: "Light", checked: "false" },
    { label: "Dark", checked: "false" },
    { label: "System", checked: "true" },
    { label: "Neutral", checked: "false" },
    { label: "Midnight", checked: "false" },
    { label: "Warm", checked: "false" },
    { label: "Slate", checked: "false" },
    { label: "Black", checked: "false" },
  ]);

  const lightItem = menu.getByRole("menuitem", { name: "Light", exact: true });
  const systemItem = menu.getByRole("menuitem", { name: "System", exact: true });
  await expect(lightItem).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(systemItem).toBeFocused();
  await expectEntryAnimationStable(menu);
  await page.screenshot({
    path: testInfo.outputPath("appearance-theme-picker.png"),
    fullPage: true,
  });
  await page.keyboard.press("Enter");
  await expect(menu).not.toBeVisible();
  await expect(themeTrigger).toBeFocused();
  await expect(themeTrigger).toHaveAccessibleName("Theme: System");
});

test("follows live system appearance only while System is selected", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  const sidebar = page.getByTestId("settings-sidebar");
  await expect(page.getByLabel("Theme: System", { exact: true })).toBeVisible();
  await expect(sidebar).toHaveCSS("background-color", "rgb(241, 244, 235)");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(sidebar).toHaveCSS("background-color", "rgb(42, 37, 25)");
  await expect(page.getByLabel("Theme: System", { exact: true })).toBeVisible();

  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: "Black", exact: true })
    .click();
  await expect(page.getByLabel("Theme: Black", { exact: true })).toBeVisible();
  await expect(sidebar).toHaveCSS("background-color", "rgb(0, 0, 0)");
  expect(
    await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme,
      APP_SETTINGS_KEY,
    ),
  ).toBe("black");

  await page.reload();
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");
  await expect(page.getByLabel("Theme: Black", { exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-sidebar")).toHaveCSS("background-color", "rgb(0, 0, 0)");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.getByTestId("settings-sidebar")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(page.getByLabel("Theme: Black", { exact: true })).toBeVisible();
});

test("keeps the saved theme and offers a fresh selection when a theme write fails", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");
  const sidebar = page.getByTestId("settings-sidebar");
  await expect(page.getByLabel("Theme: System", { exact: true })).toBeVisible();

  await page.evaluate(() => {
    const originalSetItem = Storage.prototype.setItem;
    (window as Window & { restoreAppSettingsWrite?: () => void }).restoreAppSettingsWrite = () => {
      Storage.prototype.setItem = originalSetItem;
    };
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === "@openkals:app-settings") throw new Error("blocked test settings write");
      return originalSetItem.call(this, key, value);
    };
  });

  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: "Dark", exact: true })
    .click();
  await expect(page.getByLabel("Theme: System", { exact: true })).toBeVisible();
  await expect(sidebar).toHaveCSS("background-color", "rgb(241, 244, 235)");
  const failure = page.getByTestId("appearance-theme-save-error");
  await expect(failure).toBeVisible();
  await expect(failure).toContainText("Dark wasn't saved. Choose a theme again.");
  await expect(failure.getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}").theme,
    ),
  ).toBe("auto");
  await page.screenshot({ path: testInfo.outputPath("rejected-theme-remains-system.png") });
  await failure.getByRole("button", { name: "Dismiss" }).click();
  await expect(failure).not.toBeVisible();

  await page.evaluate(() => {
    (window as Window & { restoreAppSettingsWrite?: () => void }).restoreAppSettingsWrite?.();
  });
  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: "Dark", exact: true })
    .click();
  await expect(page.getByLabel("Theme: Dark", { exact: true })).toBeVisible();
  await expect(failure).not.toBeVisible();
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}").theme,
    ),
  ).toBe("dark");

  await page.reload();
  await openSettingsSection(page, "appearance");
  await expect(page.getByLabel("Theme: Dark", { exact: true })).toBeVisible();
});

test("a later theme choice replaces a failed choice without replaying it", async ({ page }) => {
  await page.goto("/settings");
  await openSettingsSection(page, "appearance");
  await page.evaluate(() => {
    const originalSetItem = Storage.prototype.setItem;
    let rejectNextThemeWrite = true;
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === "@openkals:app-settings" && rejectNextThemeWrite) {
        rejectNextThemeWrite = false;
        throw new Error("blocked first test settings write");
      }
      return originalSetItem.call(this, key, value);
    };
  });

  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: "Dark", exact: true })
    .click();
  const failure = page.getByTestId("appearance-theme-save-error");
  await expect(failure).toContainText("Dark wasn't saved");
  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: "Black", exact: true })
    .click();
  await expect(page.getByLabel("Theme: Black", { exact: true })).toBeVisible();
  await expect(failure).not.toBeVisible();
  expect(
    await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme,
      APP_SETTINGS_KEY,
    ),
  ).toBe("black");
  await page.reload();
  await openSettingsSection(page, "appearance");
  await expect(page.getByLabel("Theme: Black", { exact: true })).toBeVisible();
});

test("an external theme shortcut retires an old picker failure", async ({ page }) => {
  await page.goto("/settings");
  await openSettingsSection(page, "appearance");
  await page.evaluate(() => {
    const originalSetItem = Storage.prototype.setItem;
    let rejectNextThemeWrite = true;
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === "@openkals:app-settings" && rejectNextThemeWrite) {
        rejectNextThemeWrite = false;
        throw new Error("blocked first test settings write");
      }
      return originalSetItem.call(this, key, value);
    };
  });

  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: "Dark", exact: true })
    .click();
  const failure = page.getByTestId("appearance-theme-save-error");
  await expect(failure).toContainText("Dark wasn't saved");

  const cycleTheme = process.platform === "darwin" ? "Meta+Alt+T" : "Control+Alt+T";
  for (const theme of [
    "Neutral",
    "Midnight",
    "Warm",
    "Slate",
    "Black",
    "Light",
    "Dark",
    "System",
  ]) {
    await page.keyboard.press(cycleTheme);
    await expect(page.getByLabel(`Theme: ${theme}`, { exact: true })).toBeVisible();
    await expect(failure).not.toBeVisible();
  }
  expect(
    await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme,
      APP_SETTINGS_KEY,
    ),
  ).toBe("auto");
});

test("repairs an invalid saved theme to the system-following default", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({ theme: "removed-theme", sendBehavior: "steer" }));
  }, APP_SETTINGS_KEY);

  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");
  await expect(page.getByLabel("Theme: System", { exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-sidebar")).toHaveCSS(
    "background-color",
    "rgb(241, 244, 235)",
  );
  await expect
    .poll(() =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme, APP_SETTINGS_KEY),
    )
    .toBe("auto");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByTestId("settings-sidebar")).toHaveCSS(
    "background-color",
    "rgb(42, 37, 25)",
  );
});

test("uses the theme primary text color for keyboard focus on menu triggers", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
  });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  const lightTrigger = await focusWithKeyboard(page, "Theme: Light");
  await expect(lightTrigger).toHaveCSS("outline-color", "rgb(20, 18, 13)");
  await expect(lightTrigger).toHaveCSS("outline-offset", "2px");
  await expect(lightTrigger).toHaveCSS("outline-style", "solid");
  await expect(lightTrigger).toHaveCSS("outline-width", "2px");

  await page.keyboard.press("Enter");
  await page.getByText("Dark", { exact: true }).last().click();

  const darkTrigger = await focusWithKeyboard(page, "Theme: Dark");
  await expect(darkTrigger).toHaveCSS("outline-color", "rgb(250, 253, 247)");
  await expect(darkTrigger).toHaveCSS("outline-offset", "2px");
  await expect(darkTrigger).toHaveCSS("outline-style", "solid");
  await expect(darkTrigger).toHaveCSS("outline-width", "2px");
});

test("keeps the selected workspace visible in Black", async ({ page }, testInfo) => {
  const workspace = await seedWorkspace({
    repoPrefix: "pure-black-selected-workspace-",
    title: "Selected workspace",
  });

  try {
    await page.addInitScript(() => {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "black" }));
    });
    await gotoAppShell(page);

    const row = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();

    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toHaveCSS("background-color", "rgb(17, 17, 17)");
    await page.screenshot({
      path: testInfo.outputPath("black-selected-workspace.png"),
      fullPage: true,
    });
  } finally {
    await workspace.cleanup();
  }
});

test("applies the base font size to settings text", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("@openkals:app-settings", JSON.stringify({ uiBaseFontSize: 21 }));
  });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  const sectionTitle = page.getByText("Theme", { exact: true }).first();
  await expect(sectionTitle).toHaveCSS("font-size", "18px");

  const fontSizeInput = page.getByLabel("Size", { exact: true });
  await expect(fontSizeInput).toHaveValue("21");
  await fontSizeInput.fill("12");
  await fontSizeInput.press("Tab");

  await expect(fontSizeInput).toHaveValue("12");
  await expect(sectionTitle).toHaveCSS("font-size", "10px");
});

test("keeps compact font-family controls readable at the maximum base size", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("@openkals:app-settings", JSON.stringify({ uiBaseFontSize: 21 }));
  });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  for (const control of [
    { title: "App font", label: "App font family" },
    { title: "Code font", label: "Code font family" },
  ]) {
    const title = page.getByText(control.title, { exact: true });
    const input = page.getByLabel(control.label, { exact: true });
    await expect(title).toBeVisible();
    await expect(input).toBeVisible();

    const [titleBox, inputBox] = await Promise.all([title.boundingBox(), input.boundingBox()]);
    if (!titleBox || !inputBox) throw new Error(`${control.title} has no visible layout box`);
    expect(titleBox.width).toBeGreaterThan(72);
    expect(titleBox.height).toBeLessThan(60);
    expect(inputBox.width).toBeGreaterThan(250);
    expect(inputBox.y).toBeGreaterThan(titleBox.y + titleBox.height);
    expect(inputBox.x).toBeGreaterThanOrEqual(0);
    expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(390);
  }

  const overflow = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));
  expect(overflow.document).toBeLessThanOrEqual(overflow.viewport + 1);
});
