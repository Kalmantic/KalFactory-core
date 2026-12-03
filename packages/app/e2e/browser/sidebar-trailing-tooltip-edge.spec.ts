import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { gotoAppShell } from "../support/helpers/app";
import { gotoWorkspace } from "../support/helpers/launcher";
import { ensureSidePanel } from "../support/helpers/workspace-tabs";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectanglesOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Expected RGB color: ${color}`);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

async function paintedTooltip(tooltipLabel: Locator): Promise<{
  rect: Rect;
  color: string;
  background: string;
  effectiveOpacity: number;
}> {
  return tooltipLabel.evaluate((element) => {
    let painted: Element | null = element;
    let effectiveOpacity = 1;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const opacity = Number.parseFloat(getComputedStyle(ancestor).opacity);
      if (!Number.isFinite(opacity)) throw new Error("Tooltip ancestor has invalid opacity");
      effectiveOpacity *= opacity;
    }
    while (painted) {
      const background = getComputedStyle(painted).backgroundColor;
      if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") break;
      painted = painted.parentElement;
    }
    if (!painted) throw new Error("Tooltip has no painted surface");
    const rect = painted.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      color: getComputedStyle(element).color,
      background: getComputedStyle(painted).backgroundColor,
      effectiveOpacity,
    };
  });
}

test("Side panel trailing Maximize tooltip shifts inside the desktop viewport", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "tooltip-edge-" });
  const observations: Array<{
    theme: "light" | "dark";
    viewport: { width: number; height: number };
    trigger: Rect;
    adjacent: Rect;
    tooltip: Rect;
    idealCenteredX: number;
    contrast: number;
    hoverOpacity: number;
    focusOpacity: number;
  }> = [];

  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });

  try {
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 751, height: 480 },
      ]) {
        await page.setViewportSize(viewport);
        await gotoWorkspace(page, workspace.workspaceId);
        const panel = await ensureSidePanel(page);
        const trailingAction = panel.getByTestId("workspace-maximize-pane");
        const adjacentAction = panel.getByTestId("workspace-new-tab-menu-trigger");
        const tooltipLabel = page
          .locator("#overlay-root")
          .getByText("Maximize pane", { exact: true });
        await expect(trailingAction).toBeVisible();
        await expect(trailingAction).toHaveAttribute("aria-label", "Maximize pane");
        await expect(trailingAction).toHaveAttribute("role", "button");
        await expect(adjacentAction).toBeVisible();

        const trigger = await trailingAction.boundingBox();
        const adjacent = await adjacentAction.boundingBox();
        if (!trigger) throw new Error("Maximize action has no browser rect");
        if (!adjacent) throw new Error("Adjacent New tab action has no browser rect");
        // This actual trailing icon is 12px from the viewport edge in both widths.
        expect(viewport.width - (trigger.x + trigger.width)).toBeLessThanOrEqual(16);
        await trailingAction.hover();
        await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
          .toBeGreaterThanOrEqual(0.99);
        const painted = await paintedTooltip(tooltipLabel);
        expect(painted.effectiveOpacity).toBeGreaterThanOrEqual(0.99);
        const tooltip = painted.rect;
        const contrast = contrastRatio(painted.color, painted.background);
        const idealCenteredX = trigger.x + (trigger.width - tooltip.width) / 2;
        // The requested centered placement would cross the right 8px safe margin.
        expect(idealCenteredX + tooltip.width).toBeGreaterThan(viewport.width - 8);
        expect(idealCenteredX - tooltip.x).toBeGreaterThan(8);
        expect(tooltip.x).toBeGreaterThanOrEqual(8);
        // RN Web's translated surface may land on a half-pixel after the 8px clamp.
        expect(tooltip.x + tooltip.width).toBeLessThanOrEqual(viewport.width - 7.5);
        expect(tooltip.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
        expect(tooltip.y + tooltip.height).toBeLessThanOrEqual(viewport.height - 8);
        expect(rectanglesOverlap(tooltip, trigger)).toBe(false);
        expect(rectanglesOverlap(tooltip, adjacent)).toBe(false);
        expect(contrast, `${theme}/${viewport.width} tooltip contrast`).toBeGreaterThanOrEqual(7);
        await page.screenshot({
          path: testInfo.outputPath(`${theme}-${viewport.width}-hover.png`),
        });

        await page.mouse.move(0, 0);
        await expect(tooltipLabel).toHaveCount(0);
        await trailingAction.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(trailingAction).toBeFocused();
        await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
          .toBeGreaterThanOrEqual(0.99);
        const focusPainted = await paintedTooltip(tooltipLabel);
        expect(focusPainted.effectiveOpacity).toBeGreaterThanOrEqual(0.99);
        const focusTooltip = focusPainted.rect;
        expect(focusTooltip.x).toBeGreaterThanOrEqual(8);
        expect(focusTooltip.x + focusTooltip.width).toBeLessThanOrEqual(viewport.width - 7.5);
        expect(rectanglesOverlap(focusTooltip, trigger)).toBe(false);
        expect(rectanglesOverlap(focusTooltip, adjacent)).toBe(false);
        expect(contrastRatio(focusPainted.color, focusPainted.background)).toBeGreaterThanOrEqual(
          7,
        );
        observations.push({
          theme,
          viewport,
          trigger,
          adjacent,
          tooltip,
          idealCenteredX,
          contrast,
          hoverOpacity: painted.effectiveOpacity,
          focusOpacity: focusPainted.effectiveOpacity,
        });
        await page.screenshot({
          path: testInfo.outputPath(`${theme}-${viewport.width}-focus.png`),
        });
        await page.keyboard.press("Escape");
        await expect(tooltipLabel).toHaveCount(0);
        await expect(trailingAction).toBeFocused();
      }
    }
    await writeFile(
      testInfo.outputPath("tooltip-edge-geometry.json"),
      JSON.stringify(
        {
          boundary: "real Chrome → isolated daemon workspace Side panel",
          daemonPort: Number(getE2EDaemonPort()),
          target: "workspace-maximize-pane",
          requestedSide: "bottom",
          demonstratedAdjustment: "horizontal shift at right viewport edge",
          observations,
        },
        null,
        2,
      ),
    );
  } finally {
    await workspace.cleanup();
  }
});

test("focused side-panel tooltip follows its action when the window narrows", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "tooltip-resize-" });
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.workspaceId);
    const panel = await ensureSidePanel(page);
    const action = panel.getByTestId("workspace-maximize-pane");
    const tooltipLabel = page.locator("#overlay-root").getByText("Maximize pane", {
      exact: true,
    });
    await action.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(action).toBeFocused();
    await expect(tooltipLabel).toBeVisible();
    await expect
      .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
      .toBeGreaterThanOrEqual(0.99);

    await page.setViewportSize({ width: 751, height: 480 });
    await expect(action).toBeFocused();
    await expect(tooltipLabel).toBeVisible();
    await expect
      .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
      .toBeGreaterThanOrEqual(0.99);
    const actionRect = await action.boundingBox();
    if (!actionRect) throw new Error("Maximize action has no browser rect after resize");
    const painted = await paintedTooltip(tooltipLabel);
    const observation = {
      daemonPort: getE2EDaemonPort(),
      viewport: { width: 751, height: 480 },
      action: actionRect,
      tooltip: painted.rect,
      effectiveOpacity: painted.effectiveOpacity,
    };
    await writeFile(
      testInfo.outputPath("tooltip-resize-geometry.json"),
      JSON.stringify(observation, null, 2),
    );
    await page.screenshot({ path: testInfo.outputPath("tooltip-resize.png") });
    expect(painted.rect.x).toBeGreaterThanOrEqual(8);
    expect(painted.rect.x + painted.rect.width).toBeLessThanOrEqual(751 - 7.5);
    expect(rectanglesOverlap(painted.rect, actionRect)).toBe(false);
    expect(painted.rect.y).toBeGreaterThanOrEqual(actionRect.y + actionRect.height + 7);
  } finally {
    await workspace.cleanup();
  }
});

test("last project row tooltip flips above its action under measured bottom-edge pressure", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const workspaces = [];
  const viewport = { width: 751, height: 320 };
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const observations: Array<{
    theme: "light" | "dark";
    projectName: string;
    scroll: { top: number; height: number; clientHeight: number };
    row: Rect;
    trigger: Rect;
    adjacent: Rect;
    bottomGap: number;
    measuredTooltipHeight: number;
    tooltip: Rect;
    contrast: number;
    hoverOpacity: number;
    focusTooltip: Rect;
    focusContrast: number;
    focusOpacity: number;
    hoverScreenshotSha256: string;
    focusScreenshotSha256: string;
  }> = [];

  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "light", language: "ru", uiBaseFontSize: 21 }),
      );
    }
  });

  try {
    for (let index = 0; index < 8; index += 1) {
      workspaces.push(await seedWorkspace({ repoPrefix: `tooltip-last-project-${index}-` }));
    }

    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem(
            "@openkals:app-settings",
            JSON.stringify({ theme: "dark", language: "ru", uiBaseFontSize: 21 }),
          );
        });
      }
      await page.setViewportSize(viewport);
      await gotoAppShell(page);

      const rows = page.locator('[data-testid^="sidebar-project-row-"]');
      await expect(rows).toHaveCount(workspaces.length, { timeout: 30_000 });
      const lastRow = rows.last();
      const rowTestId = await lastRow.getAttribute("data-testid");
      if (!rowTestId) throw new Error("Last project has no test ID");
      const projectViewKey = rowTestId.replace("sidebar-project-row-", "");
      const seededProject = workspaces.find(
        (workspace) => projectEquivalenceViewKey(workspace.projectKey) === projectViewKey,
      );
      if (!seededProject) throw new Error(`No seeded project matches ${projectViewKey}`);
      const expandedWorkspaces = page.getByTestId(`sidebar-workspace-list-${projectViewKey}`);
      if (await expandedWorkspaces.count()) {
        await lastRow.click();
        await expect(expandedWorkspaces).toHaveCount(0);
      }
      const scroll = page.getByTestId("sidebar-project-workspace-list-scroll");
      await scroll.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await lastRow.scrollIntoViewIfNeeded();
      await lastRow.hover();

      const trigger = lastRow.getByTestId(`sidebar-project-new-worktree-${projectViewKey}`);
      const kebab = lastRow.getByTestId(`sidebar-project-kebab-${projectViewKey}`);
      const tooltipLabel = page
        .locator("#overlay-root")
        .getByText("Новое рабочее пространство", { exact: true });
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        `Создать новое рабочее пространство для ${seededProject.projectDisplayName}`,
      );
      await expect(kebab).toBeVisible();

      // Measure the rendered, localized tooltip before choosing a scroll position.
      // The production side resolver flips only when H <= G < H + offset(8) + padding(8).
      await trigger.hover();
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
        .toBeGreaterThanOrEqual(0.99);
      const measuredTooltipHeight = (await paintedTooltip(tooltipLabel)).rect.height;
      await page.mouse.move(0, 0);
      await expect(tooltipLabel).toHaveCount(0);

      const positionAtPressure = async (
        interaction: "hover" | "focus-prepared" | "focus",
        adjustScroll: boolean,
      ) => {
        const before = await trigger.boundingBox();
        if (!before) throw new Error("Last project action has no browser rect before scroll");
        if (adjustScroll) {
          const desiredGap = measuredTooltipHeight + 12;
          await scroll.evaluate(
            (element, delta) => {
              element.scrollTop -= delta;
            },
            viewport.height - (before.y + before.height) - desiredGap,
          );
        }
        const [row, action, adjacent, scrollRect, metrics] = await Promise.all([
          lastRow.boundingBox(),
          trigger.boundingBox(),
          kebab.boundingBox(),
          scroll.boundingBox(),
          scroll.evaluate((element) => ({
            top: element.scrollTop,
            height: element.scrollHeight,
            clientHeight: element.clientHeight,
          })),
        ]);
        if (!row || !action || !adjacent || !scrollRect) {
          throw new Error("Last project row, action, kebab, or scroller has no browser rect");
        }
        const bottomGap = viewport.height - (action.y + action.height);
        const pressure = {
          interaction,
          theme,
          viewport,
          measuredTooltipHeight,
          bottomGap,
          scroll: metrics,
          scrollRect,
          row,
          trigger: action,
          adjacent,
        };
        await writeFile(
          testInfo.outputPath(`${theme}-${interaction}-pressure.json`),
          `${JSON.stringify(pressure, null, 2)}\n`,
        );
        expect(
          row.y >= scrollRect.y - 0.5 &&
            row.y + row.height <= scrollRect.y + scrollRect.height + 0.5 &&
            action.y >= row.y &&
            action.y + action.height <= row.y + row.height,
          `${theme}/${interaction} last row and action must be fully visible: ${JSON.stringify(pressure)}`,
        ).toBe(true);
        expect(
          bottomGap >= measuredTooltipHeight &&
            bottomGap < measuredTooltipHeight + 16 &&
            action.y > bottomGap,
          `${theme}/${interaction} must force the bottom-to-top flip: ${JSON.stringify(pressure)}`,
        ).toBe(true);
        return { row, action, adjacent, bottomGap, scroll: metrics };
      };

      const hoverPressure = await positionAtPressure("hover", true);
      await lastRow.hover();
      await trigger.hover();
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
        .toBeGreaterThanOrEqual(0.99);
      const painted = await paintedTooltip(tooltipLabel);
      const contrast = contrastRatio(painted.color, painted.background);
      expect(contrast).toBeGreaterThanOrEqual(7);
      expect(painted.rect.y).toBeGreaterThanOrEqual(8);
      expect(painted.rect.y + painted.rect.height).toBeLessThanOrEqual(hoverPressure.action.y - 8);
      expect(painted.rect.x).toBeGreaterThanOrEqual(8);
      expect(painted.rect.x + painted.rect.width).toBeLessThanOrEqual(751 - 7.5);
      expect(rectanglesOverlap(painted.rect, hoverPressure.action)).toBe(false);
      expect(rectanglesOverlap(painted.rect, hoverPressure.adjacent)).toBe(false);
      const hoverScreenshot = await page.screenshot({
        path: testInfo.outputPath(`${theme}-last-project-hover.png`),
      });
      const hoverSettled = await paintedTooltip(tooltipLabel);
      expect(hoverSettled.rect).toEqual(painted.rect);

      await page.mouse.move(0, 0);
      await expect(tooltipLabel).toHaveCount(0);
      // Reach the real row by keyboard first. Tabbing through other rows may
      // scroll the list; set the pressure while this row owns focus and before
      // its trailing action opens a tooltip.
      let reverseTabSteps = 0;
      for (
        ;
        reverseTabSteps < 100 &&
        !(await lastRow.evaluate((element) => document.activeElement === element));
        reverseTabSteps += 1
      ) {
        await page.keyboard.press("Shift+Tab");
      }
      expect(
        reverseTabSteps,
        `${theme} natural reverse-Tab route to last project row`,
      ).toBeLessThan(100);
      await expect(lastRow).toBeFocused();
      await expect(tooltipLabel).toHaveCount(0);
      const focusPrepared = await positionAtPressure("focus-prepared", true);
      await page.keyboard.press("Tab");
      await expect(trigger).toBeFocused();
      // Tabbing across earlier project actions may leave their exit animations in the portal.
      await expect(tooltipLabel).toHaveCount(1, { timeout: 5_000 });
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).effectiveOpacity)
        .toBeGreaterThanOrEqual(0.99);
      const focusPressure = await positionAtPressure("focus", false);
      expect(focusPressure.scroll.top, `${theme} Tab must not move the prepared scroll`).toBe(
        focusPrepared.scroll.top,
      );
      expect(focusPressure.action, `${theme} trigger geometry must remain stable`).toEqual(
        focusPrepared.action,
      );
      await expect(tooltipLabel).toBeVisible();
      await expect
        .poll(
          async () => {
            const current = await paintedTooltip(tooltipLabel);
            return current.rect.y + current.rect.height;
          },
          { timeout: 3_000 },
        )
        .toBeLessThanOrEqual(focusPressure.action.y - 8);
      const focusPainted = await paintedTooltip(tooltipLabel);
      expect(focusPainted.rect.y).toBeGreaterThanOrEqual(8);
      expect(focusPainted.rect.y + focusPainted.rect.height).toBeLessThanOrEqual(
        focusPressure.action.y - 8,
      );
      expect(rectanglesOverlap(focusPainted.rect, focusPressure.action)).toBe(false);
      expect(rectanglesOverlap(focusPainted.rect, focusPressure.adjacent)).toBe(false);
      expect(focusPainted.rect.x).toBeGreaterThanOrEqual(8);
      expect(focusPainted.rect.x + focusPainted.rect.width).toBeLessThanOrEqual(751 - 7.5);
      const focusContrast = contrastRatio(focusPainted.color, focusPainted.background);
      expect(focusContrast).toBeGreaterThanOrEqual(7);
      const focusScreenshot = await page.screenshot({
        path: testInfo.outputPath(`${theme}-last-project-focus.png`),
      });
      const focusSettled = await paintedTooltip(tooltipLabel);
      expect(focusSettled.rect).toEqual(focusPainted.rect);

      // A focused tooltip stays open while its list scrolls. Its position must
      // follow the still-visible action rather than remain at the old viewport Y.
      const scrollTopBeforeMove = await scroll.evaluate((element) => element.scrollTop);
      await scroll.evaluate((element) => {
        element.scrollTop += 32;
      });
      await expect
        .poll(async () => (await trigger.boundingBox())?.y)
        .toBeLessThan(focusPressure.action.y - 20);
      await expect
        .poll(
          async () => {
            const currentAction = await trigger.boundingBox();
            if (!currentAction) return Number.POSITIVE_INFINITY;
            const currentTooltip = (await paintedTooltip(tooltipLabel)).rect;
            return Math.min(
              Math.abs(currentTooltip.y + currentTooltip.height - (currentAction.y - 8)),
              Math.abs(currentTooltip.y - (currentAction.y + currentAction.height + 8)),
            );
          },
          { timeout: 3_000 },
        )
        .toBeLessThanOrEqual(1.5);
      const movedAction = await trigger.boundingBox();
      const movedRow = await lastRow.boundingBox();
      const movedScroll = await scroll.boundingBox();
      if (!movedAction || !movedRow || !movedScroll) {
        throw new Error("Scrolled last project action, row, or list has no browser rect");
      }
      expect(movedRow.y).toBeGreaterThanOrEqual(movedScroll.y - 0.5);
      expect(movedRow.y + movedRow.height).toBeLessThanOrEqual(
        movedScroll.y + movedScroll.height + 0.5,
      );
      await expect(trigger).toBeFocused();
      await expect(tooltipLabel).toBeVisible();
      const movedPainted = await paintedTooltip(tooltipLabel);
      const movedContrast = contrastRatio(movedPainted.color, movedPainted.background);
      const movedScreenshot = await page.screenshot({
        path: testInfo.outputPath(`${theme}-last-project-focus-after-scroll.png`),
      });
      const movedGeometry = {
        theme,
        scrollTopBeforeMove,
        scrollTopAfterMove: await scroll.evaluate((element) => element.scrollTop),
        originalAction: focusPressure.action,
        originalTooltip: focusPainted.rect,
        movedAction,
        movedTooltip: movedPainted.rect,
        movedOpacity: movedPainted.effectiveOpacity,
        movedContrast,
        screenshotSha256: createHash("sha256").update(movedScreenshot).digest("hex"),
      };
      await writeFile(
        testInfo.outputPath(`${theme}-last-project-focus-after-scroll.json`),
        `${JSON.stringify(movedGeometry, null, 2)}\n`,
      );
      expect(
        Math.abs(movedPainted.rect.y + movedPainted.rect.height - (movedAction.y - 8)) <= 1.5 ||
          Math.abs(movedPainted.rect.y - (movedAction.y + movedAction.height + 8)) <= 1.5,
        `${theme} tooltip must follow its scrolled action: ${JSON.stringify(movedGeometry)}`,
      ).toBe(true);
      expect(rectanglesOverlap(movedPainted.rect, movedAction)).toBe(false);
      expect(movedPainted.rect.y).toBeGreaterThanOrEqual(8);
      expect(movedPainted.rect.y + movedPainted.rect.height).toBeLessThanOrEqual(
        viewport.height - 8,
      );
      expect(movedPainted.effectiveOpacity).toBeGreaterThanOrEqual(0.99);
      expect(movedContrast).toBeGreaterThanOrEqual(7);
      observations.push({
        theme,
        projectName: seededProject.projectDisplayName,
        scroll: hoverPressure.scroll,
        row: hoverPressure.row,
        trigger: hoverPressure.action,
        adjacent: hoverPressure.adjacent,
        bottomGap: hoverPressure.bottomGap,
        measuredTooltipHeight,
        tooltip: painted.rect,
        contrast,
        hoverOpacity: painted.effectiveOpacity,
        focusTooltip: focusPainted.rect,
        focusContrast,
        focusOpacity: focusPainted.effectiveOpacity,
        hoverScreenshotSha256: createHash("sha256").update(hoverScreenshot).digest("hex"),
        focusScreenshotSha256: createHash("sha256").update(focusScreenshot).digest("hex"),
      });
      await page.keyboard.press("Escape");
      await expect(tooltipLabel).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }

    await writeFile(
      testInfo.outputPath("last-project-tooltip-evidence.json"),
      `${JSON.stringify({ boundary: "real Chrome → isolated daemon sidebar", daemonPort, viewport, language: "ru", uiBaseFontSize: 21, requestedSide: "bottom", demonstratedAdjustment: "top under measured last-row bottom pressure", observations }, null, 2)}\n`,
    );
  } finally {
    for (const workspace of workspaces) await workspace.cleanup();
    const client = await connectSeedClient();
    try {
      const [projects, activeWorkspaces] = await Promise.all([
        client.listProjects(),
        client.fetchWorkspaces(),
      ]);
      const seededProjectIds = new Set(workspaces.map((workspace) => workspace.projectId));
      const remainingProjects = projects.projects
        .filter((project) => seededProjectIds.has(project.projectId))
        .map((project) => project.projectId);
      const remainingWorkspaces = activeWorkspaces.entries
        .filter((workspace) => seededProjectIds.has(workspace.projectId))
        .map((workspace) => workspace.id);
      await writeFile(
        testInfo.outputPath("last-project-cleanup.json"),
        `${JSON.stringify({ daemonPort, seededProjectIds: [...seededProjectIds], remainingProjects, remainingWorkspaces }, null, 2)}\n`,
      );
      expect(remainingProjects).toEqual([]);
      expect(remainingWorkspaces).toEqual([]);
    } finally {
      await client.close();
    }
  }
});
