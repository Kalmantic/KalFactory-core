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

const SPEC_PATH = "e2e/browser/file-explorer-sort-focus.spec.ts";
const SOURCE_PATH = "src/components/file-explorer-pane.tsx";
const INK = "rgb(20, 18, 13)";
const PAPER = "rgb(250, 253, 247)";

interface SortAppearance {
  tag: string;
  role: string | null;
  ariaLabel: string | null;
  tabIndex: number;
  text: string;
  outlineWidth: string;
  outlineStyle: string;
  outlineColor: string;
  outlineOffset: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SortCell {
  theme: "light" | "dark";
  viewport: { width: number; height: number };
  initial: SortAppearance;
  ariaSnapshot: string;
  tabSteps: number | null;
  focused: SortAppearance;
  activeBeforeEnter: boolean;
  activeAfterEnter: boolean;
  activeAfterSpace: boolean;
  activeAfterReturn: boolean;
  sameNodeAfterEnter: boolean;
  sameNodeAfterSpace: boolean;
  sameNodeAfterReturn: boolean;
  keyboardEvents: SortKeyboardEvent[];
  labelAfterEnter: string | null;
  labelAfterSpace: string | null;
  labelAfterReturn: string | null;
  ariaAfterEnter: string | null;
  ariaAfterSpace: string | null;
  ariaAfterReturn: string | null;
  blurred: SortAppearance;
  screenshot: { path: string; sha256: string };
}

interface SortKeyboardEvent {
  phase: "capture" | "bubble";
  type: string;
  key: string | null;
  defaultPrevented: boolean;
  targetIsOriginal: boolean;
  targetIsCurrent: boolean;
  activeIsCurrent: boolean;
  currentIsOriginal: boolean;
  currentLabel: string | null;
}

interface SortProbe {
  events: SortKeyboardEvent[];
  original: Element;
  remove(): void;
}

async function installKeyboardProbe(trigger: Locator): Promise<void> {
  await trigger.evaluate((original) => {
    const host = window as typeof window & { __fileSortProbe?: SortProbe };
    host.__fileSortProbe?.remove();
    const events: SortKeyboardEvent[] = [];
    const handlers: Array<{ type: string; handler: EventListener; capture: boolean }> = [];
    for (const type of ["keydown", "keyup", "click"]) {
      for (const capture of [true, false]) {
        const handler: EventListener = (event) => {
          const current = document.querySelector('[data-testid="files-sort-trigger"]');
          const target = event.target;
          if (!(target instanceof Node) || !current) return;
          if (target !== current && !current.contains(target)) return;
          events.push({
            phase: capture ? "capture" : "bubble",
            type,
            key: event instanceof KeyboardEvent ? event.key : null,
            defaultPrevented: event.defaultPrevented,
            targetIsOriginal: target === original || original.contains(target),
            targetIsCurrent: target === current || current.contains(target),
            activeIsCurrent: document.activeElement === current,
            currentIsOriginal: current === original,
            currentLabel: current.getAttribute("aria-label"),
          });
        };
        document.addEventListener(type, handler, capture);
        handlers.push({ type, handler, capture });
      }
    }
    host.__fileSortProbe = {
      events,
      original,
      remove: () => {
        for (const { type, handler, capture } of handlers) {
          document.removeEventListener(type, handler, capture);
        }
      },
    };
  });
}

async function probeState(page: Page): Promise<{ sameNode: boolean; events: SortKeyboardEvent[] }> {
  return page.evaluate(() => {
    const probe = (window as typeof window & { __fileSortProbe?: SortProbe }).__fileSortProbe;
    return {
      sameNode: probe?.original === document.querySelector('[data-testid="files-sort-trigger"]'),
      events: probe?.events ?? [],
    };
  });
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

async function appearance(trigger: Locator): Promise<SortAppearance> {
  return trigger.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute("role"),
      ariaLabel: element.getAttribute("aria-label"),
      tabIndex: (element as HTMLElement).tabIndex,
      text: element.textContent?.trim() ?? "",
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function naturalTabTo(page: Page, trigger: Locator): Promise<number | null> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let step = 1; step <= 80; step += 1) {
    await page.keyboard.press("Tab");
    if (await trigger.evaluate((element) => element === document.activeElement)) return step;
  }
  return null;
}

async function isActive(trigger: Locator): Promise<boolean> {
  return trigger.evaluate((element) => element === document.activeElement);
}

async function observedLabel(label: Locator, expected: string): Promise<string | null> {
  await expect
    .poll(async () => (await label.textContent())?.trim() ?? null, { timeout: 1_500 })
    .toBe(expected)
    .catch(() => undefined);
  return (await label.textContent())?.trim() ?? null;
}

async function captureCell(
  page: Page,
  testInfo: TestInfo,
  theme: "light" | "dark",
  viewport: { width: number; height: number },
): Promise<SortCell> {
  // Observe one mounted Files pane through system-mode and viewport changes.
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize(viewport);
  const trigger = page.getByTestId("files-sort-trigger").filter({ visible: true }).first();
  const label = trigger.getByTestId("files-sort-label");
  await expect(trigger).toBeVisible();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await label.textContent())?.trim() === "Name") break;
    await trigger.click();
  }
  await expect(label).toHaveText("Name");
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await expect.poll(async () => (await appearance(trigger)).outlineWidth).toBe("0px");
  const initial = await appearance(trigger);
  const ariaSnapshot = await trigger.ariaSnapshot();
  const tabSteps = await naturalTabTo(page, trigger);
  const focused = await appearance(trigger);
  const activeBeforeEnter = await isActive(trigger);
  await expect(
    page.locator("#overlay-root").getByText("Maximize pane", { exact: true }),
  ).toHaveCount(0, { timeout: 1_000 });
  const filename = testInfo.outputPath(`sort-focus-${theme}-${viewport.width}.png`);
  const image = await page.screenshot({ path: filename });
  await testInfo.attach(path.basename(filename), { body: image, contentType: "image/png" });
  let labelAfterEnter: string | null = null;
  let labelAfterSpace: string | null = null;
  let labelAfterReturn: string | null = null;
  let ariaAfterEnter: string | null = null;
  let ariaAfterSpace: string | null = null;
  let ariaAfterReturn: string | null = null;
  let activeAfterEnter = false;
  let activeAfterSpace = false;
  let activeAfterReturn = false;
  let sameNodeAfterEnter = false;
  let sameNodeAfterSpace = false;
  let sameNodeAfterReturn = false;
  let keyboardEvents: SortKeyboardEvent[] = [];
  if (tabSteps !== null) {
    await installKeyboardProbe(trigger);
    await page.keyboard.press("Enter");
    labelAfterEnter = await observedLabel(label, "Modified");
    ariaAfterEnter = await trigger.getAttribute("aria-label");
    activeAfterEnter = await isActive(trigger);
    sameNodeAfterEnter = (await probeState(page)).sameNode;
    await page.keyboard.press("Space");
    labelAfterSpace = await observedLabel(label, "Size");
    ariaAfterSpace = await trigger.getAttribute("aria-label");
    activeAfterSpace = await isActive(trigger);
    sameNodeAfterSpace = (await probeState(page)).sameNode;
    await page.keyboard.press("Enter");
    labelAfterReturn = await observedLabel(label, "Name");
    ariaAfterReturn = await trigger.getAttribute("aria-label");
    activeAfterReturn = await isActive(trigger);
    const probe = await probeState(page);
    sameNodeAfterReturn = probe.sameNode;
    keyboardEvents = probe.events;
  }
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await expect.poll(async () => (await appearance(trigger)).outlineWidth).toBe("0px");
  const blurred = await appearance(trigger);
  return {
    theme,
    viewport,
    initial,
    ariaSnapshot,
    tabSteps,
    focused,
    activeBeforeEnter,
    activeAfterEnter,
    activeAfterSpace,
    activeAfterReturn,
    sameNodeAfterEnter,
    sameNodeAfterSpace,
    sameNodeAfterReturn,
    keyboardEvents,
    labelAfterEnter,
    labelAfterSpace,
    labelAfterReturn,
    ariaAfterEnter,
    ariaAfterSpace,
    ariaAfterReturn,
    blurred,
    screenshot: { path: filename, sha256: createHash("sha256").update(image).digest("hex") },
  };
}

function focusStayed(cell: SortCell): boolean {
  return (
    cell.activeBeforeEnter &&
    cell.activeAfterEnter &&
    cell.activeAfterSpace &&
    cell.activeAfterReturn
  );
}

function sortCellPasses(cell: SortCell): boolean {
  const bounds = ["x", "y", "width", "height"] as const;
  const unchangedBounds = bounds.every((key) => cell.initial[key] === cell.focused[key]);
  return (
    cell.initial.role === "button" &&
    cell.initial.text === "Name" &&
    cell.initial.ariaLabel === "Sort by Name" &&
    cell.initial.outlineWidth === "0px" &&
    cell.ariaSnapshot.includes("Sort by Name") &&
    cell.tabSteps !== null &&
    focusStayed(cell) &&
    unchangedBounds &&
    cell.focused.outlineWidth === "2px" &&
    cell.focused.outlineStyle === "solid" &&
    cell.focused.outlineColor === (cell.theme === "light" ? INK : PAPER) &&
    cell.focused.outlineOffset === "2px" &&
    cell.labelAfterEnter === "Modified" &&
    cell.ariaAfterEnter === "Sort by Modified" &&
    cell.labelAfterSpace === "Size" &&
    cell.ariaAfterSpace === "Sort by Size" &&
    cell.labelAfterReturn === "Name" &&
    cell.ariaAfterReturn === "Sort by Name" &&
    cell.blurred.outlineWidth === "0px"
  );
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

async function retainManifest(input: {
  testInfo: TestInfo;
  cells: SortCell[];
  cleanup: Awaited<ReturnType<typeof cleanupFixture>>;
  defaultPortAccesses: string[];
  failure: unknown;
}): Promise<void> {
  const { testInfo, cells, cleanup, defaultPortAccesses, failure } = input;
  const root = path.resolve(__dirname, "../..");
  const manifest = {
    completed:
      failure === null &&
      cells.length === 2 &&
      cleanup.errors.length === 0 &&
      cleanup.projectPresent === false &&
      cleanup.workspacePresent === false &&
      cleanup.repoPresent === false &&
      defaultPortAccesses.length === 0 &&
      cells.every(sortCellPasses),
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: await sha256(path.join(root, SOURCE_PATH)),
    specSha256: await sha256(path.join(root, SPEC_PATH)),
    boundary: {
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      defaultPortAccesses,
    },
    cells,
    cleanup,
    failure: failure === null ? null : String(failure),
  };
  const receipt = testInfo.outputPath("file-sort-focus-manifest.json");
  await writeFile(receipt, `${JSON.stringify(manifest, null, 2)}\n`);
  await testInfo.attach("File Sort focus manifest", {
    path: receipt,
    contentType: "application/json",
  });
}

test("Files Sort is named, keyboard-focusable, and cycles without a blue ring", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const workspace = await seedWorkspace({
    repoPrefix: "file-sort-focus-",
    repo: { files: [{ path: "alpha.txt", content: "alpha\n" }] },
  });
  const cells: SortCell[] = [];
  const defaultPortAccesses: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "6767") defaultPortAccesses.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).port === "6767") defaultPortAccesses.push(socket.url());
  });
  let failure: unknown = null;
  let cleanup: Awaited<ReturnType<typeof cleanupFixture>>;
  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.workspaceId);
    await openFileExplorer(page);
    for (const { theme, viewport } of [
      { theme: "light" as const, viewport: { width: 1280, height: 800 } },
      { theme: "dark" as const, viewport: { width: 1280, height: 800 } },
    ]) {
      cells.push(await captureCell(page, testInfo, theme, viewport));
    }
  } catch (error) {
    failure = error;
  } finally {
    cleanup = await cleanupFixture(workspace, testInfo);
    await retainManifest({ testInfo, cells, cleanup, defaultPortAccesses, failure });
  }
  if (failure) throw failure;
  expect(cleanup.errors).toEqual([]);
  expect(cleanup).toMatchObject({
    projectPresent: false,
    workspacePresent: false,
    repoPresent: false,
  });
  expect(defaultPortAccesses).toEqual([]);
  expect(cells).toHaveLength(2);
  for (const cell of cells) {
    expect(cell.initial.role).toBe("button");
    expect(cell.initial.text).toBe("Name");
    expect(cell.initial.ariaLabel).toBe("Sort by Name");
    expect(cell.initial.outlineWidth).toBe("0px");
    expect(cell.ariaSnapshot).toContain("Sort by Name");
    expect(cell.tabSteps).not.toBeNull();
    expect(cell.activeBeforeEnter).toBe(true);
    expect(cell.activeAfterEnter).toBe(true);
    expect(cell.activeAfterSpace).toBe(true);
    expect(cell.activeAfterReturn).toBe(true);
    expect(cell.focused).toMatchObject({
      x: cell.initial.x,
      y: cell.initial.y,
      width: cell.initial.width,
      height: 24,
    });
    expect(cell.focused.outlineWidth).toBe("2px");
    expect(cell.focused.outlineStyle).toBe("solid");
    expect(cell.focused.outlineColor).toBe(cell.theme === "light" ? INK : PAPER);
    expect(cell.focused.outlineOffset).toBe("2px");
    expect(cell.labelAfterEnter).toBe("Modified");
    expect(cell.ariaAfterEnter).toBe("Sort by Modified");
    expect(cell.labelAfterSpace).toBe("Size");
    expect(cell.ariaAfterSpace).toBe("Sort by Size");
    expect(cell.labelAfterReturn).toBe("Name");
    expect(cell.ariaAfterReturn).toBe("Sort by Name");
    expect(cell.blurred.outlineWidth).toBe("0px");
  }
});
