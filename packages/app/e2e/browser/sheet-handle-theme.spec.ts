import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "../support/fixtures";
import { seedWorkspace } from "../support/helpers/seed-client";
import { buildSchedulesRoute } from "../../src/utils/host-routes";

const COMPACT_VIEWPORT = { width: 390, height: 844 };
const APP_SETTINGS_KEY = "@openkals:app-settings";

interface Paint {
  indicator: string;
  sheet: string;
  indicatorBounds: { width: number; height: number };
}

function contrastRatio(first: string, second: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Expected RGB color: ${color}`);
    const [red, green, blue] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return red! * 0.2126 + green! * 0.7152 + blue! * 0.0722;
  };
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

async function compactSheetHandlePaint(page: Page): Promise<Paint> {
  const handle = page.getByRole("slider", { name: "Bottom sheet handle" }).last();
  await expect(handle).toBeVisible();
  return handle.evaluate((element) => {
    const indicator = element.firstElementChild;
    if (!(indicator instanceof HTMLElement)) {
      throw new Error("Compact sheet indicator is absent");
    }
    const bounds = indicator.getBoundingClientRect();
    const centerX = bounds.x + bounds.width / 2;
    const centerY = bounds.y + bounds.height / 2;
    let sheet: HTMLElement | null = null;
    for (
      let ancestor = element.parentElement;
      ancestor && !sheet;
      ancestor = ancestor.parentElement
    ) {
      for (const sibling of ancestor.children) {
        if (!(sibling instanceof HTMLElement) || sibling.contains(element)) continue;
        const background = getComputedStyle(sibling).backgroundColor;
        if (background === "transparent" || background === "rgba(0, 0, 0, 0)") continue;
        const frame = sibling.getBoundingClientRect();
        if (
          frame.width > 0 &&
          frame.height > 0 &&
          centerX >= frame.left &&
          centerX <= frame.right &&
          centerY >= frame.top &&
          centerY <= frame.bottom
        ) {
          sheet = sibling;
          break;
        }
      }
    }
    if (!sheet) throw new Error("Painted compact sheet background behind handle is absent");
    return {
      indicator: getComputedStyle(indicator).backgroundColor,
      sheet: getComputedStyle(sheet).backgroundColor,
      indicatorBounds: { width: bounds.width, height: bounds.height },
    };
  });
}

test("compact sheet handle follows live light and dark appearance", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize(COMPACT_VIEWPORT);
  await page.emulateMedia({ colorScheme: "light" });
  const workspace = await seedWorkspace({ repoPrefix: "sheet-handle-theme-" });
  try {
    await page.goto(buildSchedulesRoute());
    await expect(page.getByRole("button", { name: "New schedule" })).toBeVisible();
    expect(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme,
        APP_SETTINGS_KEY,
      ),
    ).toBe("auto");

    const audit: Array<{ mode: string; paint: Paint; contrast: number }> = [];
    for (const [mode, indicator, background] of [
      ["light", "rgb(102, 106, 92)", "rgb(241, 244, 235)"],
      ["dark", "rgb(163, 157, 138)", "rgb(42, 37, 25)"],
      ["light-return", "rgb(102, 106, 92)", "rgb(241, 244, 235)"],
    ] as const) {
      await page.emulateMedia({ colorScheme: mode === "dark" ? "dark" : "light" });
      const createSchedule = page.getByRole("button", { name: "New schedule" });
      await expect(createSchedule).toBeVisible();
      await createSchedule.click();
      const sheet = page.getByTestId("schedule-form-sheet");
      await expect(sheet).toBeVisible();
      const header = sheet.getByText("New schedule", { exact: true });
      await expect
        .poll(async () => (await header.boundingBox())?.y ?? Number.POSITIVE_INFINITY)
        .toBeLessThan(COMPACT_VIEWPORT.height / 2);
      const headerBounds = await header.boundingBox();
      if (!headerBounds) throw new Error("Schedule sheet header has no rendered bounds");
      expect(headerBounds.y).toBeGreaterThanOrEqual(0);
      expect(headerBounds.y + headerBounds.height).toBeLessThan(COMPACT_VIEWPORT.height / 2);
      await expect
        .poll(() => compactSheetHandlePaint(page))
        .toMatchObject({
          indicator,
          sheet: background,
        });
      const paint = await compactSheetHandlePaint(page);
      const contrast = contrastRatio(paint.indicator, paint.sheet);
      expect(paint.indicatorBounds.width).toBeGreaterThan(0);
      expect(paint.indicatorBounds.height).toBeGreaterThan(0);
      expect(contrast).toBeGreaterThanOrEqual(3);
      audit.push({ mode, paint, contrast });
      await page.screenshot({ path: testInfo.outputPath(`compact-sheet-handle-${mode}.png`) });
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).not.toBeVisible();
    }

    expect(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme,
        APP_SETTINGS_KEY,
      ),
    ).toBe("auto");
    const auditPath = testInfo.outputPath("compact-sheet-handle-theme-audit.json");
    await writeFile(auditPath, `${JSON.stringify(audit, null, 2)}\n`);
    await testInfo.attach("compact-sheet-handle-theme-audit", {
      path: auditPath,
      contentType: "application/json",
    });
  } finally {
    await workspace.cleanup();
  }
});
