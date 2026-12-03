import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ElementHandle, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import {
  connectSeedClient,
  seedWorkspace,
  type SeededWorkspace,
} from "../support/helpers/seed-client";

const SPEC_PATH = "e2e/browser/file-explorer-covered-underlay-focus.spec.ts";
const WORKSPACE_PATH = "src/screens/workspace/workspace-screen.tsx";
const COMPACT_PATH = "src/components/compact-explorer-sidebar.tsx";
const SORT_PATH = "src/components/file-explorer-pane.tsx";
const HOST_PATH = "src/components/compact-explorer-sidebar-host.tsx";
const PRESENTATION_PATH = "src/mobile-panels/presentation.tsx";
const FOCUS_PATH = "src/mobile-panels/use-mobile-panel-focus.web.ts";
const NATIVE_FOCUS_PATH = "src/mobile-panels/use-mobile-panel-focus.native.ts";
const FOCUS_TYPES_PATH = "src/mobile-panels/use-mobile-panel-focus.d.ts";

const NEXT_SORT: Record<string, string> = {
  "Sort by Name": "Sort by Modified",
  "Sort by Modified": "Sort by Size",
  "Sort by Size": "Sort by Name",
};

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SortNode {
  index: number;
  ariaLabel: string | null;
  rect: Rect;
  inCompactContent: boolean;
  hit: boolean;
  hitTestId: string | null;
}

interface TabStop {
  step: number;
  tag: string | null;
  testId: string | null;
  ariaLabel: string | null;
  underlaySort: boolean;
  compactSort: boolean;
  coveredCenter: boolean;
  inactiveSibling: boolean;
  rect: Rect | null;
  hit: boolean | null;
  hitTestId: string | null;
}

interface FocusCell {
  theme: "light" | "dark";
  route: string;
  overlayExpanded: string | null;
  compactSortVisible: boolean;
  unavailableCount: number;
  tabPath: TabStop[];
  compactSortFocused: boolean;
  compactSortHit: boolean | null;
  sortBefore: string | null;
  sortAfterEnter: string | null;
  sortAfterSpace: string | null;
  isolation: PanelIsolation;
  screenshot: { path: string; sha256: string };
}

interface PanelIsolation {
  centerInert: boolean;
  centerAriaHidden: string | null;
  agentListInert: boolean;
  agentListAriaHidden: string | null;
  explorerInert: boolean;
  explorerAriaHidden: string | null;
}

const OPEN_ISOLATION: PanelIsolation = {
  centerInert: true,
  centerAriaHidden: "true",
  agentListInert: true,
  agentListAriaHidden: "true",
  explorerInert: false,
  explorerAriaHidden: null,
};

const CLOSED_ISOLATION: PanelIsolation = {
  centerInert: false,
  centerAriaHidden: null,
  agentListInert: true,
  agentListAriaHidden: "true",
  explorerInert: true,
  explorerAriaHidden: "true",
};

function sameIsolation(actual: PanelIsolation | null, expected: PanelIsolation): boolean {
  return (
    actual !== null &&
    Object.keys(expected).every((key) => {
      const field = key as keyof PanelIsolation;
      return actual[field] === expected[field];
    })
  );
}

async function panelIsolation(page: Page): Promise<PanelIsolation> {
  return page.evaluate(() => {
    const center = document.getElementById("compact-explorer-center-surface");
    const agentList = document.getElementById("agent-list-gesture-host");
    const explorer = document.getElementById("file-explorer-gesture-host");
    if (!center || !agentList || !explorer) throw new Error("Panel isolation host missing");
    return {
      centerInert: center.hasAttribute("inert"),
      centerAriaHidden: center.getAttribute("aria-hidden"),
      agentListInert: agentList.hasAttribute("inert"),
      agentListAriaHidden: agentList.getAttribute("aria-hidden"),
      explorerInert: explorer.hasAttribute("inert"),
      explorerAriaHidden: explorer.getAttribute("aria-hidden"),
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

async function inventorySortNodes(page: Page): Promise<SortNode[]> {
  return page.locator('[data-testid="files-sort-trigger"]').evaluateAll((nodes) =>
    nodes.map((node, index) => {
      const rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return {
        index,
        ariaLabel: node.getAttribute("aria-label"),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        inCompactContent: node.closest('[data-testid="explorer-content-area"]') !== null,
        hit: hit === node || node.contains(hit),
        hitTestId: hit?.getAttribute("data-testid") ?? null,
      };
    }),
  );
}

async function tabStop(
  page: Page,
  step: number,
  underlayIndex: number,
  compactIndex: number,
): Promise<TabStop> {
  return page.evaluate(
    ({ step: tabIndex, underlayIndex: coveredIndex, compactIndex: overlayIndex }) => {
      const active = document.activeElement;
      const sorts = Array.from(document.querySelectorAll('[data-testid="files-sort-trigger"]'));
      const rect = active?.getBoundingClientRect() ?? null;
      const hit = rect
        ? document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        : null;
      return {
        step: tabIndex,
        tag: active?.tagName.toLowerCase() ?? null,
        testId: active?.getAttribute("data-testid") ?? null,
        ariaLabel: active?.getAttribute("aria-label") ?? null,
        underlaySort: active === sorts[coveredIndex],
        compactSort: active === sorts[overlayIndex],
        coveredCenter: active?.closest("#compact-explorer-center-surface") !== null,
        inactiveSibling: active?.closest("#agent-list-gesture-host") !== null,
        rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        hit: rect ? hit === active || active?.contains(hit) === true : null,
        hitTestId: hit?.getAttribute("data-testid") ?? null,
      };
    },
    { step, underlayIndex, compactIndex },
  );
}

async function captureCell(input: {
  page: Page;
  testInfo: TestInfo;
  theme: "light" | "dark";
  route: string;
  underlayIndex: number;
  compactIndex: number;
}): Promise<FocusCell> {
  const { page, testInfo, theme, route, underlayIndex, compactIndex } = input;
  await page.emulateMedia({ colorScheme: theme });
  await expect(page).toHaveURL(route);
  const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
  const compactSort = page
    .getByTestId("explorer-content-area")
    .filter({ visible: true })
    .first()
    .getByTestId("files-sort-trigger")
    .filter({ visible: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(compactSort).toHaveCount(1);
  await expect(compactSort).toBeVisible();
  await page.mouse.move(10, 830);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const tabPath: TabStop[] = [];
  let sortBefore: string | null = null;
  let sortAfterEnter: string | null = null;
  let sortAfterSpace: string | null = null;
  let compactSortHit: boolean | null = null;
  let screenshot: { path: string; sha256: string } | null = null;
  for (let step = 1; step <= 40; step += 1) {
    await page.keyboard.press("Tab");
    const stop = await tabStop(page, step, underlayIndex, compactIndex);
    tabPath.push(stop);
    if (stop.compactSort && sortBefore === null) {
      compactSortHit = stop.hit;
      sortBefore = await compactSort.getAttribute("aria-label");
      const filename = testInfo.outputPath(`covered-underlay-${theme}.png`);
      const image = await page.screenshot({ path: filename });
      await testInfo.attach(path.basename(filename), { body: image, contentType: "image/png" });
      screenshot = { path: filename, sha256: createHash("sha256").update(image).digest("hex") };
      await page.keyboard.press("Enter");
      sortAfterEnter = await compactSort.getAttribute("aria-label");
      await page.keyboard.press("Space");
      sortAfterSpace = await compactSort.getAttribute("aria-label");
    }
  }
  if (!screenshot) throw new Error(`Compact Sort was not reached by Tab in ${theme}`);
  return {
    theme,
    route: page.url(),
    overlayExpanded: await toggle.getAttribute("aria-expanded"),
    compactSortVisible: await compactSort.isVisible(),
    unavailableCount: await page.getByText("Workspace unavailable", { exact: true }).count(),
    tabPath,
    compactSortFocused: tabPath.some((stop) => stop.compactSort),
    compactSortHit,
    sortBefore,
    sortAfterEnter,
    sortAfterSpace,
    isolation: await panelIsolation(page),
    screenshot,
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

interface BoundaryState {
  route: string | null;
  sortNodes: SortNode[];
  cells: FocusCell[];
  entryFocusOnClose: boolean;
  openerFocusedBeforeOpen: boolean;
  openerSameNodeAfterClose: boolean;
  openerRestored: boolean;
  activeImmediatelyAfterClose: string | null;
  activeNextFrameAfterClose: string | null;
  underlayRetained: boolean;
  underlayFocusableAfterClose: boolean;
  closedIsolation: PanelIsolation | null;
  darkOriginalDisconnected: boolean;
  darkReplacementRestored: boolean;
  darkUnderlayRetainedAfterClose: boolean;
  darkClosedIsolation: PanelIsolation | null;
  lifecycle: NodeLifecycle[];
}

interface NodeLifecycle {
  stage: string;
  route: string;
  workspaceId: string;
  openerConnected: boolean;
  openerMatchesVisible: boolean;
  visibleOpenerCount: number;
  openerInertAncestorId: string | null;
  openerMatchesAnyToggle: boolean;
  toggleNodes: {
    sameAsOpener: boolean;
    visible: boolean;
    inertAncestorId: string | null;
    hit: boolean;
    ariaExpanded: string | null;
  }[];
  centerConnected: boolean;
  centerMatchesCurrent: boolean;
  underlayConnected: boolean;
  underlayMatchesFirstSort: boolean;
  sortNodeCount: number;
  activeTestId: string | null;
  centerInert: boolean;
  agentListInert: boolean;
  explorerInert: boolean;
  explorerPresented: boolean;
  prefersDark: boolean;
}

async function observeLifecycle(input: {
  page: Page;
  stage: string;
  workspaceId: string;
  opener: ElementHandle;
  underlay: ElementHandle;
  center: ElementHandle;
}): Promise<NodeLifecycle> {
  const { page, stage, workspaceId, opener, underlay, center } = input;
  const currentOpener = await page
    .getByTestId("workspace-explorer-toggle")
    .filter({ visible: true })
    .first()
    .elementHandle();
  const currentUnderlay = await page.getByTestId("files-sort-trigger").first().elementHandle();
  const currentCenter = await page.locator("#compact-explorer-center-surface").elementHandle();
  const openerDom = await opener.evaluate((node) => ({
    inertAncestorId: node instanceof Element ? (node.closest("[inert]")?.id ?? null) : null,
    matches: Array.from(document.querySelectorAll('[data-testid="workspace-explorer-toggle"]')).map(
      (candidate) => ({
        sameAsOpener: candidate === node,
        visible: candidate.getClientRects().length > 0,
        inertAncestorId: candidate.closest("[inert]")?.id ?? null,
        hit: (() => {
          const rect = candidate.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return hit === candidate || candidate.contains(hit);
        })(),
        ariaExpanded: candidate.getAttribute("aria-expanded"),
      }),
    ),
  }));
  return {
    stage,
    route: page.url(),
    workspaceId,
    openerConnected: await opener.evaluate((node) => node.isConnected),
    openerMatchesVisible: await opener.evaluate((node, current) => node === current, currentOpener),
    visibleOpenerCount: await page
      .getByTestId("workspace-explorer-toggle")
      .filter({ visible: true })
      .count(),
    openerInertAncestorId: openerDom.inertAncestorId,
    openerMatchesAnyToggle: openerDom.matches.some((candidate) => candidate.sameAsOpener),
    toggleNodes: openerDom.matches,
    centerConnected: await center.evaluate((node) => node.isConnected),
    centerMatchesCurrent: await center.evaluate((node, current) => node === current, currentCenter),
    underlayConnected: await underlay.evaluate((node) => node.isConnected),
    underlayMatchesFirstSort: await underlay.evaluate(
      (node, current) => node === current,
      currentUnderlay,
    ),
    sortNodeCount: await page.getByTestId("files-sort-trigger").count(),
    activeTestId: await page.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? null,
    ),
    centerInert: await page.evaluate(
      () =>
        document.getElementById("compact-explorer-center-surface")?.hasAttribute("inert") ?? false,
    ),
    agentListInert: await page.evaluate(
      () => document.getElementById("agent-list-gesture-host")?.hasAttribute("inert") ?? false,
    ),
    explorerInert: await page.evaluate(
      () => document.getElementById("file-explorer-gesture-host")?.hasAttribute("inert") ?? false,
    ),
    explorerPresented: await page.evaluate(() => {
      const content = document.getElementById("file-explorer-gesture-host")?.firstElementChild;
      return content ? getComputedStyle(content).display !== "none" : false;
    }),
    prefersDark: await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches),
  };
}

async function exerciseBoundary(
  page: Page,
  testInfo: TestInfo,
  workspace: SeededWorkspace,
  state: BoundaryState,
): Promise<void> {
  expect(Number(getE2EDaemonPort())).not.toBe(6767);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);
  state.route = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page).toHaveURL(state.route);
  const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const opener = await toggle.elementHandle();
  if (!opener) throw new Error("Workspace explorer opener missing");
  const underlay = await page.getByTestId("files-sort-trigger").first().elementHandle();
  if (!underlay) throw new Error("Covered workspace Sort handle missing before opening");
  const center = await page.locator("#compact-explorer-center-surface").elementHandle();
  if (!center) throw new Error("Center gesture host missing before opening");
  await toggle.focus();
  await expect(toggle).toBeFocused();
  state.openerFocusedBeforeOpen = true;
  const observe = (stage: string) =>
    observeLifecycle({ page, stage, workspaceId: workspace.workspaceId, opener, underlay, center });
  state.lifecycle.push(await observe("beforeOpen"));
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const explorerClose = page.getByTestId("explorer-close").filter({ visible: true }).first();
  await expect(explorerClose).toBeFocused();
  state.entryFocusOnClose = true;
  state.lifecycle.push(await observe("afterOpen"));
  const filesTab = page.getByTestId("explorer-tab-files").filter({ visible: true }).first();
  await expect(filesTab).toBeVisible();
  await filesTab.click();
  state.lifecycle.push(await observe("afterFilesTab"));
  state.sortNodes = await inventorySortNodes(page);
  expect(state.sortNodes).toHaveLength(2);
  const underlayIndex = state.sortNodes.findIndex((node) => !node.inCompactContent);
  const compactIndex = state.sortNodes.findIndex((node) => node.inCompactContent);
  expect(underlayIndex).toBeGreaterThanOrEqual(0);
  expect(compactIndex).toBeGreaterThanOrEqual(0);
  state.cells.push(
    await captureCell({
      page,
      testInfo,
      theme: "light",
      route: state.route,
      underlayIndex,
      compactIndex,
    }),
  );
  state.lifecycle.push(await observe("afterLightCell"));
  state.lifecycle.push(await observe("beforeLightClose"));
  await explorerClose.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  state.lifecycle.push(await observe("afterLightClose"));
  state.activeImmediatelyAfterClose = await page.evaluate(
    () =>
      document.activeElement?.getAttribute("data-testid") ??
      document.activeElement?.tagName ??
      null,
  );
  state.closedIsolation = await panelIsolation(page);
  const currentOpener = await toggle.elementHandle();
  state.openerSameNodeAfterClose = await opener.evaluate(
    (node, current) => node.isConnected && node === current,
    currentOpener,
  );
  for (let frame = 1; frame <= 3; frame += 1) {
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    state.lifecycle.push(await observe(`afterLightCloseFrame${frame}`));
  }
  state.activeNextFrameAfterClose = state.lifecycle.at(-1)?.activeTestId ?? null;
  await expect(toggle).toBeFocused();
  state.openerRestored = true;
  const currentUnderlay = await page
    .getByTestId("files-sort-trigger")
    .nth(underlayIndex)
    .elementHandle();
  state.underlayRetained = await underlay.evaluate(
    (node, current) => node.isConnected && node === current,
    currentUnderlay,
  );
  state.underlayFocusableAfterClose = await underlay.evaluate((node) => {
    if (!(node instanceof HTMLElement)) return false;
    node.focus();
    return document.activeElement === node;
  });

  // Open again from the current workspace toggle. The OS theme flip intentionally
  // remounts visual leaves, so this cycle exercises semantic replacement return.
  await toggle.focus();
  const darkOpener = await toggle.elementHandle();
  const darkUnderlayBeforeOpen = await page
    .getByTestId("files-sort-trigger")
    .first()
    .elementHandle();
  if (!darkOpener || !darkUnderlayBeforeOpen) throw new Error("Dark cycle opener missing");
  const observeDark = (stage: string) =>
    observeLifecycle({
      page,
      stage,
      workspaceId: workspace.workspaceId,
      opener: darkOpener,
      underlay: darkUnderlayBeforeOpen,
      center,
    });
  state.lifecycle.push(await observeDark("beforeDarkOpen"));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(explorerClose).toBeFocused();
  await filesTab.click();
  state.lifecycle.push(await observeDark("beforeDarkMedia"));
  await page.emulateMedia({ colorScheme: "dark" });
  state.lifecycle.push(await observeDark("afterDarkMediaBeforeKeys"));
  const darkSortNodes = await inventorySortNodes(page);
  expect(darkSortNodes).toHaveLength(2);
  const darkUnderlayIndex = darkSortNodes.findIndex((node) => !node.inCompactContent);
  const darkCompactIndex = darkSortNodes.findIndex((node) => node.inCompactContent);
  expect(darkUnderlayIndex).toBeGreaterThanOrEqual(0);
  expect(darkCompactIndex).toBeGreaterThanOrEqual(0);
  state.cells.push(
    await captureCell({
      page,
      testInfo,
      theme: "dark",
      route: state.route,
      underlayIndex: darkUnderlayIndex,
      compactIndex: darkCompactIndex,
    }),
  );
  state.lifecycle.push(await observeDark("afterDarkCell"));
  const darkUnderlayBeforeClose = await page
    .getByTestId("files-sort-trigger")
    .nth(darkUnderlayIndex)
    .elementHandle();
  if (!darkUnderlayBeforeClose) throw new Error("Dark covered Sort missing before close");
  state.lifecycle.push(await observeDark("beforeDarkClose"));
  await explorerClose.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  state.lifecycle.push(await observeDark("afterDarkClose"));
  await expect(toggle).toBeFocused();
  state.darkOriginalDisconnected = !(await darkOpener.evaluate((node) => node.isConnected));
  state.darkReplacementRestored = await toggle.evaluate((node) => document.activeElement === node);
  const darkUnderlayAfterClose = await page
    .getByTestId("files-sort-trigger")
    .nth(darkUnderlayIndex)
    .elementHandle();
  state.darkUnderlayRetainedAfterClose = await darkUnderlayBeforeClose.evaluate(
    (node, current) => node.isConnected && node === current,
    darkUnderlayAfterClose,
  );
  state.darkClosedIsolation = await panelIsolation(page);
}

function cellGreen(cell: FocusCell): boolean {
  return (
    cell.compactSortFocused &&
    cell.compactSortHit === true &&
    cell.sortAfterEnter === NEXT_SORT[cell.sortBefore ?? ""] &&
    cell.sortAfterSpace === NEXT_SORT[cell.sortAfterEnter ?? ""] &&
    sameIsolation(cell.isolation, OPEN_ISOLATION) &&
    cell.tabPath.every((stop) => !stop.coveredCenter && !stop.inactiveSibling)
  );
}

function boundaryComplete(input: {
  state: BoundaryState;
  cleanup: Awaited<ReturnType<typeof cleanupFixture>>;
  defaultPortAccesses: string[];
  failure: unknown;
}): boolean {
  const { state, cleanup, defaultPortAccesses, failure } = input;
  return (
    failure === null &&
    state.cells.length === 2 &&
    state.entryFocusOnClose &&
    state.openerFocusedBeforeOpen &&
    state.openerSameNodeAfterClose &&
    state.openerRestored &&
    state.underlayRetained &&
    state.underlayFocusableAfterClose &&
    sameIsolation(state.closedIsolation, CLOSED_ISOLATION) &&
    state.darkOriginalDisconnected &&
    state.darkReplacementRestored &&
    state.darkUnderlayRetainedAfterClose &&
    sameIsolation(state.darkClosedIsolation, CLOSED_ISOLATION) &&
    cleanup.errors.length === 0 &&
    cleanup.projectPresent === false &&
    cleanup.workspacePresent === false &&
    cleanup.repoPresent === false &&
    defaultPortAccesses.length === 0
  );
}

async function writeManifest(input: {
  state: BoundaryState;
  defaultPortAccesses: string[];
  cleanup: Awaited<ReturnType<typeof cleanupFixture>>;
  failure: unknown;
  testInfo: TestInfo;
}): Promise<void> {
  const { state, defaultPortAccesses, cleanup, failure, testInfo } = input;
  const root = path.resolve(__dirname, "../..");
  const receipt = testInfo.outputPath("covered-underlay-focus-manifest.json");
  const manifest = {
    diagnosticComplete: boundaryComplete(input),
    greenVerified: state.cells.length === 2 && state.cells.every(cellGreen),
    openActions: { light: "focused toggle + Enter", dark: "pointer click" },
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    hashes: {
      spec: await sha256(path.join(root, SPEC_PATH)),
      workspace: await sha256(path.join(root, WORKSPACE_PATH)),
      compact: await sha256(path.join(root, COMPACT_PATH)),
      sort: await sha256(path.join(root, SORT_PATH)),
      host: await sha256(path.join(root, HOST_PATH)),
      presentation: await sha256(path.join(root, PRESENTATION_PATH)),
      focus: await sha256(path.join(root, FOCUS_PATH)),
      nativeFocus: await sha256(path.join(root, NATIVE_FOCUS_PATH)),
      focusTypes: await sha256(path.join(root, FOCUS_TYPES_PATH)),
    },
    boundary: {
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      defaultPortAccesses,
    },
    ...state,
    close: {
      entryFocusOnClose: state.entryFocusOnClose,
      openerFocusedBeforeOpen: state.openerFocusedBeforeOpen,
      openerSameNodeAfterClose: state.openerSameNodeAfterClose,
      openerRestored: state.openerRestored,
      activeImmediatelyAfterClose: state.activeImmediatelyAfterClose,
      activeNextFrameAfterClose: state.activeNextFrameAfterClose,
      underlayRetained: state.underlayRetained,
      underlayFocusableAfterClose: state.underlayFocusableAfterClose,
      closedIsolation: state.closedIsolation,
      darkOriginalDisconnected: state.darkOriginalDisconnected,
      darkReplacementRestored: state.darkReplacementRestored,
      darkUnderlayRetainedAfterClose: state.darkUnderlayRetainedAfterClose,
      darkClosedIsolation: state.darkClosedIsolation,
    },
    cleanup,
    failure: failure === null ? null : String(failure),
  };
  await writeFile(receipt, `${JSON.stringify(manifest, null, 2)}\n`);
  await testInfo.attach("Covered underlay focus manifest", {
    path: receipt,
    contentType: "application/json",
  });
}

function assertGreen(state: BoundaryState): void {
  expect(state.cells).toHaveLength(2);
  for (const cell of state.cells) {
    expect(cell.route).toBe(state.route);
    expect(cell.overlayExpanded).toBe("true");
    expect(cell.compactSortVisible).toBe(true);
    expect(cell.unavailableCount).toBe(0);
    expect(cellGreen(cell)).toBe(true);
    expect(cell.isolation).toEqual(OPEN_ISOLATION);
  }
  expect(state.entryFocusOnClose).toBe(true);
  expect(state.openerFocusedBeforeOpen).toBe(true);
  expect(state.openerSameNodeAfterClose).toBe(true);
  expect(state.openerRestored).toBe(true);
  expect(state.underlayRetained).toBe(true);
  expect(state.underlayFocusableAfterClose).toBe(true);
  expect(state.closedIsolation).toEqual(CLOSED_ISOLATION);
  expect(state.darkOriginalDisconnected).toBe(true);
  expect(state.darkReplacementRestored).toBe(true);
  expect(state.darkUnderlayRetainedAfterClose).toBe(true);
  expect(state.darkClosedIsolation).toEqual(CLOSED_ISOLATION);
}

test("compact Files overlay isolates covered panels and restores the workspace focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({
    repoPrefix: "covered-files-sort-",
    repo: { files: [{ path: "alpha.txt", content: "alpha\n" }] },
  });
  const defaultPortAccesses: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "6767") defaultPortAccesses.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).port === "6767") defaultPortAccesses.push(socket.url());
  });
  const state: BoundaryState = {
    route: null,
    sortNodes: [],
    cells: [],
    entryFocusOnClose: false,
    openerFocusedBeforeOpen: false,
    openerSameNodeAfterClose: false,
    openerRestored: false,
    activeImmediatelyAfterClose: null,
    activeNextFrameAfterClose: null,
    underlayRetained: false,
    underlayFocusableAfterClose: false,
    closedIsolation: null,
    darkOriginalDisconnected: false,
    darkReplacementRestored: false,
    darkUnderlayRetainedAfterClose: false,
    darkClosedIsolation: null,
    lifecycle: [],
  };
  let failure: unknown = null;
  try {
    await exerciseBoundary(page, testInfo, workspace, state);
  } catch (error) {
    failure = error;
  } finally {
    const cleanup = await cleanupFixture(workspace, testInfo);
    await writeManifest({ state, defaultPortAccesses, cleanup, failure, testInfo });
  }
  if (failure) throw failure;
  assertGreen(state);
});
