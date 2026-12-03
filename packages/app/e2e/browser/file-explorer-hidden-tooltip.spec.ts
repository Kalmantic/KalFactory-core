import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { gotoWorkspace } from "../support/helpers/launcher";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function withinViewport(
  rect: Rect,
  viewport: { width: number; height: number },
  roundingTolerance = 0,
): void {
  expect(rect.x).toBeGreaterThanOrEqual(8 - roundingTolerance);
  expect(rect.y).toBeGreaterThanOrEqual(8 - roundingTolerance);
  expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width - 8 + roundingTolerance);
  expect(rect.y + rect.height).toBeLessThanOrEqual(viewport.height - 8 + roundingTolerance);
}

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function pathPresence(file: string): Promise<boolean | null> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
}

async function paintedTooltip(label: Locator): Promise<{
  rect: Rect;
  color: string;
  background: string;
  opacity: number;
}> {
  return label.evaluate((element) => {
    let surface: Element | null = element;
    let opacity = 1;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(ancestor).opacity);
    }
    while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    if (!surface) throw new Error("Tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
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

test("Files New file action explains itself on hover and keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "new-file-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const workspace = await seedWorkspace({
    repoPrefix: "new-file-tooltip-",
    repo: { files: [{ path: "README.md", content: "# Tooltip proof\n" }] },
  });
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const observations: Array<{
    theme: "light" | "dark";
    modality: "hover" | "focus";
    trigger: Rect;
    tooltip: Rect;
    opacity: number;
    contrast: number;
    tabSteps?: number;
  }> = [];
  let step = "setup";
  let behaviorCompleted = false;
  let workspaceCleanupReturned = false;
  let daemonLogRetained = false;
  const postCleanup: {
    projectPresent: boolean | null;
    workspacePresent: boolean | null;
    repoPathPresent: boolean | null;
  } = { projectPresent: null, workspacePresent: null, repoPathPresent: null };
  const capture = async (file: string) => {
    const absolute = path.join(artifactRoot, file);
    await page.screenshot({ path: absolute });
    screenshots.push({ file, sha256: await sha256(absolute) });
  };

  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);
      const action = page.getByTestId("files-new-file").filter({ visible: true }).first();
      const nameInput = page.getByTestId("file-explorer-name-input");
      const tooltipLabel = page.locator("#overlay-root").getByText("New file", { exact: true });
      await expect(action).toHaveAttribute("aria-label", "New file");
      await expect(nameInput).toHaveCount(0);
      const trigger = await action.boundingBox();
      if (!trigger) throw new Error("New file action has no browser rect");
      expect(trigger.width).toBe(24);
      expect(trigger.height).toBe(24);

      step = `${theme}-hover`;
      await action.hover();
      await capture(`${theme}-before-hover-oracle.png`);
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const hoverPaint = await paintedTooltip(tooltipLabel);
      const hoverContrast = contrastRatio(hoverPaint.color, hoverPaint.background);
      expect(hoverContrast).toBeGreaterThanOrEqual(7);
      withinViewport(hoverPaint.rect, { width: 1280, height: 800 });
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
      await expect(nameInput).toHaveCount(0);
      observations.push({
        theme,
        modality: "hover",
        trigger,
        tooltip: hoverPaint.rect,
        opacity: hoverPaint.opacity,
        contrast: hoverContrast,
      });
      await capture(`${theme}-hover.png`);

      step = `${theme}-keyboard-focus`;
      await page.mouse.move(0, 0);
      await expect(tooltipLabel).toHaveCount(0);
      let tabSteps = 0;
      for (; tabSteps < 80; tabSteps++) {
        await page.keyboard.press("Tab");
        if (await action.evaluate((element) => document.activeElement === element)) break;
      }
      expect(tabSteps).toBeLessThan(80);
      await expect(action).toBeFocused();
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const focusPaint = await paintedTooltip(tooltipLabel);
      const focusContrast = contrastRatio(focusPaint.color, focusPaint.background);
      expect(focusContrast).toBeGreaterThanOrEqual(7);
      withinViewport(focusPaint.rect, { width: 1280, height: 800 });
      expect(focusPaint.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
      await expect(nameInput).toHaveCount(0);
      observations.push({
        theme,
        modality: "focus",
        trigger,
        tooltip: focusPaint.rect,
        opacity: focusPaint.opacity,
        contrast: focusContrast,
        tabSteps: tabSteps + 1,
      });
      await capture(`${theme}-focus.png`);
      await page.keyboard.press("Escape");
      await expect(tooltipLabel).toHaveCount(0);
      await expect(action).toBeFocused();

      step = `${theme}-click`;
      await action.click();
      await expect(nameInput).toBeVisible();
      await capture(`${theme}-new-file-inline-input.png`);
      await nameInput.press("Tab");
      await expect(nameInput).toBeHidden();
    }

    step = "compact";
    await page.setViewportSize({ width: 390, height: 844 });
    const compactAction = page.getByTestId("files-new-file").filter({ visible: true }).first();
    await expect(compactAction).toHaveAttribute("aria-label", "New file");
    await compactAction.click();
    await expect(page.getByTestId("file-explorer-name-input")).toBeVisible();
    await capture("compact-new-file-inline-input.png");
    behaviorCompleted = true;
  } finally {
    try {
      await capture("final-state.png");
    } catch {
      // The page may have closed on failure; earlier captures still identify the failed boundary.
    }
    let observer: Awaited<ReturnType<typeof connectSeedClient>> | null = null;
    try {
      observer = await connectSeedClient();
    } catch {
      // Preserve unknown public-state evidence if the observer could not connect.
    }
    try {
      await workspace.cleanup();
      workspaceCleanupReturned = true;
    } finally {
      if (observer) {
        try {
          const projects = await observer.listProjects();
          postCleanup.projectPresent = projects.projects.some(
            (project) => project.projectId === workspace.projectId,
          );
        } catch {
          // A failed read cannot prove absence.
        }
        try {
          const workspaces = await observer.fetchWorkspaces();
          postCleanup.workspacePresent = workspaces.entries.some(
            (entry) => entry.id === workspace.workspaceId,
          );
        } catch {
          // A failed read cannot prove absence.
        }
        await observer.close().catch(() => undefined);
      }
      postCleanup.repoPathPresent = await pathPresence(workspace.repoPath);
      const daemonHome = process.env.E2E_OPENKALS_HOME;
      if (daemonHome) {
        try {
          await copyFile(
            path.join(daemonHome, "daemon.log"),
            path.join(artifactRoot, "daemon.log"),
          );
          daemonLogRetained = true;
        } catch {
          daemonLogRetained = false;
        }
      }
      const appRoot = process.cwd();
      await writeFile(
        path.join(artifactRoot, "audit.json"),
        JSON.stringify(
          {
            boundary: "real Chrome → isolated daemon Files toolbar New file",
            sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: appRoot })
              .toString()
              .trim(),
            sourceSha256: await sha256(path.join(appRoot, "src/components/file-explorer-pane.tsx")),
            testSha256: await sha256(
              path.join(appRoot, "e2e/browser/file-explorer-hidden-tooltip.spec.ts"),
            ),
            daemonPort: Number(getE2EDaemonPort()),
            daemonHome,
            step,
            behaviorCompleted,
            workspaceCleanupReturned,
            postCleanup,
            daemonLogRetained,
            observations,
            screenshots,
          },
          null,
          2,
        ),
      );
    }
  }
});

test("Files New folder action explains itself on hover and keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "new-folder-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const workspace = await seedWorkspace({
    repoPrefix: "new-folder-tooltip-",
    repo: { files: [{ path: "README.md", content: "# Folder tooltip proof\n" }] },
  });
  const originalEntries = await readdir(workspace.repoPath);
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const observations: Array<{
    theme: "light" | "dark";
    modality: "hover" | "focus";
    trigger: Rect;
    tooltip: Rect;
    opacity: number;
    contrast: number;
    tabSteps?: number;
  }> = [];
  let step = "setup";
  let behaviorCompleted = false;
  let workspaceCleanupReturned = false;
  let daemonLogRetained = false;
  const postCleanup: {
    projectPresent: boolean | null;
    workspacePresent: boolean | null;
    repoPathPresent: boolean | null;
  } = { projectPresent: null, workspacePresent: null, repoPathPresent: null };
  const capture = async (file: string) => {
    const absolute = path.join(artifactRoot, file);
    await page.screenshot({ path: absolute });
    screenshots.push({ file, sha256: await sha256(absolute) });
  };

  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);
      const action = page.getByTestId("files-new-folder").filter({ visible: true }).first();
      const nameInput = page.getByTestId("file-explorer-name-input");
      const tooltipLabel = page.locator("#overlay-root").getByText("New folder", { exact: true });
      await expect(action).toHaveAttribute("aria-label", "New folder");
      await expect(nameInput).toHaveCount(0);
      const trigger = await action.boundingBox();
      if (!trigger) throw new Error("New folder action has no browser rect");
      expect(trigger.width).toBe(24);
      expect(trigger.height).toBe(24);

      step = `${theme}-hover`;
      await action.hover();
      await capture(`${theme}-before-hover-oracle.png`);
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const hoverPaint = await paintedTooltip(tooltipLabel);
      const hoverContrast = contrastRatio(hoverPaint.color, hoverPaint.background);
      expect(hoverContrast).toBeGreaterThanOrEqual(7);
      withinViewport(hoverPaint.rect, { width: 1280, height: 800 });
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
      await expect(nameInput).toHaveCount(0);
      observations.push({
        theme,
        modality: "hover",
        trigger,
        tooltip: hoverPaint.rect,
        opacity: hoverPaint.opacity,
        contrast: hoverContrast,
      });
      await capture(`${theme}-hover.png`);

      step = `${theme}-keyboard-focus`;
      await page.mouse.move(0, 0);
      await expect(tooltipLabel).toHaveCount(0);
      let tabSteps = 0;
      for (; tabSteps < 80; tabSteps++) {
        await page.keyboard.press("Tab");
        if (await action.evaluate((element) => document.activeElement === element)) break;
      }
      expect(tabSteps).toBeLessThan(80);
      await expect(action).toBeFocused();
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const focusPaint = await paintedTooltip(tooltipLabel);
      const focusContrast = contrastRatio(focusPaint.color, focusPaint.background);
      expect(focusContrast).toBeGreaterThanOrEqual(7);
      withinViewport(focusPaint.rect, { width: 1280, height: 800 });
      expect(focusPaint.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
      await expect(nameInput).toHaveCount(0);
      observations.push({
        theme,
        modality: "focus",
        trigger,
        tooltip: focusPaint.rect,
        opacity: focusPaint.opacity,
        contrast: focusContrast,
        tabSteps: tabSteps + 1,
      });
      await capture(`${theme}-focus.png`);
      await page.keyboard.press("Escape");
      await expect(tooltipLabel).toHaveCount(0);
      await expect(action).toBeFocused();

      step = `${theme}-click-and-cancel`;
      await action.click();
      await expect(nameInput).toBeVisible();
      await expect(nameInput).toHaveAttribute("placeholder", "Folder name");
      await capture(`${theme}-folder-inline-input.png`);
      await nameInput.press("Tab");
      await expect(nameInput).toBeHidden();
      expect(await readdir(workspace.repoPath)).toEqual(originalEntries);
    }

    step = "compact";
    await page.setViewportSize({ width: 390, height: 844 });
    const compactAction = page.getByTestId("files-new-folder").filter({ visible: true }).first();
    await expect(compactAction).toHaveAttribute("aria-label", "New folder");
    await compactAction.click();
    const compactInput = page.getByTestId("file-explorer-name-input");
    await expect(compactInput).toBeVisible();
    await expect(compactInput).toHaveAttribute("placeholder", "Folder name");
    await capture("compact-folder-inline-input.png");
    await compactInput.press("Tab");
    await expect(compactInput).toBeHidden();
    expect(await readdir(workspace.repoPath)).toEqual(originalEntries);
    behaviorCompleted = true;
  } finally {
    try {
      await capture("final-state.png");
    } catch {
      // The page may have closed on failure; earlier captures still identify the failed boundary.
    }
    let observer: Awaited<ReturnType<typeof connectSeedClient>> | null = null;
    try {
      observer = await connectSeedClient();
    } catch {
      // Preserve unknown public-state evidence if the observer could not connect.
    }
    try {
      await workspace.cleanup();
      workspaceCleanupReturned = true;
    } finally {
      if (observer) {
        try {
          const projects = await observer.listProjects();
          postCleanup.projectPresent = projects.projects.some(
            (project) => project.projectId === workspace.projectId,
          );
        } catch {
          // A failed read cannot prove absence.
        }
        try {
          const workspaces = await observer.fetchWorkspaces();
          postCleanup.workspacePresent = workspaces.entries.some(
            (entry) => entry.id === workspace.workspaceId,
          );
        } catch {
          // A failed read cannot prove absence.
        }
        await observer.close().catch(() => undefined);
      }
      postCleanup.repoPathPresent = await pathPresence(workspace.repoPath);
      const daemonHome = process.env.E2E_OPENKALS_HOME;
      if (daemonHome) {
        try {
          await copyFile(
            path.join(daemonHome, "daemon.log"),
            path.join(artifactRoot, "daemon.log"),
          );
          daemonLogRetained = true;
        } catch {
          daemonLogRetained = false;
        }
      }
      const appRoot = process.cwd();
      await writeFile(
        path.join(artifactRoot, "audit.json"),
        JSON.stringify(
          {
            boundary: "real Chrome → isolated daemon Files toolbar New folder",
            sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: appRoot })
              .toString()
              .trim(),
            sourceSha256: await sha256(path.join(appRoot, "src/components/file-explorer-pane.tsx")),
            testSha256: await sha256(
              path.join(appRoot, "e2e/browser/file-explorer-hidden-tooltip.spec.ts"),
            ),
            daemonPort: Number(getE2EDaemonPort()),
            daemonHome,
            step,
            behaviorCompleted,
            workspaceCleanupReturned,
            postCleanup,
            daemonLogRetained,
            observations,
            screenshots,
          },
          null,
          2,
        ),
      );
    }
  }
});

test("Files Refresh action explains itself and retains its busy state", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "refresh-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const workspace = await seedWorkspace({
    repoPrefix: "refresh-tooltip-",
    repo: { files: [{ path: "README.md", content: "# Refresh tooltip proof\n" }] },
  });
  const gate = await installDaemonWebSocketGate(page);
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const observations: Array<{
    theme: "light" | "dark";
    modality: "hover" | "focus";
    trigger: Rect;
    tooltip: Rect;
    opacity: number;
    contrast: number;
    tabSteps?: number;
  }> = [];
  const refreshRequests: Array<{
    theme: "light" | "dark" | "compact";
    before: number;
    after: number;
    mode: unknown;
    path: unknown;
  }> = [];
  let step = "setup";
  let behaviorCompleted = false;
  let workspaceCleanupReturned = false;
  let daemonLogRetained = false;
  let heldRefreshRequest = false;
  let refreshHoldArmed = false;
  let heldRefreshReleaseFailed = false;
  let refreshHoldCleanup: "not-needed" | "released" | "disarmed" = "not-needed";
  const postCleanup: {
    projectPresent: boolean | null;
    workspacePresent: boolean | null;
    repoPathPresent: boolean | null;
  } = { projectPresent: null, workspacePresent: null, repoPathPresent: null };
  const capture = async (file: string) => {
    const absolute = path.join(artifactRoot, file);
    await page.screenshot({ path: absolute });
    screenshots.push({ file, sha256: await sha256(absolute) });
  };

  const finalizeRefreshAudit = async () => {
    if (refreshHoldArmed) {
      try {
        gate.releaseHeldClientRequest();
        refreshHoldCleanup = "released";
      } catch {
        heldRefreshReleaseFailed = heldRefreshRequest;
        gate.holdNextClientRequest("__disarmed_refresh_hold__");
        refreshHoldCleanup = "disarmed";
      }
      refreshHoldArmed = false;
    }
    try {
      await capture("final-state.png");
    } catch {
      // The page may have closed on failure; earlier captures still identify the failed boundary.
    }
    let observer: Awaited<ReturnType<typeof connectSeedClient>> | null = null;
    try {
      observer = await connectSeedClient();
    } catch {
      // Preserve unknown public-state evidence if the observer could not connect.
    }
    try {
      await workspace.cleanup();
      workspaceCleanupReturned = true;
    } finally {
      if (observer) {
        try {
          const projects = await observer.listProjects();
          postCleanup.projectPresent = projects.projects.some(
            (project) => project.projectId === workspace.projectId,
          );
        } catch {
          // A failed read cannot prove absence.
        }
        try {
          const workspaces = await observer.fetchWorkspaces();
          postCleanup.workspacePresent = workspaces.entries.some(
            (entry) => entry.id === workspace.workspaceId,
          );
        } catch {
          // A failed read cannot prove absence.
        }
        await observer.close().catch(() => undefined);
      }
      postCleanup.repoPathPresent = await pathPresence(workspace.repoPath);
      const daemonHome = process.env.E2E_OPENKALS_HOME;
      if (daemonHome) {
        try {
          await copyFile(
            path.join(daemonHome, "daemon.log"),
            path.join(artifactRoot, "daemon.log"),
          );
          daemonLogRetained = true;
        } catch {
          daemonLogRetained = false;
        }
      }
      const appRoot = process.cwd();
      await writeFile(
        path.join(artifactRoot, "audit.json"),
        JSON.stringify(
          {
            boundary: "real Chrome → isolated daemon Files toolbar Refresh",
            sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: appRoot })
              .toString()
              .trim(),
            sourceSha256: await sha256(path.join(appRoot, "src/components/file-explorer-pane.tsx")),
            testSha256: await sha256(
              path.join(appRoot, "e2e/browser/file-explorer-hidden-tooltip.spec.ts"),
            ),
            daemonPort: Number(getE2EDaemonPort()),
            daemonHome,
            step,
            behaviorCompleted,
            workspaceCleanupReturned,
            postCleanup,
            daemonLogRetained,
            observations,
            refreshRequests,
            refreshHoldArmed,
            refreshHoldCleanup,
            heldRefreshReleaseFailed,
            screenshots,
          },
          null,
          2,
        ),
      );
    }
  };

  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);
      const action = page.getByTestId("files-refresh").filter({ visible: true }).first();
      const nameInput = page.getByTestId("file-explorer-name-input");
      const tooltipLabel = page.locator("#overlay-root").getByText("Refresh files", {
        exact: true,
      });
      await expect(action).toHaveAttribute("aria-label", "Refresh files");
      await expect(action).toBeEnabled();
      await expect(nameInput).toHaveCount(0);
      const trigger = await action.boundingBox();
      if (!trigger) throw new Error("Refresh action has no browser rect");
      expect(trigger.width).toBe(24);
      expect(trigger.height).toBe(24);

      step = `${theme}-hover`;
      await action.hover();
      await capture(`${theme}-before-hover-oracle.png`);
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const hoverPaint = await paintedTooltip(tooltipLabel);
      const hoverContrast = contrastRatio(hoverPaint.color, hoverPaint.background);
      expect(hoverContrast).toBeGreaterThanOrEqual(7);
      withinViewport(hoverPaint.rect, { width: 1280, height: 800 }, 0.5);
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
      await expect(nameInput).toHaveCount(0);
      observations.push({
        theme,
        modality: "hover",
        trigger,
        tooltip: hoverPaint.rect,
        opacity: hoverPaint.opacity,
        contrast: hoverContrast,
      });
      await capture(`${theme}-hover.png`);

      step = `${theme}-keyboard-focus`;
      await page.mouse.move(0, 0);
      await expect(tooltipLabel).toHaveCount(0);
      let tabSteps = 0;
      for (; tabSteps < 80; tabSteps++) {
        await page.keyboard.press("Tab");
        if (await action.evaluate((element) => document.activeElement === element)) break;
      }
      expect(tabSteps).toBeLessThan(80);
      await expect(action).toBeFocused();
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      await expect
        .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const focusPaint = await paintedTooltip(tooltipLabel);
      const focusContrast = contrastRatio(focusPaint.color, focusPaint.background);
      expect(focusContrast).toBeGreaterThanOrEqual(7);
      withinViewport(focusPaint.rect, { width: 1280, height: 800 }, 0.5);
      expect(focusPaint.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
      await expect(nameInput).toHaveCount(0);
      observations.push({
        theme,
        modality: "focus",
        trigger,
        tooltip: focusPaint.rect,
        opacity: focusPaint.opacity,
        contrast: focusContrast,
        tabSteps: tabSteps + 1,
      });
      await capture(`${theme}-focus.png`);
      await page.keyboard.press("Escape");
      await expect(tooltipLabel).toHaveCount(0);
      await expect(action).toBeFocused();

      step = `${theme}-busy`;
      const before = gate.getClientRequestCount("file_explorer_request");
      gate.holdNextClientRequest("file_explorer_request");
      refreshHoldArmed = true;
      await action.click();
      await expect
        .poll(() => gate.getClientRequestCount("file_explorer_request"))
        .toBeGreaterThan(before);
      await gate.waitForHeldClientRequest();
      heldRefreshRequest = true;
      const after = gate.getClientRequestCount("file_explorer_request");
      const request = gate.getClientRequests("file_explorer_request").at(-1);
      expect(request?.mode).toBe("list");
      expect(request?.path).toBe(".");
      refreshRequests.push({ theme, before, after, mode: request?.mode, path: request?.path });
      await expect(action).toHaveAttribute("aria-label", "Refreshing files");
      await expect(action).toBeDisabled();
      await expect(tooltipLabel).toHaveCount(0);
      await expect(nameInput).toHaveCount(0);
      await capture(`${theme}-busy.png`);
      gate.releaseHeldClientRequest();
      heldRefreshRequest = false;
      refreshHoldArmed = false;
      await expect(action).toHaveAttribute("aria-label", "Refresh files");
      await expect(action).toBeEnabled();
    }

    step = "compact";
    await page.setViewportSize({ width: 390, height: 844 });
    const compactAction = page.getByTestId("files-refresh").filter({ visible: true }).first();
    await expect(compactAction).toHaveAttribute("aria-label", "Refresh files");
    const before = gate.getClientRequestCount("file_explorer_request");
    await compactAction.click();
    await expect
      .poll(() => gate.getClientRequestCount("file_explorer_request"))
      .toBeGreaterThan(before);
    const after = gate.getClientRequestCount("file_explorer_request");
    const request = gate.getClientRequests("file_explorer_request").at(-1);
    expect(request?.mode).toBe("list");
    expect(request?.path).toBe(".");
    refreshRequests.push({
      theme: "compact",
      before,
      after,
      mode: request?.mode,
      path: request?.path,
    });
    await expect(compactAction).toHaveAttribute("aria-label", "Refresh files");
    await capture("compact-refreshed.png");
    behaviorCompleted = true;
  } finally {
    await finalizeRefreshAudit();
  }
});

test("Files hidden-file action explains itself and retains its toggle behavior", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({
    repoPrefix: "hidden-tooltip-",
    repo: {
      files: [
        { path: ".env", content: "LOCAL=1\n" },
        { path: "README.md", content: "# Demo\n" },
      ],
    },
  });
  const observations: Array<{
    theme: "light" | "dark";
    label: string;
    trigger: Rect;
    tooltip: Rect;
    opacity: number;
    contrast: number;
    focusTooltip: Rect;
    focusOpacity: number;
    focusContrast: number;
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
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);
      const toggle = page.getByTestId("files-hidden-toggle").filter({ visible: true }).first();
      const hiddenFile = page.getByTestId("file-explorer-tree-scroll").getByText(".env", {
        exact: true,
      });
      await expect(toggle).toHaveAttribute("aria-label", "Hide hidden files");
      const unselectedBackground = await toggle.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      await expect(hiddenFile).toBeVisible();

      for (const label of ["Hide hidden files", "Show hidden files"]) {
        const tooltipLabel = page.locator("#overlay-root").getByText(label, { exact: true });
        await toggle.hover();
        await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const painted = await paintedTooltip(tooltipLabel);
        const trigger = await toggle.boundingBox();
        if (!trigger) throw new Error("Hidden-files action has no browser rect");
        expect(trigger.width).toBe(24);
        expect(trigger.height).toBe(24);
        const contrast = contrastRatio(painted.color, painted.background);
        expect(painted.opacity).toBeGreaterThanOrEqual(0.99);
        expect(contrast).toBeGreaterThanOrEqual(7);
        expect(painted.rect.x).toBeGreaterThanOrEqual(8);
        expect(painted.rect.y).toBeGreaterThanOrEqual(8);
        expect(painted.rect.x + painted.rect.width).toBeLessThanOrEqual(1272.5);
        expect(painted.rect.y + painted.rect.height).toBeLessThanOrEqual(792);
        expect(painted.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
        await page.screenshot({
          path: testInfo.outputPath(
            `${theme}-${label.startsWith("Hide") ? "hide" : "show"}-hover.png`,
          ),
        });

        await page.mouse.move(0, 0);
        await expect(tooltipLabel).toHaveCount(0);
        await toggle.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(toggle).toBeFocused();
        await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const focusPainted = await paintedTooltip(tooltipLabel);
        const focusContrast = contrastRatio(focusPainted.color, focusPainted.background);
        expect(focusPainted.opacity).toBeGreaterThanOrEqual(0.99);
        expect(focusContrast).toBeGreaterThanOrEqual(7);
        expect(focusPainted.rect.x).toBeGreaterThanOrEqual(8);
        expect(focusPainted.rect.y).toBeGreaterThanOrEqual(8);
        expect(focusPainted.rect.x + focusPainted.rect.width).toBeLessThanOrEqual(1272.5);
        expect(focusPainted.rect.y + focusPainted.rect.height).toBeLessThanOrEqual(792);
        expect(focusPainted.rect.y).toBeGreaterThanOrEqual(trigger.y + trigger.height + 7);
        observations.push({
          theme,
          label,
          trigger,
          tooltip: painted.rect,
          opacity: painted.opacity,
          contrast,
          focusTooltip: focusPainted.rect,
          focusOpacity: focusPainted.opacity,
          focusContrast,
        });
        await page.screenshot({
          path: testInfo.outputPath(
            `${theme}-${label.startsWith("Hide") ? "hide" : "show"}-focus.png`,
          ),
        });
        await page.keyboard.press("Escape");
        await expect(tooltipLabel).toHaveCount(0);
        await expect(toggle).toBeFocused();
        await toggle.click();
        await expect(toggle).toHaveAttribute(
          "aria-label",
          label === "Hide hidden files" ? "Show hidden files" : "Hide hidden files",
        );
        const toggledTrigger = await toggle.boundingBox();
        expect(toggledTrigger).toEqual(trigger);
        await page.mouse.move(0, 0);
        const toggledBackground = await toggle.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        );
        if (label === "Hide hidden files") expect(toggledBackground).not.toBe(unselectedBackground);
        else expect(toggledBackground).toBe(unselectedBackground);
        if (label === "Hide hidden files") await expect(hiddenFile).toHaveCount(0);
        else await expect(hiddenFile).toBeVisible();
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const compactToggle = page.getByTestId("files-hidden-toggle").filter({ visible: true }).first();
    await expect(compactToggle).toBeVisible();
    await expect(compactToggle).toHaveAttribute("aria-label", "Hide hidden files");
    await compactToggle.click({ timeout: 5_000 });
    await expect(compactToggle).toHaveAttribute("aria-label", "Show hidden files");
    await expect(
      page.getByTestId("file-explorer-tree-scroll").getByText(".env", { exact: true }),
    ).toHaveCount(0);
    await writeFile(
      testInfo.outputPath("hidden-tooltip-manifest.json"),
      JSON.stringify(
        {
          boundary: "real Chrome → isolated daemon Files explorer",
          daemonPort: Number(getE2EDaemonPort()),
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
