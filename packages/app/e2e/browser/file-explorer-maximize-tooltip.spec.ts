import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import {
  connectSeedClient,
  seedWorkspace,
  type SeededWorkspace,
} from "../support/helpers/seed-client";

const SPEC_PATH = "e2e/browser/file-explorer-maximize-tooltip.spec.ts";
const TOOLTIP_PATH = "src/components/ui/tooltip.tsx";
const TRIGGER_PATH = "src/screens/workspace/workspace-desktop-tabs-row.tsx";
const SORT_PATH = "src/components/file-explorer-pane.tsx";

interface TooltipObservation {
  elapsedMs: number;
  activeTestId: string | null;
  labelCount: number;
  labelText: string | null;
  labelRect: { x: number; y: number; width: number; height: number } | null;
  effectiveOpacity: number;
  displayChain: string[];
  visibilityChain: string[];
  painted: boolean;
  overlayHtml: string;
}

interface ScreenshotReceipt {
  path: string;
  sha256: string;
}

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function pathPresent(file: string): Promise<boolean | null> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
}

async function tabTo(page: Page, target: Locator): Promise<number | null> {
  for (let step = 1; step <= 100; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return step;
  }
  return null;
}

async function observeTooltip(page: Page, startedAt: number): Promise<TooltipObservation> {
  return page.evaluate((start) => {
    const overlay = document.getElementById("overlay-root");
    const labels = Array.from(overlay?.querySelectorAll("*") ?? []).filter(
      (element) =>
        element.textContent?.trim() === "Maximize pane" &&
        !Array.from(element.children).some(
          (child) => child.textContent?.trim() === "Maximize pane",
        ),
    );
    const label = labels[0] ?? null;
    const rect = label?.getBoundingClientRect() ?? null;
    const displayChain: string[] = [];
    const visibilityChain: string[] = [];
    let effectiveOpacity = 1;
    for (let node: Element | null = label; node && node !== overlay; node = node.parentElement) {
      const computed = getComputedStyle(node);
      effectiveOpacity *= Number(computed.opacity);
      displayChain.push(computed.display);
      visibilityChain.push(computed.visibility);
    }
    const active = document.activeElement;
    const visibleGeometry = rect !== null && rect.width > 0 && rect.height > 0;
    return {
      elapsedMs: performance.now() - start,
      activeTestId: active instanceof Element ? active.getAttribute("data-testid") : null,
      labelCount: labels.length,
      labelText: label?.textContent?.trim() ?? null,
      labelRect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
      effectiveOpacity,
      displayChain,
      visibilityChain,
      painted:
        visibleGeometry &&
        effectiveOpacity > 0.05 &&
        displayChain.every((display) => display !== "none") &&
        visibilityChain.every((visibility) => visibility === "visible"),
      overlayHtml: overlay?.innerHTML.slice(0, 4_000) ?? "",
    };
  }, startedAt);
}

async function screenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<ScreenshotReceipt> {
  const file = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: file });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return { path: file, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function cleanupFixture(workspace: SeededWorkspace, testInfo: TestInfo) {
  const cleanup = {
    projectPresent: null as boolean | null,
    workspacePresent: null as boolean | null,
    repoPresent: null as boolean | null,
    daemonLog: null as { path: string; sha256: string } | null,
    errors: [] as string[],
  };
  let observer: Awaited<ReturnType<typeof connectSeedClient>> | null = null;
  try {
    observer = await connectSeedClient();
  } catch (error) {
    cleanup.errors.push(`connectObserver: ${String(error)}`);
  }
  try {
    await workspace.cleanup();
  } catch (error) {
    cleanup.errors.push(`publicCleanup: ${String(error)}`);
  }
  if (observer) {
    try {
      cleanup.projectPresent = (await observer.listProjects()).projects.some(
        (project) => project.projectId === workspace.projectId,
      );
      cleanup.workspacePresent = (await observer.fetchWorkspaces()).entries.some(
        (entry) => entry.id === workspace.workspaceId,
      );
    } catch (error) {
      cleanup.errors.push(`verifyPublicCleanup: ${String(error)}`);
    }
    await observer.close().catch((error) => cleanup.errors.push(`closeObserver: ${String(error)}`));
  }
  cleanup.repoPresent = await pathPresent(workspace.repoPath);
  const daemonHome = process.env.E2E_OPENKALS_HOME;
  if (daemonHome) {
    try {
      const target = testInfo.outputPath("isolated-daemon.log");
      await copyFile(path.join(daemonHome, "daemon.log"), target);
      cleanup.daemonLog = { path: target, sha256: await sha256(target) };
    } catch (error) {
      cleanup.errors.push(`daemonLog: ${String(error)}`);
    }
  }
  return cleanup;
}

test("Maximize tooltip settles after keyboard focus moves to Files Sort", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({
    repoPrefix: "file-max-tooltip-",
    repo: { files: [{ path: "alpha.txt", content: "alpha\n" }] },
  });
  const defaultPortAccesses: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "6767") defaultPortAccesses.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).port === "6767") defaultPortAccesses.push(socket.url());
  });
  const observations: Record<string, TooltipObservation> = {};
  const screenshots: Record<string, ScreenshotReceipt> = {};
  let maximizeTabSteps: number | null = null;
  let sortTabSteps: number | null = null;
  let trigger: { title: string | null; ariaLabel: string | null; role: string | null } | null =
    null;
  let failure: unknown = null;
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.workspaceId);
    await openFileExplorer(page);
    await page.mouse.move(1260, 780);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const maximize = page.getByTestId("workspace-maximize-pane").filter({ visible: true }).first();
    const sort = page.getByTestId("files-sort-trigger").filter({ visible: true }).first();
    await expect(maximize).toBeVisible();
    await expect(sort).toBeVisible();
    trigger = {
      title: await maximize.getAttribute("title"),
      ariaLabel: await maximize.getAttribute("aria-label"),
      role: await maximize.getAttribute("role"),
    };
    maximizeTabSteps = await tabTo(page, maximize);
    expect(maximizeTabSteps).not.toBeNull();
    await expect
      .poll(async () => (await observeTooltip(page, performance.now())).painted)
      .toBe(true);
    const focusedAt = await page.evaluate(() => performance.now());
    observations.maximizeFocused = await observeTooltip(page, focusedAt);
    screenshots.maximizeFocused = await screenshot(page, testInfo, "maximize-focused");
    sortTabSteps = await tabTo(page, sort);
    expect(sortTabSteps).not.toBeNull();
    const sortFocusedAt = await page.evaluate(() => performance.now());
    observations.sortImmediate = await observeTooltip(page, sortFocusedAt);
    screenshots.sortImmediate = await screenshot(page, testInfo, "sort-immediate");
    await expect
      .poll(async () => (await observeTooltip(page, sortFocusedAt)).labelCount, { timeout: 1_000 })
      .toBe(0);
    observations.sortSettled = await observeTooltip(page, sortFocusedAt);
    screenshots.sortSettled = await screenshot(page, testInfo, "sort-settled");
  } catch (error) {
    failure = error;
  } finally {
    const cleanup = await cleanupFixture(workspace, testInfo);
    const root = path.resolve(__dirname, "../..");
    const receipt = testInfo.outputPath("maximize-tooltip-manifest.json");
    const manifest = {
      completed:
        failure === null &&
        maximizeTabSteps !== null &&
        sortTabSteps !== null &&
        cleanup.errors.length === 0 &&
        cleanup.projectPresent === false &&
        cleanup.workspacePresent === false &&
        cleanup.repoPresent === false &&
        defaultPortAccesses.length === 0,
      sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim(),
      hashes: {
        spec: await sha256(path.join(root, SPEC_PATH)),
        tooltip: await sha256(path.join(root, TOOLTIP_PATH)),
        trigger: await sha256(path.join(root, TRIGGER_PATH)),
        sort: await sha256(path.join(root, SORT_PATH)),
      },
      boundary: {
        daemonPort: Number(getE2EDaemonPort()),
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        defaultPortAccesses,
      },
      trigger,
      maximizeTabSteps,
      sortTabSteps,
      observations,
      screenshots,
      cleanup,
      failure: failure === null ? null : String(failure),
    };
    await writeFile(receipt, `${JSON.stringify(manifest, null, 2)}\n`);
    await testInfo.attach("Maximize tooltip diagnostic", {
      path: receipt,
      contentType: "application/json",
    });
  }
  if (failure) throw failure;
});
