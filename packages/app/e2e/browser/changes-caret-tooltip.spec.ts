import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { openChangesPanel, waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";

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
    if (!surface) throw new Error("Changes caret tooltip has no painted surface");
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

test("Changes split caret exposes More options on desktop hover and keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "changes-caret-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const seeded = await seedWorkspace({
    repoPrefix: "changes-caret-tooltip-",
    repo: {
      withRemote: true,
      originUrl: "https://gitlab.com/acme/changes-caret-tooltip.git",
      branches: ["feature"],
    },
  });
  const sourcePaths = [
    "src/git/actions-split-button.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/changes-caret-tooltip.spec.ts",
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
    await rm(path.join(seeded.repoPath, "remote.git"), { recursive: true });
    execFileSync("git", ["checkout", "feature"], { cwd: seeded.repoPath, stdio: "ignore" });
    const refreshed = await seeded.client.checkoutRefresh(seeded.repoPath);
    expect(refreshed.success).toBe(true);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(buildHostWorkspaceRoute(getServerId(), seeded.workspaceId));
    await waitForWorkspaceTabsVisible(page);
    await openChangesPanel(page);

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme: nextTheme }));
      }, theme);
      await page.reload();
      const caret = page.getByTestId("changes-primary-cta-caret").filter({ visible: true });
      const tooltip = page.locator("#overlay-root").getByText("More options", { exact: true });
      await expect(caret).toHaveCount(1);
      await expect(caret).toBeVisible();
      await expect(caret).toHaveAttribute("aria-label", "More options");
      await expect(tooltip).toHaveCount(0);
      const caretRect = await caret.boundingBox();
      if (!caretRect) throw new Error("Changes caret has no bounds");
      await caret.hover();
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
      expect(await caret.boundingBox()).toEqual(caretRect);
      const hoverFile = `${theme}-hover.png`;
      const hoverImage = await page.screenshot({ path: path.join(artifactRoot, hoverFile) });
      screenshots.push({
        file: hoverFile,
        sha256: createHash("sha256").update(hoverImage).digest("hex"),
      });

      await page.mouse.move(1000, 700);
      let tabSteps: number | null = null;
      for (let step = 1; step <= 100; step += 1) {
        await page.keyboard.press("Tab");
        if (await caret.evaluate((element) => document.activeElement === element)) {
          tabSteps = step;
          break;
        }
      }
      if (tabSteps === null) throw new Error("Changes caret was not reachable by natural Tab");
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
      const focusFile = `${theme}-focus.png`;
      const focusImage = await page.screenshot({ path: path.join(artifactRoot, focusFile) });
      screenshots.push({
        file: focusFile,
        sha256: createHash("sha256").update(focusImage).digest("hex"),
      });
      observations.push({
        theme,
        caretRect,
        hoverTooltipCount,
        hoverPaint,
        hoverContrast,
        focusTooltipCount,
        focusPaint,
        focusContrast,
        tabSteps,
        focus: await caret.evaluate((element) => ({
          active: document.activeElement === element,
          ariaLabel: element.getAttribute("aria-label"),
          tabIndex: element instanceof HTMLElement ? element.tabIndex : null,
        })),
      });
      await page.keyboard.press("Enter");
      const menu = page.getByTestId("changes-primary-cta-menu").filter({ visible: true });
      await expect(menu).toBeVisible();
      await expect(menu.getByTestId("changes-menu-pr")).toBeVisible();
      await expect(caret).toHaveAttribute("aria-expanded", "true");
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(caret).toBeFocused();
      await expect(caret).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Tab");
      await expect(tooltip).toHaveCount(0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const compactCaret = page.getByTestId("changes-primary-cta-caret").filter({ visible: true });
    await expect(compactCaret).toHaveCount(1);
    await expect(compactCaret).toHaveAttribute("aria-label", "More options");
    await compactCaret.click();
    const compactMenu = page.getByTestId("changes-primary-cta-menu").filter({ visible: true });
    await expect(compactMenu).toBeVisible();
    await expect(compactMenu.getByTestId("changes-menu-pr")).toBeVisible();
    await expect(
      page.locator("#overlay-root").getByText("More options", { exact: true }),
    ).toHaveCount(0);
    const compactFile = "compact-menu.png";
    const compactImage = await page.screenshot({ path: path.join(artifactRoot, compactFile) });
    screenshots.push({
      file: compactFile,
      sha256: createHash("sha256").update(compactImage).digest("hex"),
    });
    await page.keyboard.press("Escape");
    await expect(compactMenu).toHaveCount(0);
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
          boundary: "real Chrome Changes split caret tooltip and menu",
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
