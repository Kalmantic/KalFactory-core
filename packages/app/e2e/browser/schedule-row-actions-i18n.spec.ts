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

interface LocaleObservation {
  language: string;
  expectedLabel: string;
  ariaLabel: string | null;
  hoverTooltip: string | null;
  focusTooltip: string | null;
  tooltipWhileMenuOpen: number;
  compactAriaLabel: string | null;
  compactTooltipCount: number;
  screenshots: string[];
}

interface CleanupObservation {
  scheduleDeleteResult: { error: string | null } | null;
  scheduleListResult: { error: string | null; matchingIds: string[] } | null;
  workspaceCleanupReturned: boolean;
  projectIdsAfterCleanup: string[] | null;
  workspaceIdsAfterCleanup: string[] | null;
  repoStat: "ENOENT" | "present" | null;
  errors: string[];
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
  throw new Error("Localized Schedule kebab was not reachable by natural Tab navigation");
}

test("Schedule actions label matches the visible tooltip in Spanish and Japanese", async ({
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
  const workspace = await seedWorkspace({ repoPrefix: "schedule-actions-i18n-" });
  const name = `Localized Schedule actions ${Date.now()}`;
  let scheduleId: string | null = null;
  const observations: LocaleObservation[] = [];
  const cleanup: CleanupObservation = {
    scheduleDeleteResult: null,
    scheduleListResult: null,
    workspaceCleanupReturned: false,
    projectIdsAfterCleanup: null,
    workspaceIdsAfterCleanup: null,
    repoStat: null,
    errors: [],
  };

  try {
    scheduleId = await seedSchedule(workspace, name);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(buildSchedulesRoute());

    for (const { language, label } of [
      { language: "es", label: "Acciones del horario" },
      { language: "ja", label: "スケジュールの操作" },
    ]) {
      await page.evaluate((nextLanguage) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ language: nextLanguage }));
      }, language);
      await page.reload();

      const kebab = page.getByTestId(`schedule-kebab-${scheduleId}`);
      const tooltip = page.locator("#overlay-root").getByText(label, { exact: true });
      const menuEdit = page.getByTestId(`schedule-menu-edit-${scheduleId}`);
      await expect(kebab).toBeVisible({ timeout: 30_000 });
      await expect(kebab).toHaveAttribute("aria-label", label);
      const ariaLabel = await kebab.getAttribute("aria-label");

      await kebab.hover();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(label);
      const hoverTooltip = await tooltip.textContent();
      expect(hoverTooltip).toBe(ariaLabel);
      const hoverScreenshot = testInfo.outputPath(`${language}-wide-hover.png`);
      await page.screenshot({ path: hoverScreenshot });
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);

      await page.mouse.move(4, 4);
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await tabTo(page, kebab);
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(label);
      const focusTooltip = await tooltip.textContent();
      expect(focusTooltip).toBe(ariaLabel);
      const focusScreenshot = testInfo.outputPath(`${language}-wide-focus.png`);
      await page.screenshot({ path: focusScreenshot });

      await kebab.click();
      await expect(menuEdit).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      const tooltipWhileMenuOpen = await tooltip.count();
      const menuScreenshot = testInfo.outputPath(`${language}-wide-menu-open.png`);
      await page.screenshot({ path: menuScreenshot });
      await page.keyboard.press("Escape");
      await expect(menuEdit).toHaveCount(0);
      await expect(tooltip).toHaveCount(0);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      const compactKebab = page.getByTestId(`schedule-kebab-${scheduleId}`);
      await expect(compactKebab).toHaveAttribute("aria-label", label);
      const compactAriaLabel = await compactKebab.getAttribute("aria-label");
      await compactKebab.hover();
      await page.waitForTimeout(550);
      await expect(page.locator("#overlay-root").getByText(label, { exact: true })).toHaveCount(0);
      const compactTooltipCount = await page
        .locator("#overlay-root")
        .getByText(label, { exact: true })
        .count();
      const compactScreenshot = testInfo.outputPath(`${language}-compact.png`);
      await page.screenshot({ path: compactScreenshot });
      observations.push({
        language,
        expectedLabel: label,
        ariaLabel,
        hoverTooltip,
        focusTooltip,
        tooltipWhileMenuOpen,
        compactAriaLabel,
        compactTooltipCount,
        screenshots: [hoverScreenshot, focusScreenshot, menuScreenshot, compactScreenshot],
      });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  } finally {
    if (scheduleId) {
      const client = workspace.client as unknown as ScheduleSeedClient;
      try {
        cleanup.scheduleDeleteResult = await client.scheduleDelete({ id: scheduleId });
      } catch (error) {
        cleanup.errors.push(`scheduleDelete: ${String(error)}`);
      }
      try {
        const list = await client.scheduleList();
        cleanup.scheduleListResult = {
          error: list.error,
          matchingIds: list.schedules
            .filter((schedule) => schedule.id === scheduleId)
            .map((row) => row.id),
        };
      } catch (error) {
        cleanup.errors.push(`scheduleList: ${String(error)}`);
      }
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
      testInfo.outputPath("si02-receipt.json"),
      `${JSON.stringify({ daemonPort, forbiddenPortAttempts, scheduleId, projectId: workspace.projectId, workspaceId: workspace.workspaceId, repoPath: workspace.repoPath, cleanup, observations }, null, 2)}\n`,
    );
    expect(cleanup.errors).toEqual([]);
    expect(cleanup.scheduleDeleteResult).toMatchObject({ error: null });
    expect(cleanup.scheduleListResult).toEqual({ error: null, matchingIds: [] });
    expect(cleanup.workspaceCleanupReturned).toBe(true);
    expect(cleanup.projectIdsAfterCleanup).toEqual([]);
    expect(cleanup.workspaceIdsAfterCleanup).toEqual([]);
    expect(cleanup.repoStat).toBe("ENOENT");
    expect(forbiddenPortAttempts).toEqual([]);
  }
});
