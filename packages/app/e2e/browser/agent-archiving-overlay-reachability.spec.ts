import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { fetchAgentArchivedAt, openSessions } from "../support/helpers/archive-tab";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { connectSeedClient } from "../support/helpers/seed-client";

const SOURCE_FILES = [
  "packages/app/e2e/browser/agent-archiving-overlay-reachability.spec.ts",
  "packages/app/src/panels/agent-panel.tsx",
  "packages/app/src/components/file-drop/file-drop-zone.tsx",
  "packages/app/src/hooks/use-archive-agent.ts",
  "packages/app/src/components/archive-agent-failure-alert.tsx",
  "packages/app/src/i18n/resources/en.ts",
  "packages/app/src/screens/workspace/workspace-screen.tsx",
  "packages/app/src/components/agent-list.tsx",
  "packages/app/src/styles/theme.ts",
  "packages/app/e2e/support/helpers/daemon-websocket-gate.ts",
] as const;

function hash(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function sourceBinding() {
  const root = path.resolve(process.cwd(), "../..");
  return {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        SOURCE_FILES.map(async (file) => [file, hash(await readFile(path.join(root, file)))]),
      ),
    ),
  };
}

function rgbaChannels(color: string): [number, number, number, number] {
  const values = color.match(/[\d.]+/g)?.map(Number) ?? [];
  return [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 1];
}

function contrast(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const [red, green, blue] = rgbaChannels(color);
    const linear = [red, green, blue].map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function inspectOverlay(page: Page) {
  const overlay = page.getByTestId("agent-archiving-overlay");
  await expect(overlay).toBeVisible({ timeout: 10_000 });
  const geometry = await overlay.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      paintedAtCenter: hit === element || element.contains(hit),
      background: getComputedStyle(element).backgroundColor,
    };
  });
  const title = await overlay
    .getByText("Archiving agent...")
    .evaluate((element) => getComputedStyle(element).color);
  const subtitle = await overlay
    .getByText("Please wait while we archive this agent.")
    .evaluate((element) => getComputedStyle(element).color);
  const [red, green, blue, alpha] = rgbaChannels(geometry.background);
  const composited = `rgb(${Math.round(red * alpha + 250 * (1 - alpha))}, ${Math.round(green * alpha + 253 * (1 - alpha))}, ${Math.round(blue * alpha + 247 * (1 - alpha))})`;
  return {
    visible: true,
    ...geometry,
    title,
    subtitle,
    compositedBackground: composited,
    titleContrast: contrast(title, composited),
    subtitleContrast: contrast(subtitle, composited),
  };
}

async function capture(page: Page, directory: string, name: string) {
  const bytes = await page.screenshot({ path: path.join(directory, name) });
  return { name, bytes: bytes.length, sha256: hash(bytes) };
}

async function activeElementEvidence(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName.toLowerCase() ?? null,
      role: active?.getAttribute("role") ?? null,
      testID: active?.getAttribute("data-testid") ?? null,
      ariaLabel: active?.getAttribute("aria-label") ?? null,
    };
  });
}

async function focusedActionPaint(button: ReturnType<Page["getByRole"]>) {
  return button.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      opacity: style.opacity,
      inViewport:
        rect.x >= 0 &&
        rect.y >= 0 &&
        rect.right <= window.innerWidth &&
        rect.bottom <= window.innerHeight,
    };
  });
}

async function inspectArchiveAccessibility(page: Page) {
  const overlay = page.getByTestId("agent-archiving-overlay");
  const semantics = await overlay.evaluate((element) => ({
    role: element.getAttribute("role"),
    ariaLive: element.getAttribute("aria-live"),
    ariaLabel: element.getAttribute("aria-label"),
  }));
  const unarchive = page.getByRole("button", { name: "Unarchive", exact: true });
  const unarchiveRoleCount = await unarchive.count();
  const unarchiveEnabled = unarchiveRoleCount > 0 ? await unarchive.first().isEnabled() : false;
  let focusedUnarchiveAtStep: number | null = null;
  const tabSteps = 60;
  for (let step = 1; step <= tabSteps; step += 1) {
    await page.keyboard.press("Tab");
    if (
      unarchiveRoleCount > 0 &&
      (await unarchive.first().evaluate((element) => element === document.activeElement))
    ) {
      focusedUnarchiveAtStep = step;
      break;
    }
  }
  return {
    ...semantics,
    namedStatusCount: await page.getByRole("status", { name: "Archiving agent..." }).count(),
    unarchiveRoleCount,
    unarchiveEnabled,
    focusedUnarchiveAtStep,
    tabSteps,
  };
}

async function seedIdleAgent(name: string) {
  const session = await seedMockAgentWorkspace({
    repoPrefix: `archive-overlay-${name}-`,
    title: `Archive overlay ${name}`,
  });
  try {
    await session.client.waitForAgentUpsert(
      session.agentId,
      (agent) => agent.status === "idle",
      15_000,
    );
    const project = (await session.client.fetchWorkspaces()).entries.find(
      (workspace) => workspace.id === session.workspaceId,
    );
    if (!project) throw new Error("Seeded archive workspace is absent from public list");
    return { session, projectId: project.projectId };
  } catch (error) {
    await session.cleanup();
    throw error;
  }
}

async function verifyCleanup(fixtures: Array<{ session: MockAgentWorkspace; projectId: string }>) {
  const client = await connectSeedClient({ projectOwnership: "host" });
  try {
    const [workspaces, projects] = await Promise.all([
      client.fetchWorkspaces(),
      client.listProjects(),
    ]);
    const workspaceIds = new Set(workspaces.entries.map((workspace) => workspace.id));
    const projectIds = new Set(projects.projects.map((project) => project.projectId));
    const reposAbsent = await Promise.all(
      fixtures.map(({ session }) =>
        access(session.cwd).then(
          () => false,
          () => true,
        ),
      ),
    );
    return (
      fixtures.every(
        ({ session, projectId }) =>
          !workspaceIds.has(session.workspaceId) && !projectIds.has(projectId),
      ) && reposAbsent.every(Boolean)
    );
  } finally {
    await client.close();
  }
}

async function buildAudit(theme: "light" | "dark") {
  return {
    schemaVersion: 3,
    surface: "selected agent panel during held public archive request",
    theme,
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: null as string | null,
    publicArchivedAtWhileHeld: null as string | null,
    publicArchivedAtAfterRelease: null as string | null,
    overlay: null as Awaited<ReturnType<typeof inspectOverlay>> | null,
    accessibility: null as Awaited<ReturnType<typeof inspectArchiveAccessibility>> | null,
    screenshot: null as Awaited<ReturnType<typeof capture>> | null,
    overlayExited: false,
    accessibilityOraclePassed: false,
    cleanupConfirmed: false,
    daemonLog: null as null | { bytes: number; sha256: string },
    failureCategory: null as string | null,
    completed: false,
  };
}

function meetsAccessibilityContract(
  observed: Awaited<ReturnType<typeof inspectArchiveAccessibility>> | null,
) {
  return (
    observed?.role === "status" &&
    observed.ariaLive === "polite" &&
    observed.namedStatusCount === 1 &&
    observed.unarchiveRoleCount === 0 &&
    observed.focusedUnarchiveAtStep === null
  );
}

async function retainDaemonLog(home: string | null, directory: string) {
  if (!home) return null;
  const destination = path.join(directory, "isolated-daemon.log");
  try {
    await copyFile(path.join(home, "daemon.log"), destination);
    const bytes = await readFile(destination);
    return { bytes: bytes.length, sha256: hash(bytes) };
  } catch {
    return null;
  }
}

async function finalizeAudit(input: {
  audit: Awaited<ReturnType<typeof buildAudit>>;
  directory: string;
  fixtures: Array<{ session: MockAgentWorkspace; projectId: string }>;
  gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>>;
  held: boolean;
  testError: unknown;
}): Promise<unknown> {
  const { audit, directory, fixtures, gate, held } = input;
  let testError = input.testError;
  if (held) {
    try {
      gate.releaseHeldClientRequest();
    } catch (error) {
      audit.failureCategory ??= "held_request_release_failed";
      testError ??= error;
    }
  }
  for (const fixture of fixtures) {
    try {
      await fixture.session.cleanup();
    } catch (error) {
      audit.failureCategory ??= "fixture_cleanup_failed";
      testError ??= error;
    }
  }
  audit.cleanupConfirmed = await verifyCleanup(fixtures).catch(() => false);
  if (!audit.cleanupConfirmed) audit.failureCategory ??= "cleanup_unconfirmed";
  audit.daemonLog = await retainDaemonLog(audit.daemonHome, directory);
  if (!audit.daemonLog) audit.failureCategory ??= "daemon_log_unavailable";
  audit.accessibilityOraclePassed = meetsAccessibilityContract(audit.accessibility);
  if (!audit.accessibilityOraclePassed) audit.failureCategory ??= "accessibility_oracle_failed";
  audit.completed =
    testError === null &&
    audit.cleanupConfirmed &&
    audit.daemonLog !== null &&
    audit.daemonLog.bytes > 0 &&
    audit.failureCategory === null &&
    audit.overlayExited;
  await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  return testError;
}

async function buildRejectionAudit(theme: "light" | "dark") {
  return {
    schemaVersion: 1,
    surface: "selected idle agent panel after correlated archive_agent_request rpc_error",
    theme,
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: null as string | null,
    heldRequestId: null as string | null,
    rejectedRequestId: null as string | null,
    publicArchivedAtBefore: null as string | null,
    publicArchivedAtHeld: null as string | null,
    publicArchivedAtAfterReject: null as string | null,
    overlayHeld: null as Awaited<ReturnType<typeof inspectOverlay>> | null,
    overlayExited: false,
    selectedTabRestored: false,
    composerRestored: false,
    optimisticUnarchiveCount: null as number | null,
    actionableFailureVisible: false,
    historyFailureVisible: false,
    publicArchivedAtAfterRetry: null as string | null,
    failureClearedAfterRetry: false,
    keyboardActivatedRetry: false,
    historyUrl: null as string | null,
    archiveRequestsBeforeTab: null as number | null,
    archiveRequestsAfterTab: null as number | null,
    archiveRequestsAfterEnter: null as number | null,
    tabStepsToRetry: null as number | null,
    activeElementBeforeTab: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
    activeElementOnRetry: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
    activeElementOnDismiss: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
    activeElementAfterShiftTab: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
    retryFocusScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
    historyScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
    archivedScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
    heldScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
    rejectedScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
    cleanupConfirmed: false,
    daemonLog: null as null | { bytes: number; sha256: string },
    failureCategory: null as string | null,
    completed: false,
  };
}

function rejectionBehaviorCompleted(audit: Awaited<ReturnType<typeof buildRejectionAudit>>) {
  return (
    audit.overlayExited &&
    audit.actionableFailureVisible &&
    audit.historyFailureVisible &&
    audit.keyboardActivatedRetry &&
    audit.tabStepsToRetry !== null &&
    audit.archiveRequestsAfterEnter === (audit.archiveRequestsBeforeTab ?? -2) + 1 &&
    audit.publicArchivedAtAfterRetry !== null &&
    audit.failureClearedAfterRetry
  );
}

async function finalizeRejectionAudit(input: {
  audit: Awaited<ReturnType<typeof buildRejectionAudit>>;
  directory: string;
  fixtures: Array<{ session: MockAgentWorkspace; projectId: string }>;
  gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>>;
  held: boolean;
  testError: unknown;
}): Promise<unknown> {
  const { audit, directory, fixtures, gate, held } = input;
  let testError = input.testError;
  if (held) gate.discardHeldClientRequest();
  for (const fixture of fixtures) {
    try {
      await fixture.session.cleanup();
    } catch (error) {
      audit.failureCategory ??= "fixture_cleanup_failed";
      testError ??= error;
    }
  }
  audit.cleanupConfirmed = await verifyCleanup(fixtures).catch(() => false);
  if (!audit.cleanupConfirmed) audit.failureCategory ??= "cleanup_unconfirmed";
  audit.daemonLog = await retainDaemonLog(audit.daemonHome, directory);
  if (!audit.daemonLog) audit.failureCategory ??= "daemon_log_unavailable";
  audit.completed =
    testError === null &&
    audit.cleanupConfirmed &&
    audit.daemonLog !== null &&
    rejectionBehaviorCompleted(audit);
  await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  return testError;
}

for (const theme of ["light", "dark"] as const) {
  test(`a held archive remains readable in the selected agent panel (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const artifactParent = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
    if (!artifactParent)
      throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
    const directory = path.join(artifactParent, `agent-archiving-overlay-${theme}`);
    await mkdir(directory, { recursive: true });
    const audit = await buildAudit(theme);
    expect(audit.daemonPort).not.toBe(6767);
    const fixtures: Array<{ session: MockAgentWorkspace; projectId: string }> = [];
    const gate = await installDaemonWebSocketGate(page);
    let held = false;
    let testError: unknown = null;
    try {
      await page.addInitScript((selectedTheme) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: selectedTheme }));
      }, theme);
      const fixture = await seedIdleAgent(theme);
      fixtures.push(fixture);
      audit.agentId = fixture.session.agentId;
      await openAgentRoute(page, fixture.session);
      await expect(
        page
          .getByTestId(`workspace-tab-agent_${fixture.session.agentId}`)
          .filter({ visible: true })
          .first(),
      ).toBeVisible({ timeout: 30_000 });
      await openSessions(page);
      const row = page
        .locator('[data-testid^="agent-row-"]')
        .filter({ hasText: `Archive overlay ${theme}` })
        .first();
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      if (!box) throw new Error("Session row has no visible bounds for long-press");
      gate.holdNextClientRequest("archive_agent_request");
      const beforeLongPress = gate.getClientRequestCount("archive_agent_request");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(900);
      await page.mouse.up();
      await expect
        .poll(() => gate.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
        .toBe(beforeLongPress + 1);
      await gate.waitForHeldClientRequest();
      held = true;
      audit.publicArchivedAtWhileHeld = await fetchAgentArchivedAt(
        fixture.session.client,
        fixture.session.agentId,
      );
      expect(audit.publicArchivedAtWhileHeld).toBeNull();
      await page.goBack({ waitUntil: "commit" });
      await expect(page).toHaveURL(/\/workspace\//);
      audit.overlay = await inspectOverlay(page);
      expect(audit.overlay.paintedAtCenter).toBe(true);
      expect(audit.overlay.background).toBe(
        theme === "light" ? "rgb(250, 253, 247)" : "rgb(20, 18, 13)",
      );
      expect(audit.overlay.titleContrast).toBeGreaterThanOrEqual(4.5);
      expect(audit.overlay.subtitleContrast).toBeGreaterThanOrEqual(4.5);
      audit.screenshot = await capture(page, directory, "archive-request-held.png");
      audit.accessibility = await inspectArchiveAccessibility(page);
      gate.releaseHeldClientRequest();
      held = false;
      await expect
        .poll(() => fetchAgentArchivedAt(fixture.session.client, fixture.session.agentId), {
          timeout: 15_000,
        })
        .not.toBeNull();
      audit.publicArchivedAtAfterRelease = await fetchAgentArchivedAt(
        fixture.session.client,
        fixture.session.agentId,
      );
      await expect(page.getByTestId("agent-archiving-overlay")).toBeHidden({ timeout: 15_000 });
      audit.overlayExited = true;
    } catch (error) {
      audit.failureCategory = "setup_or_assertion";
      testError = error;
    }
    testError = await finalizeAudit({ audit, directory, fixtures, gate, held, testError });
    if (testError) throw testError;
    expect(audit.accessibility).toMatchObject({
      role: "status",
      ariaLive: "polite",
      namedStatusCount: 1,
      unarchiveRoleCount: 0,
      focusedUnarchiveAtStep: null,
    });
    expect(audit.completed).toBe(true);
  });
}

for (const theme of ["light", "dark"] as const)
  test(`a rejected archive restores the selected agent and retains actionable failure (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const artifactParent = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
    if (!artifactParent)
      throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
    const directory = path.join(artifactParent, `agent-archive-rejected-${theme}`);
    await mkdir(directory, { recursive: true });
    const audit = await buildRejectionAudit(theme);
    expect(audit.daemonPort).not.toBe(6767);
    const fixtures: Array<{ session: MockAgentWorkspace; projectId: string }> = [];
    const gate = await installDaemonWebSocketGate(page);
    let held = false;
    let testError: unknown = null;
    try {
      await page.addInitScript((selectedTheme) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: selectedTheme }));
      }, theme);
      const fixture = await seedIdleAgent(`rejected-${theme}`);
      fixtures.push(fixture);
      audit.agentId = fixture.session.agentId;
      audit.publicArchivedAtBefore = await fetchAgentArchivedAt(
        fixture.session.client,
        fixture.session.agentId,
      );
      expect(audit.publicArchivedAtBefore).toBeNull();
      await openAgentRoute(page, fixture.session);
      const selectedTab = page
        .getByTestId(`workspace-tab-agent_${fixture.session.agentId}`)
        .filter({ visible: true })
        .first();
      await expect(selectedTab).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("message-input-root").filter({ visible: true })).toHaveCount(1);
      await openSessions(page);
      const row = page
        .locator('[data-testid^="agent-row-"]')
        .filter({ hasText: "Archive overlay rejected" })
        .first();
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      if (!box) throw new Error("Session row has no visible bounds for long-press");
      gate.holdNextClientRequest("archive_agent_request");
      const beforeLongPress = gate.getClientRequestCount("archive_agent_request");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(900);
      await page.mouse.up();
      await expect
        .poll(() => gate.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
        .toBe(beforeLongPress + 1);
      await gate.waitForHeldClientRequest();
      held = true;
      const heldRequest = gate.getClientRequests("archive_agent_request").at(-1);
      if (
        heldRequest?.agentId !== fixture.session.agentId ||
        typeof heldRequest.requestId !== "string" ||
        !heldRequest.requestId
      ) {
        throw new Error("Held archive request did not identify the selected agent");
      }
      audit.heldRequestId = heldRequest.requestId;
      audit.publicArchivedAtHeld = await fetchAgentArchivedAt(
        fixture.session.client,
        fixture.session.agentId,
      );
      expect(audit.publicArchivedAtHeld).toBeNull();
      await page.goBack({ waitUntil: "commit" });
      await expect(page).toHaveURL(/\/workspace\//);
      audit.overlayHeld = await inspectOverlay(page);
      audit.heldScreenshot = await capture(page, directory, "archive-request-held.png");

      const rejected = gate.rejectHeldArchiveRequest();
      held = false;
      expect(rejected).toEqual({
        requestId: audit.heldRequestId,
        agentId: fixture.session.agentId,
      });
      audit.rejectedRequestId = rejected.requestId;
      await expect(page.getByTestId("agent-archiving-overlay")).toBeHidden({ timeout: 10_000 });
      audit.overlayExited = true;
      audit.publicArchivedAtAfterReject = await fetchAgentArchivedAt(
        fixture.session.client,
        fixture.session.agentId,
      );
      expect(audit.publicArchivedAtAfterReject).toBeNull();
      await expect(selectedTab).toBeVisible();
      audit.selectedTabRestored = true;
      const composer = page.getByTestId("message-input-root").filter({ visible: true });
      await expect(composer).toHaveCount(1);
      await expect(composer.locator("textarea[data-composer-input]")).toBeEditable();
      audit.composerRestored = true;
      audit.optimisticUnarchiveCount = await page
        .getByRole("button", { name: "Unarchive", exact: true })
        .count();
      expect(audit.optimisticUnarchiveCount).toBe(0);
      // The selected agent needs persistent, same-context recovery after this definite failure.
      const failure = page.getByRole("alert").filter({ hasText: /archiv/i });
      await expect(failure).toBeVisible({ timeout: 5_000 });
      await expect(failure.getByRole("button", { name: /retry/i })).toBeEnabled();
      await page.waitForTimeout(1_000);
      await expect(failure).toBeVisible();
      audit.actionableFailureVisible = true;
      audit.rejectedScreenshot = await capture(page, directory, "archive-request-refused.png");

      await openSessions(page);
      const historyRow = page
        .locator('[data-testid^="agent-row-"]')
        .filter({ hasText: `Archive overlay rejected-${theme}` })
        .first();
      await expect(historyRow).toBeVisible();
      const historyAlert = page
        .getByTestId(`archive-agent-failure-${fixture.session.agentId}`)
        .filter({ visible: true })
        .first();
      await expect(historyAlert).toBeVisible();
      await expect(historyAlert.getByRole("button", { name: "Retry" })).toBeEnabled();
      audit.historyFailureVisible = true;
      audit.historyScreenshot = await capture(page, directory, "archive-refusal-history.png");

      const retryButton = historyAlert.getByRole("button", { name: "Retry" });
      const dismissButton = historyAlert.getByRole("button", { name: "Dismiss" });
      audit.historyUrl = page.url();
      audit.archiveRequestsBeforeTab = gate.getClientRequestCount("archive_agent_request");
      audit.activeElementBeforeTab = await activeElementEvidence(page);
      for (let step = 1; step <= 60; step += 1) {
        await page.keyboard.press("Tab");
        if (await retryButton.evaluate((element) => element === document.activeElement)) {
          audit.tabStepsToRetry = step;
          break;
        }
      }
      expect(audit.tabStepsToRetry).not.toBeNull();
      await expect(retryButton).toBeFocused();
      audit.activeElementOnRetry = await activeElementEvidence(page);
      audit.retryFocusScreenshot = await capture(
        page,
        directory,
        "archive-retry-natural-focus.png",
      );
      await page.keyboard.press("Tab");
      await expect(dismissButton).toBeFocused();
      audit.activeElementOnDismiss = await activeElementEvidence(page);
      await page.keyboard.press("Shift+Tab");
      await expect(retryButton).toBeFocused();
      audit.activeElementAfterShiftTab = await activeElementEvidence(page);
      expect(page.url()).toBe(audit.historyUrl);
      await expect(historyRow).toBeVisible();
      await expect(historyAlert).toBeVisible();
      expect(
        await fetchAgentArchivedAt(fixture.session.client, fixture.session.agentId),
      ).toBeNull();
      audit.archiveRequestsAfterTab = gate.getClientRequestCount("archive_agent_request");
      expect(audit.archiveRequestsAfterTab).toBe(audit.archiveRequestsBeforeTab);
      await page.keyboard.press("Enter");
      audit.keyboardActivatedRetry = true;
      await expect
        .poll(() => gate.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
        .toBe((audit.archiveRequestsBeforeTab ?? 0) + 1);
      audit.archiveRequestsAfterEnter = gate.getClientRequestCount("archive_agent_request");
      await expect
        .poll(() => fetchAgentArchivedAt(fixture.session.client, fixture.session.agentId), {
          timeout: 15_000,
        })
        .not.toBeNull();
      audit.publicArchivedAtAfterRetry = await fetchAgentArchivedAt(
        fixture.session.client,
        fixture.session.agentId,
      );
      await expect(historyAlert).toBeHidden();
      audit.failureClearedAfterRetry = true;
      audit.archivedScreenshot = await capture(page, directory, "archive-after-explicit-retry.png");
    } catch (error) {
      audit.failureCategory = audit.rejectedRequestId
        ? "actionable_failure_oracle_or_post_reject_assertion"
        : "setup_or_rejection_boundary";
      testError = error;
    }
    testError = await finalizeRejectionAudit({ audit, directory, fixtures, gate, held, testError });
    if (testError) throw testError;
    expect(audit.completed).toBe(true);
  });

// Compact cells exercise wide-open→resize responsiveness, not cold compact route restoration.
// The desktop tab rail can disappear there; the compact agent header owns visible identity.
for (const theme of ["light", "dark"] as const)
  for (const viewport of [
    { name: "wide", width: 1280, height: 800 },
    { name: "compact", width: 390, height: 844 },
  ] as const)
    // The audit intentionally keeps the correlated refusal, keyboard path, and cleanup in one cell.
    // eslint-disable-next-line complexity
    test(`selected panel archive refusal supports natural keyboard recovery (${theme}, ${viewport.name})`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const artifactParent = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
      if (!artifactParent)
        throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
      const directory = path.join(
        artifactParent,
        `agent-archive-selected-keyboard-${theme}-${viewport.name}`,
      );
      await mkdir(directory, { recursive: true });
      const audit = {
        schemaVersion: 1,
        surface: "selected agent panel after definite archive refusal",
        theme,
        viewport,
        ...(await sourceBinding()),
        daemonPort: Number(process.env.E2E_DAEMON_PORT),
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        agentId: null as string | null,
        heldRequestId: null as string | null,
        retryRequestId: null as string | null,
        publicArchivedAtBefore: null as string | null,
        publicArchivedAtAfterReject: null as string | null,
        publicArchivedAtBeforeTab: null as string | null,
        publicArchivedAtAfterRetry: null as string | null,
        selectedRoute: null as string | null,
        selectedTabVisible: false,
        selectedAgentHeaderVisible: false,
        composerEditable: false,
        visibleFailureCount: null as number | null,
        overlayExited: false,
        archiveRequestsBeforeTab: null as number | null,
        archiveRequestsAfterTab: null as number | null,
        archiveRequestsAfterEnter: null as number | null,
        tabStepsToRetry: null as number | null,
        activeElementBeforeTab: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
        activeElementOnRetry: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
        activeElementOnDismiss: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
        activeElementAfterShiftTab: null as Awaited<
          ReturnType<typeof activeElementEvidence>
        > | null,
        retryFocusPaint: null as Awaited<ReturnType<typeof focusedActionPaint>> | null,
        rejectedScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
        retryFocusScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
        archivedScreenshot: null as Awaited<ReturnType<typeof capture>> | null,
        failureClearedAfterRetry: false,
        cleanupConfirmed: false,
        daemonLog: null as null | { bytes: number; sha256: string },
        failureCategory: null as string | null,
        completed: false,
      };
      expect(audit.daemonPort).not.toBe(6767);
      const fixtures: Array<{ session: MockAgentWorkspace; projectId: string }> = [];
      const gate = await installDaemonWebSocketGate(page);
      let held = false;
      let testError: unknown = null;
      try {
        await page.addInitScript((selectedTheme) => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: selectedTheme }));
        }, theme);
        await page.setViewportSize({ width: 1280, height: 800 });
        const fixture = await seedIdleAgent(`selected-keyboard-${theme}-${viewport.name}`);
        fixtures.push(fixture);
        audit.agentId = fixture.session.agentId;
        audit.publicArchivedAtBefore = await fetchAgentArchivedAt(
          fixture.session.client,
          fixture.session.agentId,
        );
        expect(audit.publicArchivedAtBefore).toBeNull();
        await openAgentRoute(page, fixture.session);
        await expect(
          page
            .getByTestId(`workspace-tab-agent_${fixture.session.agentId}`)
            .filter({ visible: true })
            .first(),
        ).toBeVisible({ timeout: 30_000 });
        await openSessions(page);
        const row = page
          .locator('[data-testid^="agent-row-"]')
          .filter({ hasText: `Archive overlay selected-keyboard-${theme}-${viewport.name}` })
          .first();
        await expect(row).toBeVisible();
        const box = await row.boundingBox();
        if (!box) throw new Error("Session row has no visible bounds for long-press");
        gate.holdNextClientRequest("archive_agent_request");
        const beforeLongPress = gate.getClientRequestCount("archive_agent_request");
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(900);
        await page.mouse.up();
        await expect
          .poll(() => gate.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
          .toBe(beforeLongPress + 1);
        await gate.waitForHeldClientRequest();
        held = true;
        const heldRequest = gate.getClientRequests("archive_agent_request").at(-1);
        if (
          heldRequest?.agentId !== fixture.session.agentId ||
          typeof heldRequest.requestId !== "string" ||
          !heldRequest.requestId
        ) {
          throw new Error("Held archive request did not identify the selected agent");
        }
        audit.heldRequestId = heldRequest.requestId;
        await page.goBack({ waitUntil: "commit" });
        await expect(page).toHaveURL(/\/workspace\//);
        const rejected = gate.rejectHeldArchiveRequest();
        held = false;
        expect(rejected).toEqual({
          requestId: audit.heldRequestId,
          agentId: fixture.session.agentId,
        });
        await expect(page.getByTestId("agent-archiving-overlay")).toBeHidden({ timeout: 10_000 });
        audit.overlayExited = true;
        audit.publicArchivedAtAfterReject = await fetchAgentArchivedAt(
          fixture.session.client,
          fixture.session.agentId,
        );
        expect(audit.publicArchivedAtAfterReject).toBeNull();

        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const selectedTab = page
          .getByTestId(`workspace-tab-agent_${fixture.session.agentId}`)
          .filter({ visible: true })
          .first();
        const selectedAgentHeader = page
          .getByText(`Archive overlay selected-keyboard-${theme}-${viewport.name}`, {
            exact: true,
          })
          .filter({ visible: true })
          .first();
        if (viewport.name === "wide") {
          await expect(selectedTab).toBeVisible();
          audit.selectedTabVisible = true;
        } else {
          await expect(selectedAgentHeader).toBeVisible();
          audit.selectedAgentHeaderVisible = true;
        }
        const composer = page.getByTestId("message-input-root").filter({ visible: true });
        await expect(composer).toHaveCount(1);
        await expect(composer.locator("textarea[data-composer-input]")).toBeEditable();
        audit.composerEditable = true;
        const failure = page
          .getByTestId(`archive-agent-failure-${fixture.session.agentId}`)
          .filter({ visible: true });
        await expect(failure).toHaveCount(1);
        audit.visibleFailureCount = await failure.count();
        const retry = failure.getByRole("button", { name: "Retry", exact: true });
        const dismiss = failure.getByRole("button", { name: "Dismiss", exact: true });
        await expect(retry).toBeEnabled();
        await expect(dismiss).toBeEnabled();
        audit.rejectedScreenshot = await capture(page, directory, "selected-refusal.png");
        audit.selectedRoute = page.url();
        audit.publicArchivedAtBeforeTab = await fetchAgentArchivedAt(
          fixture.session.client,
          fixture.session.agentId,
        );
        expect(audit.publicArchivedAtBeforeTab).toBeNull();
        audit.archiveRequestsBeforeTab = gate.getClientRequestCount("archive_agent_request");
        audit.activeElementBeforeTab = await activeElementEvidence(page);
        await page.mouse.move(viewport.width - 20, viewport.height - 20);
        for (let step = 1; step <= 60; step += 1) {
          await page.keyboard.press("Tab");
          if (await retry.evaluate((element) => element === document.activeElement)) {
            audit.tabStepsToRetry = step;
            break;
          }
        }
        expect(audit.tabStepsToRetry).not.toBeNull();
        await expect(retry).toBeFocused();
        audit.activeElementOnRetry = await activeElementEvidence(page);
        audit.retryFocusPaint = await focusedActionPaint(retry);
        expect(audit.retryFocusPaint.inViewport).toBe(true);
        expect(Number.parseFloat(audit.retryFocusPaint.outlineWidth)).toBeGreaterThanOrEqual(2);
        audit.retryFocusScreenshot = await capture(
          page,
          directory,
          "selected-retry-natural-focus.png",
        );
        await page.keyboard.press("Tab");
        await expect(dismiss).toBeFocused();
        audit.activeElementOnDismiss = await activeElementEvidence(page);
        await page.keyboard.press("Shift+Tab");
        await expect(retry).toBeFocused();
        audit.activeElementAfterShiftTab = await activeElementEvidence(page);
        expect(page.url()).toBe(audit.selectedRoute);
        if (viewport.name === "wide") await expect(selectedTab).toBeVisible();
        else await expect(selectedAgentHeader).toBeVisible();
        await expect(composer.locator("textarea[data-composer-input]")).toBeEditable();
        await expect(failure).toBeVisible();
        expect(
          await fetchAgentArchivedAt(fixture.session.client, fixture.session.agentId),
        ).toBeNull();
        audit.archiveRequestsAfterTab = gate.getClientRequestCount("archive_agent_request");
        expect(audit.archiveRequestsAfterTab).toBe(audit.archiveRequestsBeforeTab);

        await page.keyboard.press("Enter");
        await expect
          .poll(() => gate.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
          .toBe((audit.archiveRequestsBeforeTab ?? 0) + 1);
        audit.archiveRequestsAfterEnter = gate.getClientRequestCount("archive_agent_request");
        const retryRequest = gate.getClientRequests("archive_agent_request").at(-1);
        expect(retryRequest?.agentId).toBe(fixture.session.agentId);
        if (typeof retryRequest?.requestId !== "string" || !retryRequest.requestId) {
          throw new Error("Explicit keyboard retry had no public request ID");
        }
        expect(retryRequest?.requestId).not.toBe(audit.heldRequestId);
        audit.retryRequestId = retryRequest.requestId;
        await expect
          .poll(() => fetchAgentArchivedAt(fixture.session.client, fixture.session.agentId), {
            timeout: 15_000,
          })
          .not.toBeNull();
        audit.publicArchivedAtAfterRetry = await fetchAgentArchivedAt(
          fixture.session.client,
          fixture.session.agentId,
        );
        await expect(failure).toBeHidden();
        audit.failureClearedAfterRetry = true;
        audit.archivedScreenshot = await capture(
          page,
          directory,
          "selected-after-explicit-retry.png",
        );
      } catch (error) {
        audit.failureCategory = audit.heldRequestId
          ? "selected_keyboard_or_recovery_oracle"
          : "setup_or_rejection_boundary";
        testError = error;
      }
      if (held) {
        try {
          gate.discardHeldClientRequest();
        } catch (error) {
          audit.failureCategory ??= "held_request_discard_failed";
          testError ??= error;
        }
      }
      for (const fixture of fixtures) {
        try {
          await fixture.session.cleanup();
        } catch (error) {
          audit.failureCategory ??= "fixture_cleanup_failed";
          testError ??= error;
        }
      }
      audit.cleanupConfirmed = await verifyCleanup(fixtures).catch(() => false);
      if (!audit.cleanupConfirmed) audit.failureCategory ??= "cleanup_unconfirmed";
      audit.daemonLog = await retainDaemonLog(audit.daemonHome, directory);
      if (!audit.daemonLog) audit.failureCategory ??= "daemon_log_unavailable";
      audit.completed =
        testError === null &&
        audit.failureCategory === null &&
        audit.cleanupConfirmed &&
        audit.daemonLog !== null &&
        audit.overlayExited &&
        (viewport.name === "wide" ? audit.selectedTabVisible : audit.selectedAgentHeaderVisible) &&
        audit.composerEditable &&
        audit.visibleFailureCount === 1 &&
        audit.rejectedScreenshot !== null &&
        audit.tabStepsToRetry !== null &&
        audit.retryFocusScreenshot !== null &&
        audit.archiveRequestsAfterTab === audit.archiveRequestsBeforeTab &&
        audit.archiveRequestsAfterEnter === (audit.archiveRequestsBeforeTab ?? -2) + 1 &&
        audit.retryRequestId !== null &&
        audit.retryRequestId !== audit.heldRequestId &&
        audit.publicArchivedAtAfterRetry !== null &&
        audit.failureClearedAfterRetry;
      await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
      if (testError) throw testError;
      expect(audit.completed).toBe(true);
    });

// The single real-boundary probe retains multiple surfaces and cleanup in one cell.
// eslint-disable-next-line complexity
test("an ambiguous initial archive error retains check-only recovery in Panel and History (light, wide)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const artifactParent = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  if (!artifactParent) throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
  const directory = path.join(artifactParent, "agent-archive-initial-handler-error-light-wide");
  await mkdir(directory, { recursive: true });
  const audit = {
    schemaVersion: 1,
    surface: "selected agent panel and History after test-gated initial handler_error",
    boundary:
      "correlated archive request intercepted before daemon dispatch; partial daemon archive is not simulated",
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: null as string | null,
    requestId: null as string | null,
    injectedCode: null as string | null,
    publicArchivedAtHeld: null as string | null,
    publicArchivedAtAfterError: null as string | null,
    publicArchivedAtAfterCheck: null as string | null,
    overlayExited: false,
    selectedPanelRestored: false,
    panelAlertCount: null as number | null,
    panelUnconfirmedTitleCount: null as number | null,
    panelCheckCount: null as number | null,
    panelRetryCount: null as number | null,
    panelDismissCount: null as number | null,
    historyAlertCount: null as number | null,
    historyUnconfirmedTitleCount: null as number | null,
    historyCheckCount: null as number | null,
    historyRetryCount: null as number | null,
    historyDismissCount: null as number | null,
    tabStepsToCheck: null as number | null,
    activeElementOnCheck: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
    postCheckTitleCount: null as number | null,
    panelTitleAfterReturnCount: null as number | null,
    archiveRequestCountAtInject: null as number | null,
    archiveRequestCountAfterRoute: null as number | null,
    archiveRequestCountAfterCheck: null as number | null,
    blockedExtraRequests: [] as Array<{ requestId: string | null; agentId: string | null }>,
    screenshots: [] as Array<Awaited<ReturnType<typeof capture>>>,
    cleanupConfirmed: false,
    daemonLog: null as null | { bytes: number; sha256: string },
    failureCategory: null as string | null,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const fixtures: Array<{ session: MockAgentWorkspace; projectId: string }> = [];
  let gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>> | null = null;
  let archiveRequestBaseline: number | null = null;
  let testError: unknown = null;
  try {
    await page.addInitScript(() => {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    gate = await installDaemonWebSocketGate(page);
    const fixture = await seedIdleAgent("initial-handler-error-light-wide");
    fixtures.push(fixture);
    audit.agentId = fixture.session.agentId;
    await openAgentRoute(page, fixture.session);
    const selectedTab = page
      .getByTestId(`workspace-tab-agent_${fixture.session.agentId}`)
      .filter({ visible: true })
      .first();
    await expect(selectedTab).toBeVisible({ timeout: 30_000 });
    await openSessions(page);
    const row = page
      .locator('[data-testid^="agent-row-"]')
      .filter({ hasText: "Archive overlay initial-handler-error-light-wide" })
      .first();
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    if (!box) throw new Error("Session row has no visible bounds for long-press");
    gate.holdNextClientRequest("archive_agent_request");
    const baseline = gate.getClientRequestCount("archive_agent_request");
    archiveRequestBaseline = baseline;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
    await expect
      .poll(() => gate?.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
      .toBe(baseline + 1);
    await gate.waitForHeldClientRequest();
    const heldRequest = gate.getClientRequests("archive_agent_request").at(-1);
    if (
      heldRequest?.agentId !== fixture.session.agentId ||
      typeof heldRequest.requestId !== "string" ||
      !heldRequest.requestId
    ) {
      throw new Error("Held archive request did not identify the selected agent");
    }
    audit.requestId = heldRequest.requestId;
    audit.publicArchivedAtHeld = await fetchAgentArchivedAt(
      fixture.session.client,
      fixture.session.agentId,
    );
    expect(audit.publicArchivedAtHeld).toBeNull();
    await page.goBack({ waitUntil: "commit" });
    await expect(page).toHaveURL(/\/workspace\//);
    await expect(page.getByTestId("agent-archiving-overlay")).toBeVisible();
    audit.screenshots.push(await capture(page, directory, "archive-handler-error-held.png"));

    const injected = gate.rejectHeldArchiveRequest({ code: "handler_error", holdSubsequent: true });
    expect(injected).toEqual({ requestId: audit.requestId, agentId: fixture.session.agentId });
    audit.injectedCode = "handler_error";
    audit.archiveRequestCountAtInject = gate.getClientRequestCount("archive_agent_request");
    await expect(page.getByTestId("agent-archiving-overlay")).toBeHidden({ timeout: 10_000 });
    audit.overlayExited = true;
    await expect(selectedTab).toBeVisible();
    await expect(page.getByTestId("message-input-root").filter({ visible: true })).toHaveCount(1);
    audit.selectedPanelRestored = true;
    audit.publicArchivedAtAfterError = await fetchAgentArchivedAt(
      fixture.session.client,
      fixture.session.agentId,
    );
    expect(audit.publicArchivedAtAfterError).toBeNull();
    await page.waitForTimeout(1_000);
    const panelAlert = page
      .getByTestId(`archive-agent-failure-${fixture.session.agentId}`)
      .filter({ visible: true });
    audit.panelAlertCount = await panelAlert.count();
    audit.panelUnconfirmedTitleCount = await panelAlert
      .getByText("Archive status unconfirmed", { exact: true })
      .count();
    audit.panelCheckCount = await panelAlert
      .getByRole("button", { name: "Check status", exact: true })
      .count();
    audit.panelRetryCount = await panelAlert.getByRole("button", { name: "Retry" }).count();
    audit.panelDismissCount = await panelAlert.getByRole("button", { name: "Dismiss" }).count();
    audit.screenshots.push(await capture(page, directory, "archive-handler-error-panel.png"));

    await openSessions(page);
    const historyRow = page
      .locator('[data-testid^="agent-row-"]')
      .filter({ hasText: "Archive overlay initial-handler-error-light-wide" })
      .first();
    await expect(historyRow).toBeVisible();
    const historyAlert = page
      .getByTestId(`archive-agent-failure-${fixture.session.agentId}`)
      .filter({ visible: true })
      .first();
    audit.historyAlertCount = await historyAlert.count();
    audit.historyUnconfirmedTitleCount = await historyAlert
      .getByText("Archive status unconfirmed", { exact: true })
      .count();
    const checkStatus = historyAlert.getByRole("button", {
      name: "Check status",
      exact: true,
    });
    audit.historyCheckCount = await checkStatus.count();
    audit.historyRetryCount = await historyAlert.getByRole("button", { name: "Retry" }).count();
    audit.historyDismissCount = await historyAlert.getByRole("button", { name: "Dismiss" }).count();
    audit.screenshots.push(await capture(page, directory, "archive-handler-error-history.png"));
    audit.archiveRequestCountAfterRoute = gate.getClientRequestCount("archive_agent_request");

    if (audit.historyCheckCount === 1) {
      for (let step = 1; step <= 60; step += 1) {
        await page.keyboard.press("Tab");
        if (await checkStatus.evaluate((element) => element === document.activeElement)) {
          audit.tabStepsToCheck = step;
          break;
        }
      }
      if (audit.tabStepsToCheck !== null) {
        audit.activeElementOnCheck = await activeElementEvidence(page);
        audit.screenshots.push(
          await capture(page, directory, "archive-handler-error-check-focus.png"),
        );
        await page.keyboard.press("Enter");
        await expect(
          historyAlert.getByText("Agent active at last check", { exact: true }),
        ).toBeVisible({ timeout: 10_000 });
        audit.postCheckTitleCount = await historyAlert
          .getByText("Agent active at last check", { exact: true })
          .count();
        audit.publicArchivedAtAfterCheck = await fetchAgentArchivedAt(
          fixture.session.client,
          fixture.session.agentId,
        );
        audit.screenshots.push(await capture(page, directory, "archive-handler-error-checked.png"));
        await page.goBack({ waitUntil: "commit" });
        await expect(page).toHaveURL(/\/workspace\//);
        audit.panelTitleAfterReturnCount = await page
          .getByTestId(`archive-agent-failure-${fixture.session.agentId}`)
          .filter({ visible: true })
          .getByText("Agent active at last check", { exact: true })
          .count();
      }
    }
    audit.archiveRequestCountAfterCheck = gate.getClientRequestCount("archive_agent_request");
    expect(audit.panelAlertCount).toBe(1);
    expect(audit.panelUnconfirmedTitleCount).toBe(1);
    expect(audit.panelCheckCount).toBe(1);
    expect(audit.panelRetryCount).toBe(0);
    expect(audit.panelDismissCount).toBe(0);
    expect(audit.historyAlertCount).toBe(1);
    expect(audit.historyUnconfirmedTitleCount).toBe(1);
    expect(audit.historyCheckCount).toBe(1);
    expect(audit.historyRetryCount).toBe(0);
    expect(audit.historyDismissCount).toBe(0);
    expect(audit.tabStepsToCheck).not.toBeNull();
    expect(audit.postCheckTitleCount).toBe(1);
    expect(audit.panelTitleAfterReturnCount).toBe(1);
    expect(audit.publicArchivedAtAfterCheck).toBeNull();
    expect(audit.archiveRequestCountAfterRoute).toBe(audit.archiveRequestCountAtInject);
    expect(audit.archiveRequestCountAfterCheck).toBe(audit.archiveRequestCountAtInject);
    expect(audit.blockedExtraRequests).toHaveLength(0);
  } catch (error) {
    audit.failureCategory = audit.injectedCode
      ? "initial_ambiguous_archive_recovery_oracle"
      : "setup_or_handler_error_boundary";
    testError = error;
  } finally {
    for (const fixture of fixtures) {
      try {
        await fixture.session.cleanup();
      } catch (error) {
        audit.failureCategory ??= "fixture_cleanup_failed";
        testError ??= error;
      }
    }
    if (gate && archiveRequestBaseline !== null) {
      audit.blockedExtraRequests = gate
        .getClientRequests("archive_agent_request")
        .slice(archiveRequestBaseline + 1)
        .map((request) => ({
          requestId: typeof request.requestId === "string" ? request.requestId : null,
          agentId: typeof request.agentId === "string" ? request.agentId : null,
        }));
    }
    gate?.discardHeldClientRequest();
    audit.cleanupConfirmed = await verifyCleanup(fixtures).catch(() => false);
    if (!audit.cleanupConfirmed) audit.failureCategory ??= "cleanup_unconfirmed";
    audit.daemonLog = await retainDaemonLog(audit.daemonHome, directory);
    if (!audit.daemonLog) audit.failureCategory ??= "daemon_log_unavailable";
    audit.completed =
      testError === null &&
      audit.failureCategory === null &&
      audit.cleanupConfirmed &&
      audit.daemonLog !== null &&
      audit.screenshots.length >= 5 &&
      audit.blockedExtraRequests.length === 0 &&
      audit.archiveRequestCountAfterCheck === audit.archiveRequestCountAtInject;
    await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  }
  if (testError) throw testError;
  expect(audit.completed).toBe(true);
});

// The daemon receives and completes this archive. Only its real correlated acknowledgement is
// held, so the client must reach its own timeout without a fabricated rpc_error.
// eslint-disable-next-line complexity
test("a lost archive acknowledgement keeps History check-only after the parent is archived (light, wide)", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const artifactParent = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  if (!artifactParent) throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
  const directory = path.join(artifactParent, "agent-archive-lost-ack-light-wide");
  await mkdir(directory, { recursive: true });
  const audit = {
    schemaVersion: 1,
    surface: "History after a real parent archive whose correlated acknowledgement was lost",
    boundary: "real archive dispatch and public parent state; child cascade is not certified",
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: null as string | null,
    requestId: null as string | null,
    heldAcknowledgement: null as ReturnType<
      Awaited<ReturnType<typeof installDaemonWebSocketGate>>["getHeldAgentArchived"]
    > | null,
    publicArchivedAtBefore: null as string | null,
    publicArchivedAtWhileHeld: null as string | null,
    publicArchivedAtAfterCheck: null as string | null,
    requestCountBefore: null as number | null,
    requestCountAfterTimeout: null as number | null,
    requestCountAfterCheck: null as number | null,
    elapsedMsToTimeoutAlert: null as number | null,
    historyUrlAtTimeout: null as string | null,
    historyHeadingVisible: false,
    timeoutAlertCount: null as number | null,
    timeoutTitleCount: null as number | null,
    checkCount: null as number | null,
    retryCount: null as number | null,
    dismissCount: null as number | null,
    tabStepsToCheck: null as number | null,
    activeElementOnCheck: null as Awaited<ReturnType<typeof activeElementEvidence>> | null,
    parentArchivedUnconfirmedCount: null as number | null,
    screenshots: [] as Array<Awaited<ReturnType<typeof capture>>>,
    cleanupConfirmed: false,
    daemonLog: null as null | { bytes: number; sha256: string },
    failureCategory: null as string | null,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const fixtures: Array<{ session: MockAgentWorkspace; projectId: string }> = [];
  let gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>> | null = null;
  let testError: unknown = null;
  try {
    await page.addInitScript(() => {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    gate = await installDaemonWebSocketGate(page);
    const fixture = await seedIdleAgent("lost-ack-light-wide");
    fixtures.push(fixture);
    audit.agentId = fixture.session.agentId;
    audit.publicArchivedAtBefore = await fetchAgentArchivedAt(
      fixture.session.client,
      fixture.session.agentId,
    );
    expect(audit.publicArchivedAtBefore).toBeNull();
    await openAgentRoute(page, fixture.session);
    await openSessions(page);
    const row = page
      .locator('[data-testid^="agent-row-"]')
      .filter({ hasText: "Archive overlay lost-ack-light-wide" })
      .first();
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    if (!box) throw new Error("Session row has no visible bounds for long-press");
    gate.holdNextServerMessage("agent_archived");
    const baseline = gate.getClientRequestCount("archive_agent_request");
    audit.requestCountBefore = baseline;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
    await expect
      .poll(() => gate?.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
      .toBe(baseline + 1);
    const requestObservedAt = Date.now();
    const request = gate.getClientRequests("archive_agent_request").at(-1);
    if (
      request?.agentId !== fixture.session.agentId ||
      typeof request.requestId !== "string" ||
      !request.requestId
    ) {
      throw new Error("Archive request did not identify the selected agent");
    }
    audit.requestId = request.requestId;
    await expect
      .poll(
        () => {
          try {
            return gate?.getHeldAgentArchived().requestId ?? null;
          } catch {
            return null;
          }
        },
        { timeout: 15_000 },
      )
      .toBe(request.requestId);
    audit.heldAcknowledgement = gate.getHeldAgentArchived();
    expect(audit.heldAcknowledgement.requestId).toBe(audit.requestId);
    expect(audit.heldAcknowledgement.agentId).toBe(fixture.session.agentId);
    await expect
      .poll(() => fetchAgentArchivedAt(fixture.session.client, fixture.session.agentId), {
        timeout: 15_000,
      })
      .toBe(audit.heldAcknowledgement.archivedAt);
    audit.publicArchivedAtWhileHeld = await fetchAgentArchivedAt(
      fixture.session.client,
      fixture.session.agentId,
    );
    audit.screenshots.push(await capture(page, directory, "archive-ack-held-parent-archived.png"));

    await page.waitForTimeout(Math.max(0, 62_000 - (Date.now() - requestObservedAt)));
    await openSessions(page);
    audit.historyUrlAtTimeout = page.url();
    audit.historyHeadingVisible = await page
      .getByText("History", { exact: true })
      .last()
      .isVisible();

    const visibleHistoryAlerts = page
      .getByTestId(`archive-agent-failure-${fixture.session.agentId}`)
      .filter({ visible: true });
    await expect(visibleHistoryAlerts).toHaveCount(1, { timeout: 10_000 });
    const historyAlert = visibleHistoryAlerts.first();
    audit.elapsedMsToTimeoutAlert = Date.now() - requestObservedAt;
    audit.timeoutAlertCount = await visibleHistoryAlerts.count();
    audit.timeoutTitleCount = await historyAlert
      .getByText("Archive status unconfirmed", { exact: true })
      .count();
    const checkStatus = historyAlert.getByRole("button", { name: "Check status", exact: true });
    audit.checkCount = await checkStatus.count();
    audit.retryCount = await historyAlert.getByRole("button", { name: "Retry" }).count();
    audit.dismissCount = await historyAlert.getByRole("button", { name: "Dismiss" }).count();
    audit.requestCountAfterTimeout = gate.getClientRequestCount("archive_agent_request");
    audit.screenshots.push(await capture(page, directory, "archive-lost-ack-timeout-history.png"));
    expect(audit.elapsedMsToTimeoutAlert).toBeGreaterThanOrEqual(50_000);
    expect(audit.timeoutAlertCount).toBe(1);
    expect(audit.historyHeadingVisible).toBe(true);
    expect(audit.timeoutTitleCount).toBe(1);
    expect(audit.checkCount).toBe(1);
    expect(audit.retryCount).toBe(0);
    expect(audit.dismissCount).toBe(0);
    expect(audit.requestCountAfterTimeout).toBe(baseline + 1);

    for (let step = 1; step <= 60; step += 1) {
      await page.keyboard.press("Tab");
      if (await checkStatus.evaluate((element) => element === document.activeElement)) {
        audit.tabStepsToCheck = step;
        break;
      }
    }
    expect(audit.tabStepsToCheck).not.toBeNull();
    audit.activeElementOnCheck = await activeElementEvidence(page);
    audit.screenshots.push(await capture(page, directory, "archive-lost-ack-check-focus.png"));
    await page.keyboard.press("Enter");
    await expect(
      historyAlert.getByText("Agent archived; completion unconfirmed", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    audit.parentArchivedUnconfirmedCount = await historyAlert
      .getByText("Agent archived; completion unconfirmed", { exact: true })
      .count();
    audit.publicArchivedAtAfterCheck = await fetchAgentArchivedAt(
      fixture.session.client,
      fixture.session.agentId,
    );
    audit.requestCountAfterCheck = gate.getClientRequestCount("archive_agent_request");
    audit.screenshots.push(await capture(page, directory, "archive-lost-ack-checked-history.png"));
    expect(audit.parentArchivedUnconfirmedCount).toBe(1);
    expect(audit.publicArchivedAtAfterCheck).toBe(audit.heldAcknowledgement.archivedAt);
    expect(audit.requestCountAfterCheck).toBe(baseline + 1);
    expect(await historyAlert.getByRole("button", { name: "Retry" }).count()).toBe(0);
    expect(await historyAlert.getByRole("button", { name: "Dismiss" }).count()).toBe(0);
  } catch (error) {
    audit.failureCategory = audit.heldAcknowledgement
      ? "lost_ack_timeout_or_history_oracle"
      : "setup_or_archive_ack_boundary";
    testError = error;
  } finally {
    for (const fixture of fixtures) {
      try {
        await fixture.session.cleanup();
      } catch (error) {
        audit.failureCategory ??= "fixture_cleanup_failed";
        testError ??= error;
      }
    }
    audit.cleanupConfirmed = await verifyCleanup(fixtures).catch(() => false);
    if (!audit.cleanupConfirmed) audit.failureCategory ??= "cleanup_unconfirmed";
    audit.daemonLog = await retainDaemonLog(audit.daemonHome, directory);
    if (!audit.daemonLog) audit.failureCategory ??= "daemon_log_unavailable";
    audit.completed =
      testError === null &&
      audit.failureCategory === null &&
      audit.cleanupConfirmed &&
      audit.daemonLog !== null &&
      audit.screenshots.length === 4 &&
      audit.heldAcknowledgement !== null &&
      audit.parentArchivedUnconfirmedCount === 1 &&
      audit.requestCountAfterCheck === (audit.requestCountBefore ?? -2) + 1;
    await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  }
  if (testError) throw testError;
  expect(audit.completed).toBe(true);
});
