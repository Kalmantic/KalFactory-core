import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import {
  switchWorkspaceViaSidebar,
  waitForSidebarHydration,
} from "../support/helpers/workspace-ui";

async function paintedTooltip(label: Locator) {
  return label.evaluate((element) => {
    let surface: Element | null = element;
    let opacity = 1;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(ancestor).opacity);
    }
    while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    if (!surface) throw new Error("Workspace header tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
    };
  });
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

test("Workspace header actions expose their name on hover and natural keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "workspace-header-actions-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const seeded = await seedWorkspace({ repoPrefix: "workspace-header-actions-tooltip-" });
  const sourcePaths = [
    "src/screens/workspace/workspace-header-menu.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/workspace-header-actions-tooltip.spec.ts",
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
  let postCleanup: Record<string, boolean> | null = null;
  let daemonLogRetained = false;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await switchWorkspaceViaSidebar({
      page,
      serverId: getServerId(),
      workspaceId: seeded.workspaceId,
    });

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme: nextTheme }));
      }, theme);
      await page.reload();

      const trigger = page.getByTestId("workspace-header-menu-trigger").filter({ visible: true });
      const tooltip = page.locator("#overlay-root").getByText("Workspace actions", {
        exact: true,
      });
      await expect(trigger).toHaveCount(1);
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-label", "Workspace actions");
      const triggerRect = await trigger.boundingBox();
      if (!triggerRect) throw new Error("Workspace header action has no bounds");
      await trigger.hover();
      await page.waitForTimeout(750);
      const hoverTooltipCount = await tooltip.count();
      await expect(tooltip).toBeVisible();
      const hoverPaint = await paintedTooltip(tooltip);
      const hoverContrast = contrastRatio(hoverPaint.color, hoverPaint.background);
      expect(hoverPaint.opacity).toBe(1);
      expect(hoverContrast).toBeGreaterThanOrEqual(4.5);
      expect(hoverPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.right).toBeLessThanOrEqual(1280);
      expect(hoverPaint.rect.bottom).toBeLessThanOrEqual(800);
      const afterHoverRect = await trigger.boundingBox();
      expect(afterHoverRect).toEqual(triggerRect);
      const hoverFile = `${theme}-hover.png`;
      const hoverImage = await page.screenshot({
        path: path.join(artifactRoot, hoverFile),
        fullPage: true,
      });
      screenshots.push({
        file: hoverFile,
        sha256: createHash("sha256").update(hoverImage).digest("hex"),
      });

      await page.mouse.move(1000, 700);
      let tabSteps: number | null = null;
      for (let step = 1; step <= 100; step += 1) {
        await page.keyboard.press("Tab");
        if (await trigger.evaluate((element) => document.activeElement === element)) {
          tabSteps = step;
          break;
        }
      }
      if (tabSteps === null) throw new Error("Workspace header action was not reachable by Tab");
      await page.waitForTimeout(750);
      const focusTooltipCount = await tooltip.count();
      await expect(tooltip).toBeVisible();
      const focusPaint = await paintedTooltip(tooltip);
      const focusContrast = contrastRatio(focusPaint.color, focusPaint.background);
      expect(focusPaint.opacity).toBe(1);
      expect(focusContrast).toBeGreaterThanOrEqual(4.5);
      expect(focusPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.right).toBeLessThanOrEqual(1280);
      expect(focusPaint.rect.bottom).toBeLessThanOrEqual(800);
      const focus = await trigger.evaluate((element) => ({
        active: document.activeElement === element,
        ariaLabel: element.getAttribute("aria-label"),
        tabIndex: element instanceof HTMLElement ? element.tabIndex : null,
      }));
      const focusFile = `${theme}-focus.png`;
      const focusImage = await page.screenshot({
        path: path.join(artifactRoot, focusFile),
        fullPage: true,
      });
      screenshots.push({
        file: focusFile,
        sha256: createHash("sha256").update(focusImage).digest("hex"),
      });
      observations.push({
        theme,
        triggerRect,
        hoverTooltipCount,
        hoverPaint,
        hoverContrast,
        focusTooltipCount,
        focusPaint,
        focusContrast,
        tabSteps,
        focus,
      });
      await page.keyboard.press("Enter");
      const menu = page.getByTestId("workspace-header-menu").filter({ visible: true });
      await expect(menu).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Tab");
      await expect(tooltip).toHaveCount(0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const compactTrigger = page
      .getByTestId("workspace-header-menu-trigger")
      .filter({ visible: true });
    await expect(compactTrigger).toHaveCount(1);
    await expect(compactTrigger).toHaveAttribute("aria-label", "Workspace actions");
    await compactTrigger.click();
    const compactBackdrop = page.getByRole("button", { name: "Bottom sheet backdrop" }).first();
    await expect(compactBackdrop).toBeVisible();
    await expect(page.getByTestId("workspace-header-new-agent")).toBeVisible();
    const compactFile = "compact-menu.png";
    const compactImage = await page.screenshot({
      path: path.join(artifactRoot, compactFile),
      fullPage: true,
    });
    screenshots.push({
      file: compactFile,
      sha256: createHash("sha256").update(compactImage).digest("hex"),
    });
    await compactBackdrop.click({ position: { x: 12, y: 12 } });
    await expect(compactBackdrop).not.toBeVisible();
    behaviorObserved = true;
    expect(observations.map((item) => item.hoverTooltipCount)).toEqual([1, 1]);
    expect(observations.map((item) => item.focusTooltipCount)).toEqual([1, 1]);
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
          boundary: "real Chrome Workspace header actions tooltip and menu",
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
