import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openSessions } from "../support/helpers/archive-tab";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { openSettingsSection } from "../support/helpers/settings";

const clearTestID = "settings-nav-filter-clear";
const tooltipTestID = `${clearTestID}-tooltip`;

async function setTheme(page: Page, theme: "Light" | "Dark") {
  await openSettingsSection(page, "appearance");
  await page.getByLabel("Theme: System", { exact: true }).click();
  await page
    .getByTestId("appearance-theme-menu")
    .getByRole("menuitem", { name: theme, exact: true })
    .click();
}

async function expectSettledTooltip(page: Page, testID = tooltipTestID) {
  const tooltip = page.getByTestId(testID);
  await expect(tooltip).toBeVisible();
  await expect
    .poll(() =>
      tooltip.evaluate((element) => {
        let opacity = 1;
        for (let current: Element | null = element; current; current = current.parentElement)
          opacity *= Number.parseFloat(getComputedStyle(current).opacity);
        return opacity;
      }),
    )
    .toBeGreaterThanOrEqual(0.99);
}

async function verifyClearPresentation(
  page: Page,
  inputTestID: string,
  buttonTestID: string,
  surface: "history" | "sidebar",
  testInfo: TestInfo,
) {
  const input = page.getByTestId(inputTestID).filter({ visible: true });
  const clear = page.getByTestId(buttonTestID).filter({ visible: true });
  const tooltip = page.getByTestId(`${buttonTestID}-tooltip`);
  await expect(clear).toHaveAccessibleName("Clear search");
  const before = await clear.boundingBox();
  expect(before).not.toBeNull();

  await clear.hover();
  await expectSettledTooltip(page, `${buttonTestID}-tooltip`);
  await expect(tooltip.getByText("Clear search", { exact: true })).toBeVisible();
  await expect(tooltip).toHaveCSS("background-color", "rgb(241, 244, 235)");
  await expect(tooltip.getByText("Clear search", { exact: true })).toHaveCSS(
    "color",
    "rgb(20, 18, 13)",
  );
  const box = await tooltip.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.y).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width - 8);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height - 8);
  const hoverScreenshot = testInfo.outputPath(`${surface}-clear-hover.png`);
  await page.screenshot({ path: hoverScreenshot });
  await testInfo.attach(`${surface}-clear-hover`, {
    path: hoverScreenshot,
    contentType: "image/png",
  });

  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await input.click();
  await page.keyboard.press("Tab");
  await expect(clear).toBeFocused();
  await expect(clear).toHaveCSS("outline-style", "solid");
  await expect(clear).toHaveCSS("outline-width", "2px");
  await expect(clear).toHaveCSS("outline-offset", "2px");
  await expect(clear).toHaveCSS("outline-color", "rgb(20, 18, 13)");
  expect(await clear.boundingBox()).toEqual(before);
  await expectSettledTooltip(page, `${buttonTestID}-tooltip`);
  const focusScreenshot = testInfo.outputPath(`${surface}-clear-focus.png`);
  await page.screenshot({ path: focusScreenshot });
  await testInfo.attach(`${surface}-clear-focus`, {
    path: focusScreenshot,
    contentType: "image/png",
  });

  return [hoverScreenshot, focusScreenshot];
}

async function attachManifest(
  testInfo: TestInfo,
  surface: "history" | "sidebar",
  screenshots: string[],
) {
  const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const source = await readFile(
    path.resolve(__dirname, "../../src/components/ui/search-field.tsx"),
  );
  const spec = await readFile(__filename);
  const manifestPath = testInfo.outputPath(`${surface}-clear-manifest.json`);
  await writeFile(
    manifestPath,
    JSON.stringify(
      {
        surface,
        sourceSha256: sha256(source),
        specSha256: sha256(spec),
        screenshots: await Promise.all(
          screenshots.map(async (screenshotPath) => ({
            path: screenshotPath,
            sha256: sha256(await readFile(screenshotPath)),
          })),
        ),
        assertions: [
          "English Clear search accessible name and tooltip match",
          "opaque tooltip stays within the viewport",
          "natural Tab focus has neutral 2px outline and 2px offset",
          "clear empties the query and removes the button and tooltip",
        ],
      },
      null,
      2,
    ),
  );
  await testInfo.attach(`${surface}-clear-manifest`, {
    path: manifestPath,
    contentType: "application/json",
  });
}

for (const theme of ["Light", "Dark"] as const) {
  test(`Settings search clear has a ${theme.toLowerCase()} tooltip and keyboard focus ring`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 760, height: 740 });
    await gotoAppShell(page);
    await openSettings(page);
    await setTheme(page, theme);

    const filter = page.getByTestId("settings-nav-filter");
    const clear = page.getByTestId(clearTestID);
    const tooltip = page.getByTestId(tooltipTestID);
    await filter.fill("theme");
    await expect(clear).toHaveAccessibleName("Clear filter");
    const before = await clear.boundingBox();
    expect(before).not.toBeNull();

    await clear.hover();
    await expectSettledTooltip(page);
    const hoverScreenshot = testInfo.outputPath(`search-clear-${theme.toLowerCase()}-hover.png`);
    await page.screenshot({ path: hoverScreenshot });
    await testInfo.attach(`search-clear-${theme.toLowerCase()}-hover`, {
      path: hoverScreenshot,
      contentType: "image/png",
    });
    await expect(tooltip.getByText("Clear filter", { exact: true })).toBeVisible();
    const tooltipBox = await tooltip.boundingBox();
    expect(tooltipBox).not.toBeNull();
    expect(tooltipBox!.x).toBeGreaterThanOrEqual(8);
    expect(tooltipBox!.x + tooltipBox!.width).toBeLessThanOrEqual(752);
    expect(tooltipBox!.y).toBeGreaterThanOrEqual(8);
    expect(tooltipBox!.y + tooltipBox!.height).toBeLessThanOrEqual(732);
    await expect(tooltip).toHaveCSS(
      "background-color",
      theme === "Light" ? "rgb(241, 244, 235)" : "rgb(42, 37, 25)",
    );
    await expect(tooltip.getByText("Clear filter", { exact: true })).toHaveCSS(
      "color",
      theme === "Light" ? "rgb(20, 18, 13)" : "rgb(250, 253, 247)",
    );
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
    await filter.click();
    await page.keyboard.press("Tab");
    await expect(clear).toBeFocused();
    await expect(clear).toHaveCSS("outline-style", "solid");
    await expect(clear).toHaveCSS("outline-width", "2px");
    await expect(clear).toHaveCSS("outline-offset", "2px");
    await expect(clear).toHaveCSS(
      "outline-color",
      theme === "Light" ? "rgb(20, 18, 13)" : "rgb(250, 253, 247)",
    );
    expect(await clear.boundingBox()).toEqual(before);
    await expectSettledTooltip(page);
    const focusScreenshot = testInfo.outputPath(`search-clear-${theme.toLowerCase()}-focus.png`);
    await page.screenshot({ path: focusScreenshot });
    await testInfo.attach(`search-clear-${theme.toLowerCase()}-focus`, {
      path: focusScreenshot,
      contentType: "image/png",
    });
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(clear).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(tooltip).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(clear).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(filter).toHaveValue("");
    await expect(clear).toHaveCount(0);
    await expect(tooltip).toHaveCount(0);

    await filter.fill("theme");
    await page.keyboard.press("Tab");
    await expect(clear).toBeFocused();
    await page.keyboard.press("Space");
    await expect(filter).toHaveValue("");
    await expect(clear).toHaveCount(0);

    await filter.fill("theme");
    await clear.click();
    await expect(filter).toHaveValue("");
    await expect(clear).toHaveCount(0);
  });
}

test("History clear search shows shared tooltip and clears with Enter", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  await gotoAppShell(page);
  await openSessions(page);

  const input = page.getByTestId("sessions-search-input");
  await expect(input).toBeVisible({ timeout: 30_000 });
  await input.fill("si02-history-clear-0791-no-match");
  const screenshots = await verifyClearPresentation(
    page,
    "sessions-search-input",
    "sessions-search-clear",
    "history",
    testInfo,
  );
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("");
  await expect(page.getByTestId("sessions-search-clear")).toHaveCount(0);
  await expect(page.getByTestId("sessions-search-clear-tooltip")).toHaveCount(0);
  await attachManifest(testInfo, "history", screenshots);
});

test("Wide sidebar clear search shows shared tooltip and clears with Space and pointer", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  const seeded = await seedWorkspace({ repoPrefix: "si02-sidebar-clear-", git: false });
  try {
    await gotoAppShell(page);
    const input = page.getByTestId("sidebar-project-query").filter({ visible: true });
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill("si02-sidebar-clear-0791-no-match");
    const screenshots = await verifyClearPresentation(
      page,
      "sidebar-project-query",
      "sidebar-project-query-clear",
      "sidebar",
      testInfo,
    );
    await page.keyboard.press("Space");
    await expect(input).toHaveValue("");
    await expect(page.getByTestId("sidebar-project-query-clear")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-project-query-clear-tooltip")).toHaveCount(0);

    await input.fill("si02-sidebar-clear-0791-pointer");
    await page.getByTestId("sidebar-project-query-clear").click();
    await expect(input).toHaveValue("");
    await expect(page.getByTestId("sidebar-project-query-clear")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-project-query-clear-tooltip")).toHaveCount(0);
    await attachManifest(testInfo, "sidebar", screenshots);
  } finally {
    await seeded.cleanup();
    const verifier = await connectSeedClient();
    try {
      const projects = await verifier.listProjects();
      expect(projects.projects.some((project) => project.projectId === seeded.projectId)).toBe(
        false,
      );
      const workspaces = await verifier.fetchWorkspaces();
      expect(workspaces.entries.some((workspace) => workspace.id === seeded.workspaceId)).toBe(
        false,
      );
    } finally {
      await verifier.close();
    }
    expect(existsSync(seeded.repoPath)).toBe(false);
  }
});

test.describe("compact Settings search clear", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps its accessible name and clears without a tooltip", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    const filter = page.getByTestId("settings-nav-filter");
    await filter.fill("theme");
    const clear = page.getByTestId(clearTestID);
    await expect(clear).toHaveAccessibleName("Clear filter");
    await clear.hover();
    await expect(page.getByTestId(tooltipTestID)).toHaveCount(0);
    await clear.click();
    await expect(filter).toHaveValue("");
    await expect(clear).toHaveCount(0);
  });
});
