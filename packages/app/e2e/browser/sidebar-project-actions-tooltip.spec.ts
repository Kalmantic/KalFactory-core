import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

async function tabTo(page: Page, target: Locator, limit: number): Promise<number> {
  for (let step = 1; step <= limit; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return step;
  }
  throw new Error("Target was not reachable by natural Tab");
}

async function rowTestIds(rows: Locator): Promise<string[]> {
  return rows.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-testid") ?? ""),
  );
}

async function paintedTooltip(label: Locator) {
  return label.evaluate((element) => {
    let surface: Element | null = element;
    let opacity = 1;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
    }
    while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    if (!surface) throw new Error("Project actions tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
    };
  });
}

async function compactMenuPaint(item: Locator, backdrop: Locator) {
  const itemPaint = await item.evaluate((element) => {
    let opacity = 1;
    let runningAnimations = 0;
    let paintedSurface: Element | null = null;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
      runningAnimations += current
        .getAnimations()
        .filter((animation) => animation.playState === "running").length;
      if (!paintedSurface && getComputedStyle(current).backgroundColor !== "rgba(0, 0, 0, 0)") {
        paintedSurface = current;
      }
    }
    const rect = element.getBoundingClientRect();
    const surfaceRect = paintedSurface?.getBoundingClientRect();
    return {
      opacity,
      runningAnimations,
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      surfaceRect: surfaceRect
        ? {
            x: surfaceRect.x,
            y: surfaceRect.y,
            right: surfaceRect.right,
            bottom: surfaceRect.bottom,
          }
        : null,
    };
  });
  const backdropPaint = await backdrop.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      background: getComputedStyle(element).backgroundColor,
      opacity: Number.parseFloat(getComputedStyle(element).opacity),
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
    };
  });
  return { itemPaint, backdropPaint };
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

test("Project actions reveal on row focus, expose a tooltip, and dismiss after menu focus leaves", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "project-actions-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const seeded = await seedWorkspace({ repoPrefix: "project-actions-tooltip-" });
  const viewKey = projectEquivalenceViewKey(seeded.projectKey);
  const sourcePaths = [
    "src/components/sidebar-workspace-list.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/sidebar-project-actions-tooltip.spec.ts",
  ];
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      sourcePaths.map(async (file) => [
        file,
        createHash("sha256")
          .update(await readFile(path.join(process.cwd(), file)))
          .digest("hex"),
      ]),
    ),
  );
  const observations: Array<Record<string, unknown>> = [];
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let behaviorObserved = false;
  let workspaceCleanupReturned = false;
  let daemonLogRetained = false;
  let postCleanup: Record<string, boolean> | null = null;

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme: nextTheme }));
      }, theme);
      await page.reload();

      const row = page.getByTestId(`sidebar-project-row-${viewKey}`);
      const newWorktree = page.getByTestId(`sidebar-project-new-worktree-${viewKey}`);
      const kebab = page.getByTestId(`sidebar-project-kebab-${viewKey}`);
      const slot = page.getByTestId(`sidebar-project-kebab-slot-${viewKey}`);
      const removeItem = page.getByTestId(`sidebar-project-menu-remove-${viewKey}`);
      const addProject = page.getByTestId("sidebar-add-project");
      const tooltip = page.locator("#overlay-root").getByText("Project actions", { exact: true });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(addProject).toBeVisible();
      await page.mouse.move(1000, 700);
      await expect(slot).toHaveCSS("opacity", "0");
      const neutralPaint = await row.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      const rowRect = await row.boundingBox();
      if (!rowRect) throw new Error("Project row has no bounds");
      await row.hover();
      await expect(slot).toHaveCSS("opacity", "1");
      await kebab.hover();
      await expect(tooltip).toBeVisible();
      const hoverPaint = await paintedTooltip(tooltip);
      expect(hoverPaint.opacity).toBe(1);
      expect(contrastRatio(hoverPaint.color, hoverPaint.background)).toBeGreaterThanOrEqual(4.5);
      expect(hoverPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.right).toBeLessThanOrEqual(1280);
      expect(hoverPaint.rect.bottom).toBeLessThanOrEqual(800);
      expect(await row.boundingBox()).toEqual(rowRect);
      const hoverFile = `${theme}-hover.png`;
      const hoverImage = await page.screenshot({ path: path.join(artifactRoot, hoverFile) });
      screenshots.push({
        file: hoverFile,
        sha256: createHash("sha256").update(hoverImage).digest("hex"),
      });

      await page.mouse.move(1000, 700);
      await expect(tooltip).toHaveCount(0);
      await expect(slot).toHaveCSS("opacity", "0");
      const rowTabSteps = await tabTo(page, row, 80);
      await expect(slot).toHaveCSS("opacity", "1");
      const worktreeTabSteps = await tabTo(page, newWorktree, 5);
      const kebabTabSteps = await tabTo(page, kebab, 5);
      await expect(kebab).toHaveAttribute("aria-label", "Project actions");
      await expect(tooltip).toBeVisible();
      const focusPaint = await paintedTooltip(tooltip);
      expect(focusPaint.opacity).toBe(1);
      expect(contrastRatio(focusPaint.color, focusPaint.background)).toBeGreaterThanOrEqual(4.5);
      expect(focusPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.right).toBeLessThanOrEqual(1280);
      expect(focusPaint.rect.bottom).toBeLessThanOrEqual(800);
      const focusFile = `${theme}-focus.png`;
      const focusImage = await page.screenshot({ path: path.join(artifactRoot, focusFile) });
      screenshots.push({
        file: focusFile,
        sha256: createHash("sha256").update(focusImage).digest("hex"),
      });

      await page.keyboard.press("Enter");
      await expect(removeItem).toBeVisible();
      await expect(kebab).toHaveAttribute("aria-expanded", "true");
      await expect(tooltip).toHaveCount(0);
      await expect(slot).toHaveCSS("opacity", "1");
      await expect(row).toHaveCSS("background-color", neutralPaint);
      const portalOutsideRow = await removeItem.evaluate(
        (item, key) =>
          !document
            .querySelector(`[data-testid="sidebar-project-row-${key}"]`)
            ?.parentElement?.contains(item),
        viewKey,
      );
      expect(portalOutsideRow).toBe(true);
      await removeItem.hover();
      await expect(row).toHaveCSS("background-color", neutralPaint);
      await page.mouse.move(1000, 700);
      await expect(row).toHaveCSS("background-color", neutralPaint);
      const menuFile = `${theme}-menu.png`;
      const menuImage = await page.screenshot({ path: path.join(artifactRoot, menuFile) });
      screenshots.push({
        file: menuFile,
        sha256: createHash("sha256").update(menuImage).digest("hex"),
      });
      await page.keyboard.press("Escape");
      await expect(removeItem).toHaveCount(0);
      await expect(kebab).toBeFocused();
      await expect(slot).toHaveCSS("opacity", "1");
      await expect(row).toHaveCSS("background-color", neutralPaint);
      const addProjectTabSteps = await tabTo(page, addProject, 80);
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
      await expect(slot).toHaveCSS("opacity", "0");
      await expect(row).toHaveCSS("background-color", neutralPaint);
      observations.push({
        theme,
        rowRect,
        rowTabSteps,
        worktreeTabSteps,
        kebabTabSteps,
        addProjectTabSteps,
        portalOutsideRow,
        hoverPaint,
        focusPaint,
        afterTab: {
          slotOpacity: await slot.evaluate((element) => getComputedStyle(element).opacity),
          activeTestId: await page.evaluate(() =>
            document.activeElement?.getAttribute("data-testid"),
          ),
          menuExpanded: await kebab.getAttribute("aria-expanded"),
        },
      });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const compactKebab = page.getByTestId(`sidebar-project-kebab-${viewKey}`);
    const compactSlot = page.getByTestId(`sidebar-project-kebab-slot-${viewKey}`);
    await expect(compactKebab).toBeVisible({ timeout: 30_000 });
    await expect(compactKebab).toHaveAttribute("aria-label", "Project actions");
    await compactKebab.click();
    const compactRemove = page.getByTestId(`sidebar-project-menu-remove-${viewKey}`);
    const backdrop = page.getByRole("button", { name: "Bottom sheet backdrop" }).first();
    await expect(compactRemove).toBeVisible();
    await expect(backdrop).toBeVisible();
    await expect(compactSlot).toHaveCSS("opacity", "1");
    let previousBottom: number | null = null;
    await expect
      .poll(
        async () => {
          const { itemPaint, backdropPaint } = await compactMenuPaint(compactRemove, backdrop);
          const settled =
            previousBottom !== null && Math.abs(itemPaint.rect.bottom - previousBottom) < 0.5;
          previousBottom = itemPaint.rect.bottom;
          return (
            itemPaint.opacity >= 0.999 &&
            itemPaint.runningAnimations === 0 &&
            itemPaint.rect.y >= 0 &&
            itemPaint.rect.bottom <= 844 &&
            backdropPaint.opacity > 0 &&
            settled
          );
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const compactPaint = await compactMenuPaint(compactRemove, backdrop);
    expect(compactPaint.itemPaint.surfaceRect).not.toBeNull();
    expect(compactPaint.itemPaint.rect.x).toBeGreaterThanOrEqual(0);
    expect(compactPaint.itemPaint.rect.y).toBeGreaterThanOrEqual(0);
    expect(compactPaint.itemPaint.rect.right).toBeLessThanOrEqual(390);
    expect(compactPaint.itemPaint.rect.bottom).toBeLessThanOrEqual(844);
    expect(compactPaint.backdropPaint.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(compactPaint.backdropPaint.opacity).toBeGreaterThan(0);
    expect(compactPaint.backdropPaint.rect.x).toBeGreaterThanOrEqual(0);
    expect(compactPaint.backdropPaint.rect.y).toBeGreaterThanOrEqual(0);
    expect(compactPaint.backdropPaint.rect.right).toBeLessThanOrEqual(390);
    expect(compactPaint.backdropPaint.rect.bottom).toBeLessThanOrEqual(844);
    observations.push({ compactPaint });
    const compactFile = "compact-menu.png";
    const compactImage = await page.screenshot({ path: path.join(artifactRoot, compactFile) });
    screenshots.push({
      file: compactFile,
      sha256: createHash("sha256").update(compactImage).digest("hex"),
    });
    await backdrop.click({ position: { x: 12, y: 12 } });
    await expect(backdrop).not.toBeVisible();
    behaviorObserved = true;
  } finally {
    await seeded.cleanup();
    workspaceCleanupReturned = true;
    const verifier = await connectSeedClient();
    try {
      const [projects, workspaces] = await Promise.all([
        verifier.listProjects(),
        verifier.fetchWorkspaces({ filter: { projectId: seeded.projectId } }),
      ]);
      postCleanup = {
        projectPresent: projects.projects.some((project) => project.projectId === seeded.projectId),
        workspacePresent: workspaces.entries.some(
          (workspace) => workspace.id === seeded.workspaceId,
        ),
        repoPathPresent: existsSync(seeded.repoPath),
      };
    } finally {
      await verifier.close();
    }
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome) {
      try {
        await copyFile(path.join(daemonHome, "daemon.log"), path.join(artifactRoot, "daemon.log"));
        daemonLogRetained = true;
      } catch {
        daemonLogRetained = false;
      }
    }
    await writeFile(
      path.join(artifactRoot, "audit.json"),
      `${JSON.stringify(
        {
          boundary: "real Chrome project actions tooltip and focus/menu ownership",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256,
          daemonPort,
          daemonHome: daemonHome ?? null,
          projectId: seeded.projectId,
          workspaceId: seeded.workspaceId,
          behaviorObserved,
          observations,
          screenshots,
          workspaceCleanupReturned,
          postCleanup,
          daemonLogRetained,
        },
        null,
        2,
      )}\n`,
    );
  }
});

test("Project header drag keeps the composed focus ref as the drag activator", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "project-actions-drag",
  );
  await mkdir(artifactRoot, { recursive: true });
  const first = await seedWorkspace({ repoPrefix: "project-actions-drag-first-" });
  let second: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
  let behaviorObserved = false;
  let daemonLogRetained = false;
  let firstCleanupReturned = false;
  let secondCleanupReturned = false;
  let postCleanup: Record<string, boolean> | null = null;
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let before: string[] = [];
  let after: string[] = [];
  try {
    second = await seedWorkspace({ repoPrefix: "project-actions-drag-second-" });
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    const firstId = `sidebar-project-row-${projectEquivalenceViewKey(first.projectKey)}`;
    const secondId = `sidebar-project-row-${projectEquivalenceViewKey(second.projectKey)}`;
    const rows = page.locator(`[data-testid="${firstId}"], [data-testid="${secondId}"]`);
    await expect(rows).toHaveCount(2);
    before = await rowTestIds(rows);
    const source = await rows.nth(0).boundingBox();
    const target = await rows.nth(1).boundingBox();
    if (!source || !target) throw new Error("Project drag rows have no bounds");
    const beforeImage = await page.screenshot({ path: path.join(artifactRoot, "before-drag.png") });
    screenshots.push({
      file: "before-drag.png",
      sha256: createHash("sha256").update(beforeImage).digest("hex"),
    });
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2 + 7);
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    await expect.poll(() => rowTestIds(rows)).toEqual([before[1], before[0]]);
    after = await rowTestIds(rows);
    const afterImage = await page.screenshot({ path: path.join(artifactRoot, "after-drag.png") });
    screenshots.push({
      file: "after-drag.png",
      sha256: createHash("sha256").update(afterImage).digest("hex"),
    });
    behaviorObserved = true;
  } finally {
    try {
      await first.cleanup();
      firstCleanupReturned = true;
    } catch {
      firstCleanupReturned = false;
    }
    if (second) {
      try {
        await second.cleanup();
        secondCleanupReturned = true;
      } catch {
        secondCleanupReturned = false;
      }
    }
    try {
      const verifier = await connectSeedClient();
      try {
        const projects = await verifier.listProjects();
        const workspaces = await verifier.fetchWorkspaces();
        const secondProjectId = second?.projectId;
        const secondWorkspaceId = second?.workspaceId;
        postCleanup = {
          firstProjectPresent: projects.projects.some(
            (project) => project.projectId === first.projectId,
          ),
          firstWorkspacePresent: workspaces.entries.some(
            (workspace) => workspace.id === first.workspaceId,
          ),
          firstRepoPathPresent: existsSync(first.repoPath),
          secondProjectPresent: Boolean(
            secondProjectId &&
            projects.projects.some((project) => project.projectId === secondProjectId),
          ),
          secondWorkspacePresent: Boolean(
            secondWorkspaceId &&
            workspaces.entries.some((workspace) => workspace.id === secondWorkspaceId),
          ),
          secondRepoPathPresent: Boolean(second && existsSync(second.repoPath)),
        };
      } finally {
        await verifier.close();
      }
    } catch {
      postCleanup = null;
    }
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome) {
      try {
        await copyFile(path.join(daemonHome, "daemon.log"), path.join(artifactRoot, "daemon.log"));
        daemonLogRetained = true;
      } catch {
        daemonLogRetained = false;
      }
    }
    await writeFile(
      path.join(artifactRoot, "audit.json"),
      `${JSON.stringify(
        {
          boundary: "real Chrome project-only drag activation",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256: Object.fromEntries(
            await Promise.all(
              [
                "src/components/sidebar-workspace-list.tsx",
                "e2e/browser/sidebar-project-actions-tooltip.spec.ts",
              ].map(async (file) => [
                file,
                createHash("sha256")
                  .update(await readFile(path.join(process.cwd(), file)))
                  .digest("hex"),
              ]),
            ),
          ),
          daemonPort,
          daemonHome: daemonHome ?? null,
          behaviorObserved,
          before,
          after,
          screenshots,
          firstCleanupReturned,
          secondCleanupReturned,
          postCleanup,
          daemonLogRetained,
        },
        null,
        2,
      )}\n`,
    );
    expect(firstCleanupReturned && secondCleanupReturned && daemonLogRetained).toBe(true);
    expect(postCleanup).toEqual({
      firstProjectPresent: false,
      firstWorkspacePresent: false,
      firstRepoPathPresent: false,
      secondProjectPresent: false,
      secondWorkspacePresent: false,
      secondRepoPathPresent: false,
    });
  }
});
