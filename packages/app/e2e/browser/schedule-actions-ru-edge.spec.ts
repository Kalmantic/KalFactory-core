import { stat, writeFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  connectSeedClient,
  seedWorkspace,
  type SeededWorkspace,
} from "../support/helpers/seed-client";
import { buildSchedulesRoute } from "../../src/utils/host-routes";

const VIEWPORT = { width: 751, height: 480 };
const LABEL = "Действия с расписанием";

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
  scheduleList(): Promise<{ schedules: Array<{ id: string }>; error: string | null }>;
}

async function seedSchedule(workspace: SeededWorkspace, name: string): Promise<string> {
  const client = workspace.client as unknown as ScheduleSeedClient;
  const result = await client.scheduleCreate({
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
  throw new Error("Russian Schedule actions trigger was not reachable by natural Tab");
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

async function inspectTooltip(label: Locator) {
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
    if (!surface) throw new Error("Russian Schedule tooltip has no painted surface");
    const surfaceBox = surface.getBoundingClientRect();
    const textBox = element.getBoundingClientRect();
    return {
      text: element.textContent?.trim() ?? "",
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
      fontSize: getComputedStyle(element).fontSize,
      surface: {
        x: surfaceBox.x,
        y: surfaceBox.y,
        right: surfaceBox.right,
        bottom: surfaceBox.bottom,
      },
      textBox: { x: textBox.x, y: textBox.y, right: textBox.right, bottom: textBox.bottom },
    };
  });
}

async function placeRowAtEdge(page: Page, scheduleId: string): Promise<Locator> {
  const row = page.getByTestId(`schedule-row-${scheduleId}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.scrollIntoViewIfNeeded();
  await page.mouse.move(600, 350);
  await page.mouse.wheel(0, 1600);
  await row.scrollIntoViewIfNeeded();
  return row;
}

test("Russian 21px Schedule actions tooltip stays readable at the right and bottom edge", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const daemonPort = getE2EDaemonPort();
  expect(daemonPort).not.toBe(6767);
  const forbiddenPortAttempts: string[] = [];
  page.on("request", (request) => {
    if (/:(6767)\b/.test(request.url())) forbiddenPortAttempts.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (/:(6767)\b/.test(socket.url())) forbiddenPortAttempts.push(socket.url());
  });

  const workspace = await seedWorkspace({ repoPrefix: "schedule-actions-ru-edge-" });
  const client = workspace.client as unknown as ScheduleSeedClient;
  const scheduleIds: string[] = [];
  const observations: unknown[] = [];
  const cleanup = {
    deleteErrors: [] as string[],
    matchingScheduleIds: null as string[] | null,
    workspaceCleanupReturned: false,
    projectIdsAfterCleanup: null as string[] | null,
    workspaceIdsAfterCleanup: null as string[] | null,
    repoStat: null as "ENOENT" | "present" | null,
    errors: [] as string[],
  };

  try {
    for (let index = 0; index < 5; index += 1) {
      scheduleIds.push(
        await seedSchedule(workspace, `Russian edge schedule ${index} ${Date.now()}`),
      );
    }
    await page.setViewportSize(VIEWPORT);
    await page.goto(buildSchedulesRoute());

    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
        localStorage.setItem(
          key,
          JSON.stringify({ ...current, language: "ru", theme: nextTheme, uiBaseFontSize: 21 }),
        );
      }, theme);
      await page.reload();

      const row = await placeRowAtEdge(page, scheduleIds[0]!);
      const kebab = page.getByTestId(`schedule-kebab-${scheduleIds[0]}`);
      const tooltip = page.locator("#overlay-root").getByText(LABEL, { exact: true });
      const menuEdit = page.getByTestId(`schedule-menu-edit-${scheduleIds[0]}`);
      await expect(kebab).toBeVisible();
      await expect(kebab).toHaveAttribute("aria-label", LABEL);
      const triggerBox = await kebab.boundingBox();
      const rowBox = await row.boundingBox();
      if (!triggerBox || !rowBox) throw new Error("Schedule row or action has no bounds");
      const rowTitleFontSize = await row.evaluate((element) => {
        const title = Array.from(element.querySelectorAll("*")).find(
          (candidate) =>
            candidate.children.length === 0 &&
            candidate.textContent?.startsWith("Russian edge schedule "),
        );
        if (!title) throw new Error("Schedule title is absent from the rendered row");
        return getComputedStyle(title).fontSize;
      });
      expect(rowTitleFontSize).toBe("21px");
      expect(triggerBox.x + triggerBox.width).toBeGreaterThan(650);
      expect(triggerBox.y + triggerBox.height).toBeGreaterThan(380);
      expect(triggerBox.y + triggerBox.height).toBeLessThanOrEqual(VIEWPORT.height);

      await kebab.hover();
      await expect(tooltip).toBeVisible();
      await expect.poll(async () => (await inspectTooltip(tooltip)).opacity).toBe(1);
      const hover = await inspectTooltip(tooltip);
      expect(hover.text).toBe(LABEL);
      expect(contrastRatio(hover.color, hover.background)).toBeGreaterThanOrEqual(4.5);
      expect(hover.surface.x).toBeGreaterThanOrEqual(0);
      expect(hover.surface.y).toBeGreaterThanOrEqual(0);
      expect(hover.surface.right).toBeLessThanOrEqual(VIEWPORT.width);
      expect(hover.surface.bottom).toBeLessThanOrEqual(triggerBox.y);
      expect(hover.textBox.x).toBeGreaterThanOrEqual(hover.surface.x);
      expect(hover.textBox.right).toBeLessThanOrEqual(hover.surface.right);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-ru-21-edge-hover.png`) });
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);

      await page.mouse.move(4, 4);
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await tabTo(page, kebab);
      await expect(tooltip).toBeVisible();
      await expect.poll(async () => (await inspectTooltip(tooltip)).opacity).toBe(1);
      const focus = await inspectTooltip(tooltip);
      expect(focus.text).toBe(LABEL);
      expect(focus.surface.x).toBeGreaterThanOrEqual(0);
      expect(focus.surface.right).toBeLessThanOrEqual(VIEWPORT.width);
      expect(focus.surface.bottom).toBeLessThanOrEqual(triggerBox.y);
      expect(contrastRatio(focus.color, focus.background)).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-ru-21-edge-focus.png`) });

      await kebab.click();
      await expect(menuEdit).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menuEdit).toHaveCount(0);
      await page.waitForTimeout(550);
      await expect(tooltip).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-ru-21-edge-menu-closed.png`) });
      observations.push({ theme, triggerBox, rowBox, rowTitleFontSize, hover, focus });
    }
  } finally {
    for (const id of scheduleIds) {
      try {
        const result = await client.scheduleDelete({ id });
        if (result.error) cleanup.deleteErrors.push(`${id}: ${result.error}`);
      } catch (error) {
        cleanup.deleteErrors.push(`${id}: ${String(error)}`);
      }
    }
    try {
      const list = await client.scheduleList();
      if (list.error) cleanup.errors.push(`scheduleList: ${list.error}`);
      cleanup.matchingScheduleIds = list.schedules
        .filter((schedule) => scheduleIds.includes(schedule.id))
        .map((schedule) => schedule.id);
    } catch (error) {
      cleanup.errors.push(`scheduleList: ${String(error)}`);
    }
    try {
      await workspace.cleanup();
      cleanup.workspaceCleanupReturned = true;
    } catch (error) {
      cleanup.errors.push(`workspace.cleanup: ${String(error)}`);
    }
    try {
      const observer = await connectSeedClient();
      try {
        const projects = await observer.listProjects();
        cleanup.projectIdsAfterCleanup = projects.projects
          .filter((project) => project.projectId === workspace.projectId)
          .map((project) => project.projectId);
        const workspaces = await observer.fetchWorkspaces();
        cleanup.workspaceIdsAfterCleanup = workspaces.entries
          .filter(
            (entry) =>
              entry.projectId === workspace.projectId || entry.id === workspace.workspaceId,
          )
          .map((entry) => entry.id);
      } finally {
        await observer.close();
      }
    } catch (error) {
      cleanup.errors.push(`public project/workspace reads: ${String(error)}`);
    }
    try {
      await stat(workspace.repoPath);
      cleanup.repoStat = "present";
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        cleanup.repoStat = "ENOENT";
      } else {
        cleanup.errors.push(`repo stat: ${String(error)}`);
      }
    }
    await writeFile(
      testInfo.outputPath("ru-edge-manifest.json"),
      `${JSON.stringify({ daemonPort, forbiddenPortAttempts, scheduleIds, observations, cleanup }, null, 2)}\n`,
    );
    expect(cleanup.deleteErrors).toEqual([]);
    expect(cleanup.matchingScheduleIds).toEqual([]);
    expect(cleanup.workspaceCleanupReturned).toBe(true);
    expect(cleanup.projectIdsAfterCleanup).toEqual([]);
    expect(cleanup.workspaceIdsAfterCleanup).toEqual([]);
    expect(cleanup.repoStat).toBe("ENOENT");
    expect(cleanup.errors).toEqual([]);
    expect(forbiddenPortAttempts).toEqual([]);
  }
});
