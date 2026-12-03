import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { assertFactoryCanStillWaitForMakerPermission } from "../support/helpers/factory-permission-readiness";
import {
  FACTORY_ASK_PERMISSION_SENTINEL,
  FACTORY_PLUGIN_ID,
  archiveFactoryForCleanup,
  enableFactoryAskPermission,
  launchCatalogSimpleApp,
  makerNeedsPermission,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  requireOk,
  snapshotFactory,
  taskByRole,
  waitForFactorySnapshot,
  type FactorySnapshot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";

const LIVE_TIMEOUT_MS = 45 * 60 * 1000;
const APP_SETTINGS_KEY = "@openkals:app-settings";
const VIEWPORTS = { wide: { width: 1280, height: 900 }, compact: { width: 390, height: 844 } };
type Theme = "light" | "dark";
type Viewport = "wide" | "compact";
type Mode = "normal" | "grayscale" | "high-text";
type FactoryClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type SeededWorkspace = Awaited<ReturnType<typeof seedWorkspace>>;
type PreviousConfig = Awaited<ReturnType<FactoryClient["getDaemonConfig"]>>;
interface FactoryRef {
  cwd: string;
  workspaceId: string;
  factoryId: string;
}

interface FloorAudit {
  order: string[];
  header: {
    badgeTextClientWidth: number;
    badgeTextScrollWidth: number;
    badgeTextClientHeight: number;
    badgeTextScrollHeight: number;
    badgeInsideHeader: boolean;
    providerInsideHeader: boolean;
    providerVisible: boolean;
    controlsInsideHeader: boolean;
    controlsVisible: boolean;
    topRowNonoverlap: boolean;
    statusBelowTopRow: boolean;
    bodyBelowHeader: boolean;
  };
  status: {
    label: string;
    accessibleLabel: string | null;
    text: string;
    dot: string;
    border: string;
    background: string;
    textContrast: number;
    dotContrast: number;
    borderContrast: number;
    grayscaleTextContrast: number;
  };
  reason: { text: string; color: string; contrast: number; grayscaleContrast: number };
  viewport: {
    width: number;
    height: number;
    scrollWidth: number;
    offscreenActions: string[];
    filter: string;
    reducedMotion: boolean;
    storedTheme: string | null;
    storedFontSize: number | null;
  };
  accent: { lemon: number; tangerine: number };
}

interface Capture {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
  theme: Theme;
  viewport: Viewport;
  mode: Mode;
  audit: FloorAudit;
  stationCloseups?: Array<{ name: string; path: string; bytes: number; sha256: string }>;
}

interface PermissionManifest {
  schemaVersion: number;
  completed: boolean;
  failure: ReturnType<typeof safeFailure> | null;
  retainedRoot: string;
  daemonHome: string | null;
  daemonPort: number;
  sources: {
    host: ReturnType<typeof sourceRevision>;
    plugin: ReturnType<typeof sourceRevision>;
    testSha256: string;
  };
  captures: Capture[];
  agentCard: null | { path: string; bytes: number; sha256: string };
  attentionNavigation: null | {
    agentId: string;
    path: string;
    bytes: number;
    sha256: string;
  };
  captureCompletedBeforeDeny: boolean;
  permissionCardPendingBeforeDeny: boolean;
  publicPendingCountBeforeDeny: number;
  deniedRequestId: string | null;
  specificDenyEventObserved: boolean;
  deniedRequestNoLongerPending: boolean;
  specificCardDismissed: boolean;
  publicTransitions: Array<ReturnType<typeof publicTransition>>;
  projectInventory: {
    baselineIds: string[] | null;
    newIds: string[] | null;
    finalIds: string[] | null;
  };
  cleanup: {
    archiveConfirmed: boolean;
    retainedForRecovery: boolean;
    factoryProjectRemoved: boolean;
    sentinelRemoved: boolean;
    pluginRemoved: boolean;
    configRestored: boolean;
    seedWorkspaceCleaned: boolean;
    noOwnedProjectsRemain: boolean;
    clientClosed: boolean;
    errors: Array<{ stage: string; failure: ReturnType<typeof safeFailure> }>;
  };
}

function hash(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sourceRevision(root: string) {
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      timeout: 5_000,
    }).trim(),
    status: execFileSync("git", ["status", "--short"], {
      cwd: root,
      encoding: "utf8",
      timeout: 5_000,
    })
      .split("\n")
      .filter(Boolean),
  };
}

function safeFailure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  let category = "other";
  if (/quota|credit|balance|usage exceeded/i.test(message)) category = "quota";
  else if (/auth|forbidden|unauthoriz|access denied|403/i.test(message)) category = "auth";
  else if (/timeout|timed out/i.test(message)) category = "timeout";
  return { category };
}

function publicTransition(event: string, snapshot: FactorySnapshot) {
  const maker = taskByRole(snapshot, "implementation");
  const checker = taskByRole(snapshot, "checking");
  return {
    event,
    revision: snapshot.revision,
    status: snapshot.status,
    decision: snapshot.pendingDecision?.id ?? null,
    hasError: snapshot.error != null,
    maker: {
      status: maker?.status ?? null,
      activity: maker?.agentActivity ?? null,
      attentionReason: maker?.attentionReason ?? null,
      provider: maker?.provider ?? null,
      hasAgent: Boolean(maker?.agentId),
    },
    checkerStatus: checker?.status ?? null,
  };
}

function expectAmber(value: string): void {
  const channels =
    value
      .match(/\d+(?:\.\d+)?/g)
      ?.slice(0, 3)
      .map(Number) ?? [];
  expect(channels, `Expected RGB status color, got ${value}`).toHaveLength(3);
  const [red = 0, green = 0, blue = 0] = channels;
  expect(Math.max(...channels) - Math.min(...channels)).toBeGreaterThan(20);
  expect(red).toBeGreaterThan(green);
  expect(green).toBeGreaterThan(blue);
  expect(green / red).toBeGreaterThan(0.6);
}

async function setAppearance(
  page: Page,
  workspaceId: string,
  theme: Theme,
  viewport: Viewport,
  mode: Mode,
) {
  const size = VIEWPORTS[viewport];
  // Keep route entry consistent, then test the compact rendering of that same Floor.
  await page.setViewportSize(VIEWPORTS.wide);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.evaluate(
    ({ key, selectedTheme, fontSize }) => {
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(
        key,
        JSON.stringify({ ...settings, theme: selectedTheme, uiBaseFontSize: fontSize }),
      );
    },
    { key: APP_SETTINGS_KEY, selectedTheme: theme, fontSize: mode === "high-text" ? 21 : 14 },
  );
  await openWorkspaceFactoryFloor(page, workspaceId);
  await page.setViewportSize(size);
  await expect(page.getByTestId("factory-term-status-needs-permission")).toBeVisible({
    timeout: 60_000,
  });
}

async function auditFloor(page: Page): Promise<FloorAudit> {
  const colorBudget = await auditQuietFactoryColorBudget(page);
  const visual = await page.evaluate((key) => {
    const visible = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden"
      );
    };
    const surface = (element: HTMLElement) => {
      for (let current: HTMLElement | null = element; current; current = current.parentElement) {
        const color = getComputedStyle(current).backgroundColor;
        if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const channels = (color: string) =>
      color
        .match(/\d+(?:\.\d+)?/g)
        ?.slice(0, 3)
        .map(Number) ?? [0, 0, 0];
    const luminance = (color: string) => {
      const [red = 0, green = 0, blue = 0] = channels(color).map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return red * 0.2126 + green * 0.7152 + blue * 0.0722;
    };
    const contrast = (first: string, second: string) => {
      const a = luminance(first);
      const b = luminance(second);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const grayscale = (color: string) => {
      const [red = 0, green = 0, blue = 0] = channels(color);
      const gray = red * 0.2126 + green * 0.7152 + blue * 0.0722;
      return `rgb(${gray}, ${gray}, ${gray})`;
    };
    const badge = document.querySelector<HTMLElement>(
      '[data-testid="factory-term-status-needs-permission"]',
    );
    const reason = [...document.querySelectorAll<HTMLElement>("*")].find(
      (element) =>
        element.children.length === 0 &&
        element.innerText?.trim() === "Needs permission" &&
        visible(element),
    );
    if (!badge || !visible(badge) || !reason)
      throw new Error("Permission badge or reason is missing");
    const badgeText = badge.lastElementChild as HTMLElement;
    const badgeDot = badge.firstElementChild as HTMLElement;
    const header = badge.closest<HTMLElement>('[data-testid^="factory-term-header-"]');
    const provider = header?.querySelector<HTMLElement>('[data-testid^="factory-term-provider-"]');
    const body = header?.nextElementSibling as HTMLElement | null;
    if (!header || !provider || !body) throw new Error("Maker station header is incomplete");
    const headerRect = header.getBoundingClientRect();
    const insideHeader = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.left >= headerRect.left - 1 &&
        rect.right <= headerRect.right + 1 &&
        rect.top >= headerRect.top - 1 &&
        rect.bottom <= headerRect.bottom + 1
      );
    };
    const controls = [...header.querySelectorAll<HTMLElement>('button, [role="button"]')];
    const providerRect = provider.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();
    const controlRects = controls.map((control) => control.getBoundingClientRect());
    const overlaps = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const topRowRects = [providerRect, ...controlRects];
    const background = surface(badge);
    const reasonBackground = surface(reason.parentElement ?? reason);
    const text = getComputedStyle(badgeText).color;
    const dot = getComputedStyle(badgeDot).backgroundColor;
    const border = getComputedStyle(badge).borderTopColor;
    const reasonColor = getComputedStyle(reason).color;
    const floor = badge.closest<HTMLElement>(
      '[data-testid="factory-watch-scroll"], [data-testid="factory-watch-cards-scroll"]',
    );
    if (!floor) throw new Error("Permission badge is outside the real Watch surface");
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    return {
      order: [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid^="factory-stage-"], [data-testid^="factory-watch-job-"], [data-testid^="factory-term-status-"]',
        ),
      ]
        .filter(visible)
        .map((element) => element.dataset.testid ?? ""),
      header: {
        badgeTextClientWidth: badgeText.clientWidth,
        badgeTextScrollWidth: badgeText.scrollWidth,
        badgeTextClientHeight: badgeText.clientHeight,
        badgeTextScrollHeight: badgeText.scrollHeight,
        badgeInsideHeader: insideHeader(badge),
        providerInsideHeader: insideHeader(provider),
        providerVisible: visible(provider),
        controlsInsideHeader: controls.length >= 2 && controls.every(insideHeader),
        controlsVisible: controls.length >= 2 && controls.every(visible),
        topRowNonoverlap: topRowRects.every((rect, index) =>
          topRowRects.slice(index + 1).every((other) => !overlaps(rect, other)),
        ),
        statusBelowTopRow:
          badgeRect.top >=
          Math.max(providerRect.bottom, ...controlRects.map((rect) => rect.bottom)) - 1,
        bodyBelowHeader: body.getBoundingClientRect().top >= headerRect.bottom - 1,
      },
      status: {
        label: badgeText.innerText.trim(),
        accessibleLabel: badge.getAttribute("aria-label"),
        text,
        dot,
        border,
        background,
        textContrast: contrast(text, background),
        dotContrast: contrast(dot, background),
        borderContrast: contrast(border, background),
        grayscaleTextContrast: contrast(grayscale(text), grayscale(background)),
      },
      reason: {
        text: reason.innerText.trim(),
        color: reasonColor,
        contrast: contrast(reasonColor, reasonBackground),
        grayscaleContrast: contrast(grayscale(reasonColor), grayscale(reasonBackground)),
      },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        offscreenActions: [
          ...floor.querySelectorAll<HTMLElement>('button, [role="button"], a[href]'),
        ]
          .filter(visible)
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.left < -1 || rect.right > window.innerWidth + 1;
          })
          .map((element) => element.getAttribute("aria-label") ?? element.innerText.trim()),
        filter: getComputedStyle(document.documentElement).filter,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        storedTheme: typeof settings.theme === "string" ? settings.theme : null,
        storedFontSize:
          typeof settings.uiBaseFontSize === "number" ? settings.uiBaseFontSize : null,
      },
    };
  }, APP_SETTINGS_KEY);
  return {
    ...visual,
    accent: { lemon: colorBudget.lemon.length, tangerine: colorBudget.tangerine.length },
  };
}

function expectPermissionFloor(audit: FloorAudit, theme: Theme, viewport: Viewport, mode: Mode) {
  expect(audit.order).toContain("factory-term-status-needs-permission");
  expect(audit.order).not.toContain("factory-term-status-working");
  expect(audit.status).toMatchObject({
    label: "NEEDS PERMISSION",
    accessibleLabel: "Status needs permission",
  });
  expect(audit.header.badgeTextClientWidth).toBeGreaterThan(0);
  expect(audit.header.badgeTextClientHeight).toBeGreaterThan(0);
  expect(audit.header.badgeTextScrollWidth).toBeLessThanOrEqual(
    audit.header.badgeTextClientWidth + 1,
  );
  expect(audit.header.badgeTextScrollHeight).toBeLessThanOrEqual(
    audit.header.badgeTextClientHeight + 1,
  );
  expect(audit.header).toMatchObject({
    badgeInsideHeader: true,
    providerInsideHeader: true,
    providerVisible: true,
    controlsInsideHeader: true,
    controlsVisible: true,
    topRowNonoverlap: true,
    statusBelowTopRow: true,
    bodyBelowHeader: true,
  });
  expect(audit.status.dot).toBe(audit.status.text);
  expect(audit.status.border).toBe(audit.status.text);
  expectAmber(audit.status.text);
  expect(audit.status.textContrast).toBeGreaterThanOrEqual(4.5);
  expect(audit.status.dotContrast).toBeGreaterThanOrEqual(3);
  expect(audit.status.borderContrast).toBeGreaterThanOrEqual(3);
  expect(audit.reason.text).toBe("Needs permission");
  expectAmber(audit.reason.color);
  expect(audit.reason.contrast).toBeGreaterThanOrEqual(4.5);
  if (mode === "grayscale") {
    expect(audit.status.grayscaleTextContrast).toBeGreaterThanOrEqual(4.5);
    expect(audit.reason.grayscaleContrast).toBeGreaterThanOrEqual(4.5);
  }
  expect(audit.viewport).toMatchObject({
    ...VIEWPORTS[viewport],
    reducedMotion: true,
    storedTheme: theme,
    storedFontSize: mode === "high-text" ? 21 : 14,
  });
  expect(audit.viewport.scrollWidth).toBeLessThanOrEqual(audit.viewport.width + 1);
  expect(audit.viewport.offscreenActions).toEqual([]);
  expect(audit.viewport.filter).toBe(mode === "grayscale" ? "grayscale(1)" : "none");
  expect(audit.accent.lemon).toBeLessThanOrEqual(1);
  expect(audit.accent.tangerine).toBeLessThanOrEqual(1);
}

async function captureFloor(
  page: Page,
  testInfo: TestInfo,
  workspaceId: string,
  theme: Theme,
  viewport: Viewport,
  mode: Mode,
): Promise<Capture> {
  await setAppearance(page, workspaceId, theme, viewport, mode);
  await expect(
    page.getByText("Waiting for your permission. Open the agent to review it."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Open agent", exact: true })).toBeVisible();
  await expect(page.getByTestId("factory-term-status-working")).toHaveCount(0);
  if (viewport === "compact") {
    await expect(page.getByText(/stations done.*Maker needs permission/)).toBeInViewport();
  }
  const name = `floor-needs-permission-${theme}-${viewport}-${mode}`;
  const styleTag =
    mode === "grayscale"
      ? await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" })
      : null;
  try {
    const audit = await auditFloor(page);
    expectPermissionFloor(audit, theme, viewport, mode);
    const screenshotPath = testInfo.outputPath(`${name}.png`);
    const bytes = await page.screenshot({ path: screenshotPath, fullPage: true });
    const capture: Capture = {
      name,
      path: screenshotPath,
      bytes: bytes.length,
      sha256: hash(bytes),
      theme,
      viewport,
      mode,
      audit,
    };
    if (viewport === "compact" && mode === "high-text") {
      const badge = page.getByTestId("factory-term-status-needs-permission");
      await badge.scrollIntoViewIfNeeded();
      await expect(badge).toBeInViewport();
      capture.stationCloseups = [];
      const headerName = `station-needs-permission-${theme}-compact-high-text-header`;
      const headerPath = testInfo.outputPath(`${headerName}.png`);
      const headerBytes = await page.screenshot({ path: headerPath });
      capture.stationCloseups.push({
        name: headerName,
        path: headerPath,
        bytes: headerBytes.length,
        sha256: hash(headerBytes),
      });
      const permissionReason = page.getByText(
        "Waiting for your permission. Open the agent to review it.",
      );
      await permissionReason.scrollIntoViewIfNeeded();
      await expect(permissionReason).toBeInViewport();
      const openAgent = page.getByRole("button", { name: "Open agent", exact: true });
      await openAgent.scrollIntoViewIfNeeded();
      await expect(openAgent).toBeInViewport();
      const actionName = `station-needs-permission-${theme}-compact-high-text-action`;
      const actionPath = testInfo.outputPath(`${actionName}.png`);
      const actionBytes = await page.screenshot({ path: actionPath });
      capture.stationCloseups.push({
        name: actionName,
        path: actionPath,
        bytes: actionBytes.length,
        sha256: hash(actionBytes),
      });
    }
    return capture;
  } finally {
    await styleTag?.evaluate((element) => element.parentNode?.removeChild(element));
  }
}

async function denyVisibleMakerPermission(
  page: Page,
  client: FactoryClient,
  factory: FactoryRef,
  makerAgentId: string,
  manifest: PermissionManifest,
  testInfo: TestInfo,
): Promise<void> {
  // The attention action already opened the exact Maker tab. Deny from that
  // visible card instead of routing back through Agent Factory and losing it.
  await expect(page.getByTestId(`workspace-tab-agent_${makerAgentId}`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const visibleQuestions = page
    .getByTestId("permission-request-question")
    .filter({ visible: true });
  await expect.poll(() => visibleQuestions.count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
  const card = visibleQuestions.first().locator("..");
  const cardHandle = await card.elementHandle();
  if (!cardHandle) throw new Error("The visible Maker permission card detached before Deny");
  const denyHandle = await cardHandle.$('[data-testid="permission-request-deny"]');
  if (!denyHandle || !(await denyHandle.isVisible())) {
    throw new Error("The selected Maker permission card has no visible Deny control");
  }
  const fetchedBefore = await client.fetchAgent({ agentId: makerAgentId });
  expect(fetchedBefore?.agent.id).toBe(makerAgentId);
  const pendingBefore = fetchedBefore?.agent.pendingPermissions ?? [];
  const pendingIdsBefore = new Set(pendingBefore.map((permission) => permission.id));
  expect(pendingIdsBefore.size).toBeGreaterThanOrEqual(1);
  manifest.publicPendingCountBeforeDeny = pendingBefore.length;
  manifest.permissionCardPendingBeforeDeny = true;
  const cardPath = testInfo.outputPath("factory-f08b-agent-pending-permission.png");
  const cardBytes = await page.screenshot({ path: cardPath, fullPage: true });
  manifest.agentCard = { path: cardPath, bytes: cardBytes.length, sha256: hash(cardBytes) };
  manifest.publicTransitions.push(
    publicTransition("agent_card_open", await snapshotFactory(client, factory)),
  );
  const matchingDenyIds = new Set<string>();
  const unsubscribeDeny = client.on((event) => {
    if (
      event.type === "agent_permission_resolved" &&
      event.agentId === makerAgentId &&
      pendingIdsBefore.has(event.requestId) &&
      event.resolution.behavior === "deny"
    ) {
      matchingDenyIds.add(event.requestId);
    }
  });
  try {
    await denyHandle.click();
    await expect.poll(() => matchingDenyIds.size, { timeout: 20_000 }).toBe(1);
    const deniedRequestId = [...matchingDenyIds][0];
    if (!deniedRequestId) throw new Error("No matching Maker denial was observed");
    manifest.deniedRequestId = deniedRequestId;
    manifest.specificDenyEventObserved = true;
    await expect
      .poll(
        async () => {
          const fetched = await client.fetchAgent({ agentId: makerAgentId });
          expect(fetched?.agent.id).toBe(makerAgentId);
          return fetched?.agent.pendingPermissions.some(
            (permission) => permission.id === deniedRequestId,
          );
        },
        { timeout: 20_000 },
      )
      .toBe(false);
    manifest.deniedRequestNoLongerPending = true;
    await cardHandle.waitForElementState("hidden", { timeout: 20_000 });
    manifest.specificCardDismissed = true;
    expect(matchingDenyIds.size).toBe(1);
  } finally {
    unsubscribeDeny();
  }
  manifest.publicTransitions.push(
    publicTransition("visible_card_denied", await snapshotFactory(client, factory)),
  );
}

async function verifyDirectAttentionNavigation(
  page: Page,
  client: FactoryClient,
  factory: FactoryRef,
  makerAgentId: string,
  testInfo: TestInfo,
): Promise<NonNullable<PermissionManifest["attentionNavigation"]>> {
  await page.setViewportSize(VIEWPORTS.wide);
  await openWorkspaceFactoryFloor(page, factory.workspaceId);
  const attentionFilter = page.getByTestId("factory-sidebar-filter-attention");
  await expect(attentionFilter).toBeVisible({ timeout: 30_000 });
  await attentionFilter.click();
  const attentionCard = page.getByTestId(
    `factory-attention-card-${encodeURIComponent(factory.cwd)}-${factory.factoryId}`,
  );
  await expect(attentionCard).toBeVisible({ timeout: 30_000 });
  const attentionSummary = (await client.invokePluginRpc(
    FACTORY_PLUGIN_ID,
    "factory.sidebar.summary",
    {},
  )) as {
    rows?: Array<{
      factoryId: string;
      name: string;
      attentionAgents?: Array<{ agentId: string; stationLabel: string }>;
    }>;
  };
  const attentionRow = attentionSummary.rows?.find((row) => row.factoryId === factory.factoryId);
  const agentTarget = attentionRow?.attentionAgents?.find(
    (agent) => agent.agentId === makerAgentId,
  );
  expect(agentTarget?.agentId).toBe(makerAgentId);
  if (!attentionRow || !agentTarget) throw new Error("The public summary lost the Maker target");
  const directAgentAction = attentionCard.getByRole("button", {
    name: `Open ${agentTarget.stationLabel} agent for ${attentionRow.name}`,
  });
  await expect(directAgentAction).toBeVisible({ timeout: 30_000 });
  await expect(attentionCard.getByRole("button", { name: /Open Agent Squad/ })).toHaveCount(0);
  await directAgentAction.click();
  await expect(page.getByTestId(`workspace-tab-agent_${makerAgentId}`)).toHaveAttribute(
    "aria-selected",
    "true",
    { timeout: 60_000 },
  );
  await expect(
    page.getByTestId("permission-request-question").filter({ visible: true }).first(),
  ).toBeVisible({ timeout: 60_000 });
  const attentionPath = testInfo.outputPath("factory-attention-direct-agent.png");
  const attentionBytes = await page.screenshot({ path: attentionPath, fullPage: true });
  return {
    agentId: makerAgentId,
    path: attentionPath,
    bytes: attentionBytes.length,
    sha256: hash(attentionBytes),
  };
}

async function pathAbsent(filename: string): Promise<boolean> {
  try {
    await access(filename);
    return false;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return true;
    throw error;
  }
}

async function restorePreviousConfig(client: FactoryClient, previousConfig: PreviousConfig) {
  const previousCodex = previousConfig.config.providers.codex;
  const hadCodex = Object.prototype.hasOwnProperty.call(previousConfig.config.providers, "codex");
  await client.patchDaemonConfig({
    pluginsEnabled: previousConfig.config.pluginsEnabled ?? false,
    ...(hadCodex && previousCodex
      ? { providers: { codex: previousCodex } }
      : { removeProviders: ["codex"] }),
  });
  const restored = (await client.getDaemonConfig()).config;
  expect(restored.pluginsEnabled ?? false).toBe(previousConfig.config.pluginsEnabled ?? false);
  expect(Object.prototype.hasOwnProperty.call(restored.providers, "codex")).toBe(hadCodex);
  if (hadCodex) expect(restored.providers.codex).toEqual(previousCodex);
}

interface FinalizeInput {
  manifest: PermissionManifest;
  testInfo: TestInfo;
  workspace: SeededWorkspace | null;
  client: FactoryClient | null;
  previousConfig: PreviousConfig | null;
  factory: FactoryRef | null;
  factoryProjectId: string | null;
  launchAttempted: boolean;
  primaryError: unknown;
}

async function retainForRecovery(input: FinalizeInput, reason: string): Promise<void> {
  const { manifest, testInfo, factory, factoryProjectId } = input;
  manifest.cleanup.retainedForRecovery = true;
  try {
    await writeFile(
      testInfo.outputPath("RECOVERY_REQUIRED.json"),
      `${JSON.stringify(
        {
          reason,
          daemonHome: manifest.daemonHome,
          daemonPort: manifest.daemonPort,
          factory,
          factoryProjectId,
          seedRepoPath: input.workspace?.repoPath ?? null,
          projectInventory: manifest.projectInventory,
        },
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    manifest.cleanup.errors.push({ stage: "recovery_marker", failure: safeFailure(error) });
  }
}

async function confirmArchiveOrRetain(input: FinalizeInput): Promise<void> {
  const { manifest, client, factory } = input;
  const { cleanup } = manifest;
  if (input.launchAttempted && !factory) {
    await retainForRecovery(
      input,
      "Factory launch did not return an identity; all fixture-owned state was retained.",
    );
    return;
  }
  if (factory && client) {
    try {
      const archived = await archiveFactoryForCleanup(client, factory);
      expect(archived.status).toBe("archived");
      cleanup.archiveConfirmed = true;
      manifest.publicTransitions.push(publicTransition("archived_cleanup", archived));
    } catch (error) {
      cleanup.errors.push({ stage: "factory_archive", failure: safeFailure(error) });
      await retainForRecovery(
        input,
        "Factory archive was not confirmed; fixture-owned state was retained.",
      );
    }
  }
}

async function cleanupAfterArchive(input: FinalizeInput): Promise<void> {
  const { manifest, client, workspace, previousConfig } = input;
  const { cleanup } = manifest;
  if (workspace) {
    try {
      await workspace.client.removeProject(workspace.projectId);
      const projects = (await workspace.client.listProjects()).projects;
      expect(projects.some((project) => project.projectId === workspace.projectId)).toBe(false);
      const workspaces = (await workspace.client.fetchWorkspaces()).entries;
      expect(workspaces.some((entry) => entry.projectId === workspace.projectId)).toBe(false);
    } catch (error) {
      cleanup.errors.push({ stage: "seed_project", failure: safeFailure(error) });
      await retainForRecovery(input, "Seed project removal was not confirmed; cleanup stopped.");
      return;
    }
  }
  const home = process.env.E2E_OPENKALS_HOME?.trim();
  if (home) {
    try {
      const sentinel = path.join(home, FACTORY_ASK_PERMISSION_SENTINEL);
      await rm(sentinel, { force: true });
      expect(await pathAbsent(sentinel)).toBe(true);
      cleanup.sentinelRemoved = true;
    } catch (error) {
      cleanup.errors.push({ stage: "permission_sentinel", failure: safeFailure(error) });
    }
  }
  if (client) {
    try {
      await client.removePlugin(FACTORY_PLUGIN_ID);
      cleanup.pluginRemoved = true;
    } catch (error) {
      cleanup.errors.push({ stage: "factory_plugin", failure: safeFailure(error) });
    }
  }
  if (client && previousConfig) {
    try {
      await restorePreviousConfig(client, previousConfig);
      cleanup.configRestored = true;
    } catch (error) {
      cleanup.errors.push({ stage: "daemon_config", failure: safeFailure(error) });
    }
  }
  if (workspace) {
    try {
      await workspace.cleanup();
      expect(await pathAbsent(workspace.repoPath)).toBe(true);
      cleanup.seedWorkspaceCleaned = true;
    } catch (error) {
      cleanup.errors.push({ stage: "seed_workspace", failure: safeFailure(error) });
    }
  }
  if (client && workspace) {
    try {
      const baseline = manifest.projectInventory.baselineIds;
      if (!baseline) throw new Error("Project baseline was not established before intake");
      const finalIds = (await client.listProjects()).projects.map((project) => project.projectId);
      manifest.projectInventory.finalIds = finalIds;
      expect(new Set(finalIds)).toEqual(
        new Set(baseline.filter((id) => id !== workspace.projectId)),
      );
      cleanup.noOwnedProjectsRemain = true;
    } catch (error) {
      cleanup.errors.push({ stage: "project_absence", failure: safeFailure(error) });
    }
  }
}

async function removeFactoryProjectOrRetain(input: FinalizeInput): Promise<void> {
  const { client, factoryProjectId, manifest } = input;
  if (!client || !factoryProjectId) {
    manifest.cleanup.errors.push({ stage: "factory_project_identity", failure: safeFailure(null) });
    await retainForRecovery(input, "Archived Factory project identity is unavailable.");
    return;
  }
  try {
    await client.removeProject(factoryProjectId);
    const projects = (await client.listProjects()).projects;
    expect(projects.some((project) => project.projectId === factoryProjectId)).toBe(false);
    const workspaces = (await client.fetchWorkspaces()).entries;
    expect(workspaces.some((entry) => entry.projectId === factoryProjectId)).toBe(false);
    manifest.cleanup.factoryProjectRemoved = true;
  } catch (error) {
    manifest.cleanup.errors.push({ stage: "factory_project", failure: safeFailure(error) });
    await retainForRecovery(
      input,
      "Factory project removal was not confirmed; remaining fixture-owned state was retained.",
    );
  }
}

async function recordProjectDelta(input: FinalizeInput): Promise<void> {
  const { client, manifest } = input;
  if (!client || !manifest.projectInventory.baselineIds) return;
  try {
    const baseline = new Set(manifest.projectInventory.baselineIds);
    manifest.projectInventory.newIds = (await client.listProjects()).projects
      .map((project) => project.projectId)
      .filter((id) => !baseline.has(id));
  } catch (error) {
    manifest.cleanup.errors.push({ stage: "project_inventory", failure: safeFailure(error) });
  }
}

async function confirmFactoryProjectIdentity(input: FinalizeInput): Promise<void> {
  const newIds = input.manifest.projectInventory.newIds;
  if (newIds && newIds.length === 1 && newIds[0] === input.factoryProjectId) return;
  input.manifest.cleanup.errors.push({
    stage: "factory_project_identity",
    failure: safeFailure(null),
  });
  await retainForRecovery(
    input,
    "Archived Factory project could not be uniquely matched to the pre-intake project baseline.",
  );
}

async function manifestIsComplete(input: FinalizeInput): Promise<boolean> {
  const { manifest, testInfo, primaryError } = input;
  const { cleanup } = manifest;
  return (
    primaryError === undefined &&
    manifest.attentionNavigation !== null &&
    manifest.captures.length === 12 &&
    manifest.captures.flatMap((capture) => capture.stationCloseups ?? []).length === 4 &&
    manifest.captureCompletedBeforeDeny &&
    manifest.permissionCardPendingBeforeDeny &&
    manifest.specificDenyEventObserved &&
    manifest.deniedRequestNoLongerPending &&
    manifest.specificCardDismissed &&
    cleanup.errors.length === 0 &&
    cleanup.archiveConfirmed &&
    cleanup.factoryProjectRemoved &&
    cleanup.seedWorkspaceCleaned &&
    cleanup.noOwnedProjectsRemain &&
    (await pathAbsent(testInfo.outputPath("RECOVERY_REQUIRED.json")))
  );
}

async function finalizePermissionRun(input: FinalizeInput): Promise<void> {
  const { manifest, testInfo, client, factory } = input;
  const { cleanup } = manifest;
  await recordProjectDelta(input);
  await confirmArchiveOrRetain(input);
  if (factory && cleanup.archiveConfirmed) {
    await confirmFactoryProjectIdentity(input);
    if (!cleanup.retainedForRecovery) await removeFactoryProjectOrRetain(input);
  }
  if (!cleanup.retainedForRecovery && (!input.launchAttempted || cleanup.archiveConfirmed)) {
    await cleanupAfterArchive(input);
  }
  if (client) {
    try {
      await client.close();
      cleanup.clientClosed = true;
    } catch (error) {
      cleanup.errors.push({ stage: "client", failure: safeFailure(error) });
    }
  }
  manifest.completed = await manifestIsComplete(input);
  await writeFile(
    testInfo.outputPath("permission-evidence-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

// This live spec owns its Factory project manually. The shared auto-fixture would remove a
// still-running project after an archive failure, destroying the retained recovery state.
const permissionTest = test.extend<{ projectOwnership: void }>({
  projectOwnership: async ({ e2eWorkerClient }, provide) => {
    void e2eWorkerClient;
    await provide();
  },
});

permissionTest.describe("Software Factory permission wait", () => {
  permissionTest.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  permissionTest(
    "Floor and real Maker permission card remain actionable across 12 views",
    async ({ page }, testInfo) => {
      const retainedRoot = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
      if (!retainedRoot || !path.isAbsolute(retainedRoot))
        throw new Error(
          "A unique absolute OPENKALS_E2E_TEMP_ROOT is required for retained evidence",
        );
      if (process.env.E2E_KEEP_OPENKALS_HOME !== "1")
        throw new Error("E2E_KEEP_OPENKALS_HOME=1 is required for archive-failure recovery");
      const daemonPort = Number(getE2EDaemonPort());
      expect(daemonPort).toBeGreaterThan(10_000);
      expect(daemonPort).not.toBe(6767);

      const pluginRoot = pairedFactoryPluginRoot();
      await access(path.join(pluginRoot, "openkals-plugin.json"));
      const hostRoot = path.resolve(__dirname, "../../../..");
      const manifest: PermissionManifest = {
        schemaVersion: 1,
        completed: false,
        failure: null as ReturnType<typeof safeFailure> | null,
        retainedRoot,
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        daemonPort,
        sources: {
          host: sourceRevision(hostRoot),
          plugin: sourceRevision(pluginRoot),
          testSha256: hash(await readFile(__filename)),
        },
        captures: [] as Capture[],
        agentCard: null as null | { path: string; bytes: number; sha256: string },
        attentionNavigation: null as PermissionManifest["attentionNavigation"],
        captureCompletedBeforeDeny: false,
        permissionCardPendingBeforeDeny: false,
        publicPendingCountBeforeDeny: 0,
        deniedRequestId: null,
        specificDenyEventObserved: false,
        deniedRequestNoLongerPending: false,
        specificCardDismissed: false,
        publicTransitions: [] as Array<ReturnType<typeof publicTransition>>,
        projectInventory: { baselineIds: null, newIds: null, finalIds: null },
        cleanup: {
          archiveConfirmed: false,
          retainedForRecovery: false,
          factoryProjectRemoved: false,
          sentinelRemoved: false,
          pluginRemoved: false,
          configRestored: false,
          seedWorkspaceCleaned: false,
          noOwnedProjectsRemain: false,
          clientClosed: false,
          errors: [] as Array<{ stage: string; failure: ReturnType<typeof safeFailure> }>,
        },
      };
      let workspace: SeededWorkspace | null = null;
      let client: FactoryClient | null = null;
      let previousConfig: PreviousConfig | null = null;
      let factory: FactoryRef | null = null;
      let factoryProjectId: string | null = null;
      let launchAttempted = false;
      let primaryError: unknown;

      try {
        workspace = await seedWorkspace({ repoPrefix: "factory-f08b-permission-" });
        client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
        manifest.projectInventory.baselineIds = (await client.listProjects()).projects.map(
          (project) => project.projectId,
        );
        expect(manifest.projectInventory.baselineIds).toContain(workspace.projectId);
        previousConfig = await client.getDaemonConfig();
        await client.patchDaemonConfig({
          pluginsEnabled: true,
          providers: { codex: { enabled: false } },
        });
        await client.installDirectoryPlugin(pluginRoot);
        await pinOpenCodeClaudeSlots(client);
        launchAttempted = true;
        const launched = await launchCatalogSimpleApp(client, {
          requestPrefix: `f08b-${workspace.workspaceId}`,
          parentDirectory: workspace.repoPath,
          name: "focus-list-permission",
          beforeApprove: enableFactoryAskPermission,
        });
        factory = {
          cwd: launched.cwd,
          workspaceId: launched.workspaceId,
          factoryId: launched.factoryId,
        };
        const listed = await client.fetchWorkspaces();
        factoryProjectId =
          listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
        expect(factoryProjectId).toMatch(/^\S+$/);

        const waiting = await waitForFactorySnapshot(
          client,
          factory,
          (snapshot) => {
            assertFactoryCanStillWaitForMakerPermission(snapshot);
            return makerNeedsPermission(snapshot);
          },
          20 * 60 * 1000,
          "OpenCode Maker did not wait for permission",
        );
        manifest.publicTransitions.push(publicTransition("permission_wait", waiting));
        const maker = taskByRole(waiting, "implementation");
        expect(maker).toMatchObject({
          agentActivity: "permission",
          attentionReason: "permission",
          agentId: expect.stringMatching(/\S+/),
          provider: expect.stringMatching(/^opencode\//),
        });
        expect(taskByRole(waiting, "checking")?.status).not.toBe("completed");
        const occupying = requireOk(
          (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {})) as {
            ok: boolean;
            message: string | null;
            occupying: Array<{ factoryId: string; occupiesSlot?: boolean }>;
          },
          "factory.settings.get",
        );
        expect(
          occupying.occupying.find((row) => row.factoryId === launched.factoryId)?.occupiesSlot,
        ).toBe(false);

        const makerAgentId = maker?.agentId;
        if (!makerAgentId) throw new Error("The Maker has no public agent ID");

        await gotoAppShell(page);
        for (const theme of ["light", "dark"] as const) {
          for (const viewport of ["wide", "compact"] as const) {
            for (const mode of ["normal", "grayscale", "high-text"] as const) {
              const capture = await captureFloor(
                page,
                testInfo,
                factory.workspaceId,
                theme,
                viewport,
                mode,
              );
              manifest.captures.push(capture);
              const afterCapture = await snapshotFactory(client, factory);
              manifest.publicTransitions.push(publicTransition(capture.name, afterCapture));
              assertFactoryCanStillWaitForMakerPermission(afterCapture);
              expect(makerNeedsPermission(afterCapture)).toBe(true);
            }
          }
        }
        expect(manifest.captures).toHaveLength(12);
        const order = manifest.captures[0]?.audit.order;
        expect(order?.length).toBeGreaterThan(0);
        for (const capture of manifest.captures) {
          expect(capture.audit.order, `${capture.name} changed Floor meaning or order`).toEqual(
            order,
          );
        }
        manifest.captureCompletedBeforeDeny = true;

        manifest.attentionNavigation = await verifyDirectAttentionNavigation(
          page,
          client,
          factory,
          makerAgentId,
          testInfo,
        );

        await denyVisibleMakerPermission(page, client, factory, makerAgentId, manifest, testInfo);
      } catch (error) {
        primaryError = error;
        manifest.failure = safeFailure(error);
      } finally {
        await finalizePermissionRun({
          manifest,
          testInfo,
          workspace,
          client,
          previousConfig,
          factory,
          factoryProjectId,
          launchAttempted,
          primaryError,
        });
      }
      if (primaryError !== undefined) throw primaryError;
      expect(manifest.cleanup.errors).toEqual([]);
      expect(manifest.completed).toBe(true);
    },
  );
});
