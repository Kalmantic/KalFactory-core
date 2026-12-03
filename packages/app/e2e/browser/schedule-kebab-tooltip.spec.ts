import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { buildSchedulesRoute } from "../../src/utils/host-routes";

interface ScheduleSeedClient {
  scheduleCreate(input: {
    prompt: string;
    name: string;
    cadence: { type: "cron"; expression: string };
    target: {
      type: "new-agent";
      config: { provider: "mock"; cwd: string; model: string; modeId: string; title: string };
    };
    runOnCreate: boolean;
  }): Promise<{ schedule: { id: string } | null; error: string | null }>;
  scheduleDelete(input: { id: string }): Promise<{ error: string | null }>;
}

async function seedSchedule(workspace: SeededWorkspace, name: string): Promise<string> {
  const result = await (workspace.client as unknown as ScheduleSeedClient).scheduleCreate({
    prompt: "Say hello from the scheduled agent.",
    name,
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "mock",
        cwd: workspace.repoPath,
        model: "ten-second-stream",
        modeId: "load-test",
        title: name,
      },
    },
    runOnCreate: false,
  });
  if (!result.schedule) throw new Error(result.error ?? "Failed to seed schedule");
  return result.schedule.id;
}

async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 80; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Schedule kebab was not reachable by natural Tab navigation");
}

function contrastRatio(foreground: string, background: string): number {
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
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

async function tooltipPaint(label: Locator) {
  return label.evaluate((element) => {
    let surface: Element | null = element;
    let opacity = 1;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
    }
    while (surface) {
      const background = getComputedStyle(surface).backgroundColor;
      if (background !== "transparent" && background !== "rgba(0, 0, 0, 0)") break;
      surface = surface.parentElement;
    }
    if (!surface) throw new Error("Schedule tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      opacity,
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
    };
  });
}

async function expectPaintedTooltip(
  label: Locator,
  trigger: Locator,
  viewport: {
    width: number;
    height: number;
  },
): Promise<void> {
  await expect(label).toBeVisible();
  await expect.poll(async () => (await tooltipPaint(label)).opacity).toBe(1);
  const paint = await tooltipPaint(label);
  const triggerBox = await trigger.boundingBox();
  if (!triggerBox) throw new Error("Schedule kebab has no bounds");
  expect(contrastRatio(paint.color, paint.background)).toBeGreaterThanOrEqual(4.5);
  expect(paint.rect.x).toBeGreaterThanOrEqual(0);
  expect(paint.rect.y).toBeGreaterThanOrEqual(0);
  expect(paint.rect.right).toBeLessThanOrEqual(viewport.width);
  expect(paint.rect.bottom).toBeLessThanOrEqual(viewport.height);
  expect(paint.rect.bottom).toBeLessThanOrEqual(triggerBox.y);
  expect(Math.abs(paint.rect.right - (triggerBox.x + triggerBox.width))).toBeLessThanOrEqual(2);
}

test("schedule actions tooltip behaves across theme, keyboard, menu, and compact width", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const workspace = await seedWorkspace({ repoPrefix: "schedule-kebab-tooltip-" });
  const name = `Schedule tooltip ${Date.now()}`;
  let scheduleId: string | null = null;

  try {
    scheduleId = await seedSchedule(workspace, name);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(buildSchedulesRoute());

    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: value }));
      }, theme);
      await page.reload();

      const row = page.getByTestId(`schedule-row-${scheduleId}`);
      const kebab = page.getByTestId(`schedule-kebab-${scheduleId}`);
      const tooltip = page.locator("#overlay-root").getByText("Schedule actions", { exact: true });
      const menuEdit = page.getByTestId(`schedule-menu-edit-${scheduleId}`);
      const formSheet = page.getByTestId("schedule-form-sheet");
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(kebab).toBeVisible({ timeout: 30_000 });
      await expect(kebab).toHaveAttribute("aria-label", "Schedule actions");
      const triggerBox = await kebab.boundingBox();
      if (!triggerBox) throw new Error("Schedule kebab has no initial bounds");

      await kebab.hover();
      await expectPaintedTooltip(tooltip, kebab, { width: 1280, height: 900 });
      expect(await kebab.boundingBox()).toEqual(triggerBox);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-hover.png`) });
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);

      await page.mouse.move(4, 4);
      await expect(tooltip).toHaveCount(0);
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await tabTo(page, kebab);
      await expectPaintedTooltip(tooltip, kebab, { width: 1280, height: 900 });
      expect(await kebab.boundingBox()).toEqual(triggerBox);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-focus.png`) });
      await page.keyboard.press("Tab");
      await expect(tooltip).toHaveCount(0);

      await kebab.hover();
      await kebab.click();
      await expect(menuEdit).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menuEdit).toHaveCount(0);
      await expect(tooltip).toHaveCount(0);
      await page.waitForTimeout(550);
      await expect(tooltip).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-parked-after-escape.png`) });

      await kebab.click();
      await expect(menuEdit).toBeVisible();
      await menuEdit.hover();
      await page.mouse.click(4, 4);
      await expect(menuEdit).toHaveCount(0);
      await page.waitForTimeout(550);
      await expect(tooltip).toHaveCount(0);
      await kebab.hover();
      await expectPaintedTooltip(tooltip, kebab, { width: 1280, height: 900 });

      await kebab.focus();
      await page.keyboard.press("Enter");
      await expect(menuEdit).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      await expect(formSheet).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menuEdit).toHaveCount(0);
      await page.waitForTimeout(550);
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Tab");
      await expect(kebab).not.toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(kebab).toBeFocused();
      await expectPaintedTooltip(tooltip, kebab, { width: 1280, height: 900 });
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);

      await kebab.click();
      await expect(menuEdit).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      await menuEdit.click();
      await expect(formSheet).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(formSheet).toHaveCount(0);

      await row.click();
      await expect(formSheet).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(formSheet).toHaveCount(0);
      expect(await kebab.boundingBox()).toEqual(triggerBox);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const compactRow = page.getByTestId(`schedule-row-${scheduleId}`);
    const compactKebab = page.getByTestId(`schedule-kebab-${scheduleId}`);
    const compactTooltip = page
      .locator("#overlay-root")
      .getByText("Schedule actions", { exact: true });
    const compactMenuEdit = page.getByTestId(`schedule-menu-edit-${scheduleId}`);
    const compactFormSheet = page.getByTestId("schedule-form-sheet");
    await expect(compactRow).toBeVisible({ timeout: 30_000 });
    await expect(compactKebab).toHaveAttribute("aria-label", "Schedule actions");
    await compactKebab.hover();
    await page.waitForTimeout(550);
    await expect(compactTooltip).toHaveCount(0);
    await compactKebab.click();
    await expect(compactMenuEdit).toBeVisible();
    await expect(compactTooltip).toHaveCount(0);
    await compactMenuEdit.click();
    await expect(compactFormSheet).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(compactFormSheet).toHaveCount(0);
  } finally {
    if (scheduleId) {
      await (workspace.client as unknown as ScheduleSeedClient)
        .scheduleDelete({ id: scheduleId })
        .catch(() => undefined);
    }
    await workspace.cleanup();
  }
});
