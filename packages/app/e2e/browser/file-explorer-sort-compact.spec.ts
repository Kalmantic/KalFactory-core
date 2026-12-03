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

const SPEC_PATH = "e2e/browser/file-explorer-sort-compact.spec.ts";
const SORT_PATH = "src/components/file-explorer-pane.tsx";
const EXPLORER_PATH = "src/components/compact-explorer-sidebar.tsx";
const WORKSPACE_PATH = "src/screens/workspace/workspace-screen.tsx";
const INK = "rgb(20, 18, 13)";
const PAPER = "rgb(250, 253, 247)";

interface SortAppearance {
  role: string | null;
  ariaLabel: string | null;
  text: string;
  outlineWidth: string;
  outlineStyle: string;
  outlineColor: string;
  outlineOffset: string;
  rect: { x: number; y: number; width: number; height: number };
}

interface CompactCell {
  theme: "light" | "dark";
  url: string;
  unavailableCount: number;
  explorerExpanded: string | null;
  filesTabVisible: boolean;
  initial: SortAppearance;
  focused: SortAppearance;
  focusBeforeScreenshot: FocusState;
  focusAfterScreenshot: FocusState;
  paintedOutlinePixels: number;
  tabSteps: number | null;
  labelAfterEnter: string;
  labelAfterSpace: string;
  labelAfterReturn: string;
  ariaAfterEnter: string | null;
  ariaAfterSpace: string | null;
  ariaAfterReturn: string | null;
  screenshot: { path: string; sha256: string };
}

interface FocusState {
  active: boolean;
  hit: boolean;
  rect: SortAppearance["rect"];
  outlineWidth: string;
  outlineColor: string;
}

interface TriggerInventory {
  ariaLabel: string | null;
  rect: SortAppearance["rect"];
  inCompactContent: boolean;
  ancestors: Array<{
    testId: string | null;
    display: string;
    transform: string;
    overflow: string;
  }>;
}

interface HighTextGeometry {
  trigger: SortAppearance["rect"];
  label: SortAppearance["rect"];
  text: SortAppearance["rect"];
  firstAction: SortAppearance["rect"] | null;
  fontSize: string;
  lineHeight: string;
  textInsideTrigger: boolean;
  labelInsideTrigger: boolean;
  toolbarGap: number | null;
  viewportOverflow: number;
  paneOverflow: number;
}

interface HighTextCell {
  theme: "light" | "dark";
  route: string;
  before: HighTextGeometry;
  afterEnter: HighTextGeometry;
  afterSpace: HighTextGeometry;
  ariaBefore: string | null;
  ariaAfterEnter: string | null;
  ariaAfterSpace: string | null;
  focused: FocusState;
  outlineStyle: SortAppearance;
  paintedOutlinePixels: number;
  tabSteps: number | null;
  screenshot: { path: string; sha256: string };
}

const NEXT_SORT_LABEL: Record<string, string> = {
  "Sort by Name": "Sort by Modified",
  "Sort by Modified": "Sort by Size",
  "Sort by Size": "Sort by Name",
};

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

async function appearance(trigger: Locator): Promise<SortAppearance> {
  return trigger.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      role: element.getAttribute("role"),
      ariaLabel: element.getAttribute("aria-label"),
      text: element.textContent?.trim() ?? "",
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    };
  });
}

async function naturalTabTo(page: Page, trigger: Locator): Promise<number | null> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let step = 1; step <= 100; step += 1) {
    await page.keyboard.press("Tab");
    if (await trigger.evaluate((element) => element === document.activeElement)) return step;
  }
  return null;
}

async function focusState(trigger: Locator): Promise<FocusState> {
  return trigger.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const style = getComputedStyle(element);
    return {
      active: document.activeElement === element,
      hit: hit === element || element.contains(hit),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
    };
  });
}

async function isStableFocusedTarget(trigger: Locator): Promise<boolean> {
  return trigger.evaluate(
    (element) =>
      new Promise<boolean>((resolve) => {
        const first = element.getBoundingClientRect();
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const second = element.getBoundingClientRect();
            const delta =
              Math.abs(first.x - second.x) +
              Math.abs(first.y - second.y) +
              Math.abs(first.width - second.width) +
              Math.abs(first.height - second.height);
            resolve(document.activeElement === element && delta < 0.5);
          });
        });
      }),
  );
}

async function triggerInventory(page: Page): Promise<TriggerInventory[]> {
  return page.locator('[data-testid="files-sort-trigger"]').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const ancestors: TriggerInventory["ancestors"] = [];
      for (
        let node: Element | null = element;
        node && ancestors.length < 8;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        ancestors.push({
          testId: node.getAttribute("data-testid"),
          display: style.display,
          transform: style.transform,
          overflow: style.overflow,
        });
      }
      return {
        ariaLabel: element.getAttribute("aria-label"),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        inCompactContent: element.closest('[data-testid="explorer-content-area"]') !== null,
        ancestors,
      };
    }),
  );
}

async function paintedTopOutlinePixels(
  page: Page,
  image: Buffer,
  rect: SortAppearance["rect"],
  expectedColor: [number, number, number],
): Promise<number> {
  return page.evaluate(
    async ({ pngBase64, rect: targetRect, expectedColor: targetColor }) => {
      const screenshotImage = new Image();
      screenshotImage.src = `data:image/png;base64,${pngBase64}`;
      await screenshotImage.decode();
      const canvas = document.createElement("canvas");
      canvas.width = screenshotImage.width;
      canvas.height = screenshotImage.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas 2D context is unavailable for screenshot audit");
      context.drawImage(screenshotImage, 0, 0);
      const left = Math.ceil(targetRect.x + 6);
      const right = Math.floor(targetRect.x + targetRect.width - 6);
      const top = Math.floor(targetRect.y - 5);
      const bottom = Math.ceil(targetRect.y - 1);
      let matches = 0;
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
          if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) continue;
          const pixel = context.getImageData(x, y, 1, 1).data;
          const distance =
            Math.abs(pixel[0] - targetColor[0]) +
            Math.abs(pixel[1] - targetColor[1]) +
            Math.abs(pixel[2] - targetColor[2]);
          if (distance <= 24) matches += 1;
        }
      }
      return matches;
    },
    { pngBase64: image.toString("base64"), rect, expectedColor },
  );
}

async function highTextGeometry(trigger: Locator): Promise<HighTextGeometry> {
  return trigger.evaluate((element) => {
    const label = element.querySelector('[data-testid="files-sort-label"]');
    const pane = element.closest('[data-testid="files-pane-header"]');
    if (!label || !pane) throw new Error("Sort label or Files toolbar missing");
    const textRange = document.createRange();
    textRange.selectNodeContents(label);
    const textRect = textRange.getBoundingClientRect();
    const triggerRect = element.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    const action = pane.querySelector('[data-testid="files-new-file"]');
    const actionRect = action?.getBoundingClientRect() ?? null;
    const style = getComputedStyle(label);
    const rect = (value: DOMRect) => ({
      x: value.x,
      y: value.y,
      width: value.width,
      height: value.height,
    });
    return {
      trigger: rect(triggerRect),
      label: rect(labelRect),
      text: rect(textRect),
      firstAction: actionRect ? rect(actionRect) : null,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      textInsideTrigger:
        textRect.top >= triggerRect.top - 0.5 && textRect.bottom <= triggerRect.bottom + 0.5,
      labelInsideTrigger:
        labelRect.top >= triggerRect.top - 0.5 && labelRect.bottom <= triggerRect.bottom + 0.5,
      toolbarGap: actionRect ? actionRect.left - triggerRect.right : null,
      viewportOverflow:
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
    };
  });
}

async function captureHighTextCell(
  page: Page,
  testInfo: TestInfo,
  theme: "light" | "dark",
  route: string,
): Promise<HighTextCell> {
  await page.emulateMedia({ colorScheme: theme });
  await expect(page).toHaveURL(route);
  const content = page.getByTestId("explorer-content-area").filter({ visible: true }).first();
  const trigger = content.getByTestId("files-sort-trigger").filter({ visible: true });
  await expect(trigger).toHaveCount(1);
  await expect(trigger).toBeVisible();
  const ariaBefore = await trigger.getAttribute("aria-label");
  const tabSteps = await naturalTabTo(page, trigger);
  await expect.poll(async () => isStableFocusedTarget(trigger), { timeout: 2_000 }).toBe(true);
  const focused = await focusState(trigger);
  const outlineStyle = await appearance(trigger);
  const before = await highTextGeometry(trigger);
  const filename = testInfo.outputPath(`compact-sort-high-text-${theme}.png`);
  const image = await page.screenshot({ path: filename });
  await testInfo.attach(path.basename(filename), { body: image, contentType: "image/png" });
  const paintedOutlinePixels = await paintedTopOutlinePixels(
    page,
    image,
    focused.rect,
    theme === "light" ? [20, 18, 13] : [250, 253, 247],
  );
  await page.keyboard.press("Enter");
  const ariaAfterEnter = await trigger.getAttribute("aria-label");
  const afterEnter = await highTextGeometry(trigger);
  await page.keyboard.press("Space");
  const ariaAfterSpace = await trigger.getAttribute("aria-label");
  const afterSpace = await highTextGeometry(trigger);
  return {
    theme,
    route: page.url(),
    before,
    afterEnter,
    afterSpace,
    ariaBefore,
    ariaAfterEnter,
    ariaAfterSpace,
    focused,
    outlineStyle,
    paintedOutlinePixels,
    tabSteps,
    screenshot: { path: filename, sha256: createHash("sha256").update(image).digest("hex") },
  };
}

async function captureCell(
  page: Page,
  testInfo: TestInfo,
  theme: "light" | "dark",
  route: string,
): Promise<CompactCell> {
  await page.emulateMedia({ colorScheme: theme });
  await expect(page).toHaveURL(route);
  const unavailable = page.getByText("Workspace unavailable", { exact: true });
  await expect(unavailable).toHaveCount(0);
  const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
  const filesTab = page.getByTestId("explorer-tab-files").filter({ visible: true }).first();
  const content = page.getByTestId("explorer-content-area").filter({ visible: true }).first();
  const trigger = content.getByTestId("files-sort-trigger").filter({ visible: true });
  const label = trigger.getByTestId("files-sort-label");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(filesTab).toBeVisible();
  await expect(content).toBeVisible();
  await expect(trigger).toHaveCount(1);
  await expect(trigger).toBeVisible();
  await expect(label).toHaveText("Name");
  await page.mouse.move(10, 830);
  const initial = await appearance(trigger);
  const tabSteps = await naturalTabTo(page, trigger);
  expect(tabSteps).not.toBeNull();
  await expect.poll(async () => isStableFocusedTarget(trigger), { timeout: 2_000 }).toBe(true);
  const focused = await appearance(trigger);
  await expect(
    page.locator("#overlay-root").getByText("Maximize pane", { exact: true }),
  ).toHaveCount(0, { timeout: 1_000 });
  const focusBeforeScreenshot = await focusState(trigger);
  const filename = testInfo.outputPath(`compact-sort-${theme}.png`);
  const image = await page.screenshot({ path: filename });
  await testInfo.attach(path.basename(filename), { body: image, contentType: "image/png" });
  const focusAfterScreenshot = await focusState(trigger);
  const paintedOutlinePixels = await paintedTopOutlinePixels(
    page,
    image,
    focusBeforeScreenshot.rect,
    theme === "light" ? [20, 18, 13] : [250, 253, 247],
  );
  await page.keyboard.press("Enter");
  await expect(label).toHaveText("Modified");
  const labelAfterEnter = (await label.textContent())?.trim() ?? "";
  const ariaAfterEnter = await trigger.getAttribute("aria-label");
  await page.keyboard.press("Space");
  await expect(label).toHaveText("Size");
  const labelAfterSpace = (await label.textContent())?.trim() ?? "";
  const ariaAfterSpace = await trigger.getAttribute("aria-label");
  await page.keyboard.press("Enter");
  await expect(label).toHaveText("Name");
  const labelAfterReturn = (await label.textContent())?.trim() ?? "";
  const ariaAfterReturn = await trigger.getAttribute("aria-label");
  return {
    theme,
    url: page.url(),
    unavailableCount: await unavailable.count(),
    explorerExpanded: await toggle.getAttribute("aria-expanded"),
    filesTabVisible: await filesTab.isVisible(),
    initial,
    focused,
    focusBeforeScreenshot,
    focusAfterScreenshot,
    paintedOutlinePixels,
    tabSteps,
    labelAfterEnter,
    labelAfterSpace,
    labelAfterReturn,
    ariaAfterEnter,
    ariaAfterSpace,
    ariaAfterReturn,
    screenshot: { path: filename, sha256: createHash("sha256").update(image).digest("hex") },
  };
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

test("compact Files Sort remains reachable and keyboard-operable", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({
    repoPrefix: "file-sort-compact-",
    repo: { files: [{ path: "alpha.txt", content: "alpha\n" }] },
  });
  const defaultPortAccesses: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "6767") defaultPortAccesses.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).port === "6767") defaultPortAccesses.push(socket.url());
  });
  const cells: CompactCell[] = [];
  let route: string | null = null;
  let toggleBefore: string | null = null;
  let toggleAfter: string | null = null;
  let triggers: TriggerInventory[] = [];
  let failure: unknown = null;
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.workspaceId);
    await openFileExplorer(page);
    route = page.url();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page).toHaveURL(route);
    await expect(page.getByText("Workspace unavailable", { exact: true })).toHaveCount(0);
    const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
    await expect(toggle).toBeVisible();
    toggleBefore = await toggle.getAttribute("aria-expanded");
    expect(toggleBefore).toBe("false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    toggleAfter = await toggle.getAttribute("aria-expanded");
    const filesTab = page.getByTestId("explorer-tab-files").filter({ visible: true }).first();
    await expect(filesTab).toBeVisible();
    await filesTab.click();
    triggers = await triggerInventory(page);
    const compactSort = page
      .getByTestId("explorer-content-area")
      .filter({ visible: true })
      .first()
      .getByTestId("files-sort-trigger")
      .filter({ visible: true });
    await expect(compactSort).toHaveCount(1);
    await expect(compactSort).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      cells.push(await captureCell(page, testInfo, theme, route));
    }
  } catch (error) {
    failure = error;
  } finally {
    const cleanup = await cleanupFixture(workspace, testInfo);
    const root = path.resolve(__dirname, "../..");
    const receipt = testInfo.outputPath("compact-sort-manifest.json");
    const manifest = {
      completed:
        failure === null &&
        cells.length === 2 &&
        cleanup.errors.length === 0 &&
        cleanup.projectPresent === false &&
        cleanup.workspacePresent === false &&
        cleanup.repoPresent === false &&
        cells.every(
          (cell) =>
            cell.focusBeforeScreenshot.active &&
            cell.focusBeforeScreenshot.hit &&
            cell.focusAfterScreenshot.active &&
            cell.focusAfterScreenshot.hit &&
            cell.paintedOutlinePixels > 20 &&
            cell.labelAfterEnter === "Modified" &&
            cell.labelAfterSpace === "Size" &&
            cell.labelAfterReturn === "Name",
        ) &&
        defaultPortAccesses.length === 0,
      sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim(),
      hashes: {
        spec: await sha256(path.join(root, SPEC_PATH)),
        sort: await sha256(path.join(root, SORT_PATH)),
        explorer: await sha256(path.join(root, EXPLORER_PATH)),
        workspace: await sha256(path.join(root, WORKSPACE_PATH)),
      },
      boundary: {
        daemonPort: Number(getE2EDaemonPort()),
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        defaultPortAccesses,
      },
      route,
      toggleBefore,
      toggleAfter,
      triggers,
      cells,
      cleanup,
      failure: failure === null ? null : String(failure),
    };
    await writeFile(receipt, `${JSON.stringify(manifest, null, 2)}\n`);
    await testInfo.attach("Compact Sort manifest", {
      path: receipt,
      contentType: "application/json",
    });
  }
  if (failure) throw failure;
  expect(cells).toHaveLength(2);
  for (const cell of cells) {
    expect(cell.url).toBe(route);
    expect(cell.unavailableCount).toBe(0);
    expect(cell.explorerExpanded).toBe("true");
    expect(cell.filesTabVisible).toBe(true);
    expect(cell.initial).toMatchObject({ role: "button", ariaLabel: "Sort by Name", text: "Name" });
    expect(cell.tabSteps).not.toBeNull();
    expect(cell.focused.outlineWidth).toBe("2px");
    expect(cell.focused.outlineStyle).toBe("solid");
    expect(cell.focused.outlineColor).toBe(cell.theme === "light" ? INK : PAPER);
    expect(cell.focused.outlineOffset).toBe("2px");
    expect(cell.focusBeforeScreenshot.active).toBe(true);
    expect(cell.focusBeforeScreenshot.hit).toBe(true);
    expect(cell.focusBeforeScreenshot.outlineWidth).toBe("2px");
    expect(cell.focusAfterScreenshot.active).toBe(true);
    expect(cell.focusAfterScreenshot.hit).toBe(true);
    expect(cell.focusAfterScreenshot.outlineWidth).toBe("2px");
    expect(
      Math.abs(cell.focusBeforeScreenshot.rect.y - cell.focusAfterScreenshot.rect.y),
    ).toBeLessThan(0.5);
    expect(cell.paintedOutlinePixels).toBeGreaterThan(20);
    expect(cell.focused.rect.x).toBeGreaterThanOrEqual(2);
    expect(cell.focused.rect.x + cell.focused.rect.width).toBeLessThanOrEqual(388);
    expect(cell.focused.rect.y).toBeGreaterThanOrEqual(2);
    expect(cell.focused.rect.y + cell.focused.rect.height).toBeLessThanOrEqual(842);
    expect(cell.labelAfterEnter).toBe("Modified");
    expect(cell.ariaAfterEnter).toBe("Sort by Modified");
    expect(cell.labelAfterSpace).toBe("Size");
    expect(cell.ariaAfterSpace).toBe("Sort by Size");
    expect(cell.labelAfterReturn).toBe("Name");
    expect(cell.ariaAfterReturn).toBe("Sort by Name");
  }
});

interface HighTextBoundaryState {
  route: string | null;
  storedBaseSize: number | null;
  cells: HighTextCell[];
  oldOpenerDisconnectedAfterTheme: boolean;
  replacementOpenerFocusedAfterClose: boolean;
  unavailableCount: number | null;
}

async function exerciseHighTextBoundary(
  page: Page,
  testInfo: TestInfo,
  workspace: SeededWorkspace,
  state: HighTextBoundaryState,
): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem(
      "@openkals:app-settings",
      JSON.stringify({ theme: "auto", uiBaseFontSize: 21 }),
    );
  });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);
  state.route = page.url();
  state.storedBaseSize = await page.evaluate(() => {
    const value = localStorage.getItem("@openkals:app-settings");
    return value ? (JSON.parse(value).uiBaseFontSize as number | null) : null;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page).toHaveURL(state.route);
  const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const filesTab = page.getByTestId("explorer-tab-files").filter({ visible: true }).first();
  await filesTab.click();
  state.cells.push(await captureHighTextCell(page, testInfo, "light", state.route));
  const oldOpener = await toggle.elementHandle();
  if (!oldOpener) throw new Error("Workspace explorer opener missing before theme change");
  state.cells.push(await captureHighTextCell(page, testInfo, "dark", state.route));
  state.oldOpenerDisconnectedAfterTheme = !(await oldOpener.evaluate((node) => node.isConnected));
  await page.getByTestId("explorer-close").filter({ visible: true }).first().click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  state.replacementOpenerFocusedAfterClose = await toggle.evaluate(
    (node) => document.activeElement === node,
  );
  state.unavailableCount = await page.getByText("Workspace unavailable", { exact: true }).count();
}

function assertHighTextGeometry(geometry: HighTextGeometry): void {
  expect(geometry.fontSize).toBe("18px");
  expect(geometry.textInsideTrigger).toBe(true);
  expect(geometry.labelInsideTrigger).toBe(true);
  expect(geometry.label.height).toBeLessThanOrEqual(geometry.trigger.height + 0.5);
  expect(geometry.text.x).toBeGreaterThanOrEqual(geometry.trigger.x - 0.5);
  expect(geometry.text.x + geometry.text.width).toBeLessThanOrEqual(
    geometry.trigger.x + geometry.trigger.width + 0.5,
  );
  expect(geometry.toolbarGap).not.toBeNull();
  expect(geometry.toolbarGap).toBeGreaterThanOrEqual(4);
  expect(geometry.viewportOverflow).toBeLessThanOrEqual(1);
  expect(geometry.paneOverflow).toBeLessThanOrEqual(1);
  expect(geometry.trigger.x).toBeGreaterThanOrEqual(4);
  expect(geometry.trigger.x + geometry.trigger.width).toBeLessThanOrEqual(386);
}

function assertHighTextCell(cell: HighTextCell, route: string | null): void {
  expect(cell.route).toBe(route);
  expect(cell.tabSteps).not.toBeNull();
  expect(cell.focused.active).toBe(true);
  expect(cell.focused.hit).toBe(true);
  expect(cell.outlineStyle).toMatchObject({
    role: "button",
    outlineWidth: "2px",
    outlineStyle: "solid",
    outlineColor: cell.theme === "light" ? INK : PAPER,
    outlineOffset: "2px",
  });
  expect(cell.paintedOutlinePixels).toBeGreaterThan(20);
  expect(cell.ariaAfterEnter).toBe(NEXT_SORT_LABEL[cell.ariaBefore ?? ""]);
  expect(cell.ariaAfterSpace).toBe(NEXT_SORT_LABEL[cell.ariaAfterEnter ?? ""]);
  for (const geometry of [cell.before, cell.afterEnter, cell.afterSpace]) {
    assertHighTextGeometry(geometry);
  }
}

test("compact Files Sort at 21px keeps text, focus, and toolbar clear", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({
    repoPrefix: "file-sort-high-text-",
    repo: { files: [{ path: "alpha.txt", content: "alpha\n" }] },
  });
  const defaultPortAccesses: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "6767") defaultPortAccesses.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).port === "6767") defaultPortAccesses.push(socket.url());
  });
  const state: HighTextBoundaryState = {
    route: null,
    storedBaseSize: null,
    cells: [],
    oldOpenerDisconnectedAfterTheme: false,
    replacementOpenerFocusedAfterClose: false,
    unavailableCount: null,
  };
  let failure: unknown = null;
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    await exerciseHighTextBoundary(page, testInfo, workspace, state);
    expect(state.cells).toHaveLength(2);
    expect(state.storedBaseSize).toBe(21);
    expect(state.oldOpenerDisconnectedAfterTheme).toBe(true);
    expect(state.replacementOpenerFocusedAfterClose).toBe(true);
    expect(state.unavailableCount).toBe(0);
    for (const cell of state.cells) assertHighTextCell(cell, state.route);
  } catch (error) {
    failure = error;
  } finally {
    const cleanup = await cleanupFixture(workspace, testInfo);
    const root = path.resolve(__dirname, "../..");
    const receipt = testInfo.outputPath("compact-sort-high-text-manifest.json");
    const manifest = {
      complete:
        failure === null &&
        state.cells.length === 2 &&
        state.storedBaseSize === 21 &&
        state.oldOpenerDisconnectedAfterTheme &&
        state.replacementOpenerFocusedAfterClose &&
        state.unavailableCount === 0 &&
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
        sort: await sha256(path.join(root, SORT_PATH)),
        explorer: await sha256(path.join(root, EXPLORER_PATH)),
        workspace: await sha256(path.join(root, WORKSPACE_PATH)),
        host: await sha256(path.join(root, "src/components/compact-explorer-sidebar-host.tsx")),
        presentation: await sha256(path.join(root, "src/mobile-panels/presentation.tsx")),
        focus: await sha256(path.join(root, "src/mobile-panels/use-mobile-panel-focus.web.ts")),
      },
      boundary: {
        daemonPort: Number(getE2EDaemonPort()),
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        defaultPortAccesses,
      },
      ...state,
      cleanup,
      failure: failure === null ? null : String(failure),
    };
    await writeFile(receipt, `${JSON.stringify(manifest, null, 2)}\n`);
    await testInfo.attach("Compact Sort high-text manifest", {
      path: receipt,
      contentType: "application/json",
    });
  }
  if (failure) throw failure;
});
