import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { openSessions } from "../support/helpers/archive-tab";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { connectSeedClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";

const TITLE = "Cold compact archive recovery";
const SOURCE_FILES = [
  "packages/app/e2e/browser/agent-archive-cold-compact-route.spec.ts",
  "packages/app/src/app/h/[serverId]/agent/[agentId].tsx",
  "packages/app/src/utils/host-routes.ts",
  "packages/app/src/hooks/use-archive-agent.ts",
  "packages/app/src/components/archive-agent-failure-alert.tsx",
  "packages/app/src/panels/agent-panel.tsx",
  "packages/app/e2e/support/helpers/daemon-websocket-gate.ts",
] as const;

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function capture(page: Page, directory: string, name: string) {
  const bytes = await page.screenshot({ path: path.join(directory, name) });
  return { name, bytes: bytes.length, sha256: hash(bytes) };
}

async function visibleActionPaint(action: ReturnType<Page["getByRole"]>) {
  return action.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      x: rect.x,
      y: rect.y,
      right: rect.right,
      bottom: rect.bottom,
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      withinViewport:
        rect.x >= 0 &&
        rect.y >= 0 &&
        rect.right <= window.innerWidth &&
        rect.bottom <= window.innerHeight,
    };
  });
}

async function openCompactHistory(page: Page) {
  const menu = page.getByRole("button", { name: "Open menu", exact: true });
  await expect(menu).toBeVisible({ timeout: 30_000 });
  await menu.click();
  await openSessions(page);
  await expect(page.getByTestId("sidebar-close")).toBeHidden({ timeout: 15_000 });
}

async function publicArchivedAt(
  client: Awaited<ReturnType<typeof connectSeedClient>>,
  agentId: string,
) {
  const result = await client.fetchAgent({ agentId });
  if (!result || result.agent.id !== agentId) throw new Error("Public agent identity unavailable");
  return result.agent.archivedAt ?? null;
}

// A single cold renderer and archive lifecycle keep route, focus, and cleanup evidence correlated.
// eslint-disable-next-line complexity
test("cold compact agent URL retains same-agent refusal across History and Panel", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const artifactRoot = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  if (!artifactRoot) throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
  const directory = path.join(artifactRoot, "agent-archive-cold-compact-route");
  await mkdir(directory, { recursive: true });
  const repoRoot = path.resolve(process.cwd(), "../..");
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      SOURCE_FILES.map(async (file) => [file, hash(await readFile(path.join(repoRoot, file)))]),
    ),
  );
  const audit = {
    schemaVersion: 1,
    scope: "same-renderer cold compact agent URL, confirmed archive refusal, and explicit retry",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim(),
    sourceSha256,
    viewport: { width: 390, height: 844, theme: "dark", uiBaseFontSize: 21 },
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    projectId: null as string | null,
    workspaceId: null as string | null,
    agentId: null as string | null,
    directUrl: null as string | null,
    resolvedUrl: null as string | null,
    routeWarnings: [] as string[],
    loadCountAfterResolution: null as number | null,
    loadCountAfterNavigation: null as number | null,
    firstRequestId: null as string | null,
    retryRequestId: null as string | null,
    publicArchivedAtBefore: null as string | null,
    publicArchivedAtAfterRefusal: null as string | null,
    publicArchivedAtAfterRetry: null as string | null,
    history: {
      alertCount: null as number | null,
      retryPaint: null as Awaited<ReturnType<typeof visibleActionPaint>> | null,
      dismissPaint: null as Awaited<ReturnType<typeof visibleActionPaint>> | null,
      tabStepsToRetry: null as number | null,
    },
    panelAlertCount: null as number | null,
    requestCountBeforeNavigation: null as number | null,
    requestCountAfterNavigation: null as number | null,
    requestCountAfterRetry: null as number | null,
    screenshots: [] as Array<Awaited<ReturnType<typeof capture>>>,
    cleanup: {
      agentArchivedAt: null as string | null,
      archiveAction: null as null | "already_archived" | "archived_for_cleanup",
      projectAbsent: false,
      workspaceAbsent: false,
      repoAbsent: false,
      daemonLog: null as null | { bytes: number; sha256: string },
    },
    failureCategory: null as string | null,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  let fixture: Awaited<ReturnType<typeof seedMockAgentWorkspace>> | null = null;
  let gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>> | null = null;
  let held = false;
  let loadCount = 0;
  let failure: unknown = null;
  page.on("load", () => {
    loadCount += 1;
  });
  page.on("console", (message) => {
    if (message.text().includes("[Layout children]") || message.text().includes("No route named")) {
      audit.routeWarnings.push("unmatched_route_warning");
    }
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "dark", uiBaseFontSize: 21 }),
      );
    });
    gate = await installDaemonWebSocketGate(page);
    fixture = await seedMockAgentWorkspace({ repoPrefix: "cold-compact-archive-", title: TITLE });
    await fixture.client.waitForAgentUpsert(
      fixture.agentId,
      (agent) => agent.status === "idle",
      15_000,
    );
    audit.agentId = fixture.agentId;
    audit.workspaceId = fixture.workspaceId;
    const workspace = (await fixture.client.fetchWorkspaces()).entries.find(
      (entry) => entry.id === fixture?.workspaceId,
    );
    if (!workspace) throw new Error("Seeded workspace is absent from public listing");
    audit.projectId = workspace.projectId;
    audit.publicArchivedAtBefore = await publicArchivedAt(fixture.client, fixture.agentId);
    expect(audit.publicArchivedAtBefore).toBeNull();

    const directUrl = buildHostAgentDetailRoute(getServerId(), fixture.agentId);
    expect(directUrl).toContain(`/agent/${fixture.agentId}`);
    expect(directUrl).not.toContain("/workspace/");
    audit.directUrl = directUrl;
    await page.goto(directUrl, { waitUntil: "commit" });
    await page.waitForURL(
      (url) =>
        url.pathname.includes(`/workspace/${fixture!.workspaceId}`) &&
        !url.searchParams.has("open"),
      { timeout: 60_000, waitUntil: "commit" },
    );
    audit.resolvedUrl = page.url();
    await expect(
      page.getByText(TITLE, { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible({ timeout: 30_000 });
    const composer = page.getByTestId("message-input-root").filter({ visible: true });
    await expect(composer).toHaveCount(1);
    await expect(composer.locator("textarea[data-composer-input]")).toBeEditable();
    await expect(page.getByRole("button", { name: "Open menu", exact: true })).toBeVisible();
    audit.loadCountAfterResolution = loadCount;
    audit.screenshots.push(await capture(page, directory, "cold-agent-url-resolved.png"));
    expect(audit.routeWarnings).toHaveLength(0);

    await openCompactHistory(page);
    const row = page.locator('[data-testid^="agent-row-"]').filter({ hasText: TITLE }).first();
    await expect(row).toBeVisible();
    const bounds = await row.boundingBox();
    if (!bounds) throw new Error("History row lacks bounds for long-press");
    gate.holdNextClientRequest("archive_agent_request");
    const baseline = gate.getClientRequestCount("archive_agent_request");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
    await expect
      .poll(() => gate?.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
      .toBe(baseline + 1);
    await gate.waitForHeldClientRequest();
    held = true;
    const request = gate.getClientRequests("archive_agent_request").at(-1);
    if (
      request?.agentId !== fixture.agentId ||
      typeof request.requestId !== "string" ||
      !request.requestId
    ) {
      throw new Error("Held archive request lacks selected-agent correlation");
    }
    audit.firstRequestId = request.requestId;
    expect(await publicArchivedAt(fixture.client, fixture.agentId)).toBeNull();
    await page.goBack({ waitUntil: "commit" });
    await expect(page).toHaveURL(new RegExp(`/workspace/${fixture.workspaceId}`));
    const rejected = gate.rejectHeldArchiveRequest({ code: "access_denied" });
    held = false;
    expect(rejected).toEqual({ requestId: request.requestId, agentId: fixture.agentId });
    await expect(page.getByTestId("agent-archiving-overlay")).toBeHidden({ timeout: 10_000 });
    audit.publicArchivedAtAfterRefusal = await publicArchivedAt(fixture.client, fixture.agentId);
    expect(audit.publicArchivedAtAfterRefusal).toBeNull();
    await expect(composer.locator("textarea[data-composer-input]")).toBeEditable();
    const panelAlert = page
      .getByTestId(`archive-agent-failure-${fixture.agentId}`)
      .filter({ visible: true });
    await expect(panelAlert).toHaveCount(1);
    await expect(panelAlert.getByRole("button", { name: "Retry" })).toBeEnabled();
    await expect(panelAlert.getByRole("button", { name: "Dismiss" })).toBeEnabled();
    audit.screenshots.push(await capture(page, directory, "compact-panel-refusal.png"));

    await openCompactHistory(page);
    const alerts = page
      .getByTestId(`archive-agent-failure-${fixture.agentId}`)
      .filter({ visible: true });
    await expect(alerts).toHaveCount(1);
    audit.history.alertCount = await alerts.count();
    const historyAlert = alerts.first();
    const historyRetry = historyAlert.getByRole("button", { name: "Retry", exact: true });
    const historyDismiss = historyAlert.getByRole("button", { name: "Dismiss", exact: true });
    await expect(historyRetry).toBeEnabled();
    await expect(historyDismiss).toBeEnabled();
    audit.history.retryPaint = await visibleActionPaint(historyRetry);
    audit.history.dismissPaint = await visibleActionPaint(historyDismiss);
    expect(audit.history.retryPaint.withinViewport).toBe(true);
    expect(audit.history.dismissPaint.withinViewport).toBe(true);
    audit.requestCountBeforeNavigation = gate.getClientRequestCount("archive_agent_request");
    for (let step = 1; step <= 60; step += 1) {
      await page.keyboard.press("Tab");
      if (await historyRetry.evaluate((element) => element === document.activeElement)) {
        audit.history.tabStepsToRetry = step;
        break;
      }
    }
    expect(audit.history.tabStepsToRetry).not.toBeNull();
    await expect(historyRetry).toBeFocused();
    audit.screenshots.push(await capture(page, directory, "compact-history-retry-focus.png"));
    await page.keyboard.press("Tab");
    await expect(historyDismiss).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(historyRetry).toBeFocused();
    expect(gate.getClientRequestCount("archive_agent_request")).toBe(baseline + 1);
    expect(await publicArchivedAt(fixture.client, fixture.agentId)).toBeNull();

    await page.goBack({ waitUntil: "commit" });
    await expect(page).toHaveURL(new RegExp(`/workspace/${fixture.workspaceId}`));
    await expect(
      page.getByText(TITLE, { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible();
    await expect(composer.locator("textarea[data-composer-input]")).toBeEditable();
    const restoredAlert = page
      .getByTestId(`archive-agent-failure-${fixture.agentId}`)
      .filter({ visible: true });
    await expect(restoredAlert).toHaveCount(1);
    audit.panelAlertCount = await restoredAlert.count();
    const retry = restoredAlert.getByRole("button", { name: "Retry", exact: true });
    const dismiss = restoredAlert.getByRole("button", { name: "Dismiss", exact: true });
    await expect(retry).toBeInViewport();
    await expect(dismiss).toBeInViewport();
    audit.requestCountAfterNavigation = gate.getClientRequestCount("archive_agent_request");
    expect(audit.requestCountAfterNavigation).toBe(baseline + 1);
    audit.loadCountAfterNavigation = loadCount;
    expect(audit.loadCountAfterNavigation).toBe(audit.loadCountAfterResolution);
    expect(audit.routeWarnings).toHaveLength(0);
    audit.screenshots.push(await capture(page, directory, "compact-panel-refusal-restored.png"));
    let panelRetryFocused = false;
    for (let step = 1; step <= 60; step += 1) {
      await page.keyboard.press("Tab");
      if (await retry.evaluate((element) => element === document.activeElement)) {
        panelRetryFocused = true;
        break;
      }
    }
    expect(panelRetryFocused).toBe(true);
    await page.keyboard.press("Enter");
    await expect
      .poll(() => gate?.getClientRequestCount("archive_agent_request"), { timeout: 10_000 })
      .toBe(baseline + 2);
    const retryRequest = gate.getClientRequests("archive_agent_request").at(-1);
    expect(retryRequest?.agentId).toBe(fixture.agentId);
    if (typeof retryRequest?.requestId !== "string" || !retryRequest.requestId) {
      throw new Error("Explicit retry lacks request ID");
    }
    expect(retryRequest.requestId).not.toBe(request.requestId);
    audit.retryRequestId = retryRequest.requestId;
    audit.requestCountAfterRetry = gate.getClientRequestCount("archive_agent_request");
    await expect
      .poll(() => publicArchivedAt(fixture!.client, fixture!.agentId), { timeout: 15_000 })
      .not.toBeNull();
    audit.publicArchivedAtAfterRetry = await publicArchivedAt(fixture.client, fixture.agentId);
    await expect(restoredAlert).toBeHidden();
    audit.screenshots.push(await capture(page, directory, "compact-after-explicit-retry.png"));
  } catch (error) {
    audit.failureCategory = audit.firstRequestId
      ? "compact_refusal_or_recovery_oracle"
      : "cold_route_or_setup";
    failure = error;
  } finally {
    if (held && gate) {
      try {
        gate.discardHeldClientRequest();
      } catch {
        audit.failureCategory ??= "held_request_discard_failed";
      }
    }
    if (fixture) {
      try {
        const archivedAt = await publicArchivedAt(fixture.client, fixture.agentId);
        if (archivedAt === null) {
          const result = await fixture.client.archiveAgent(fixture.agentId);
          audit.cleanup.agentArchivedAt = result.archivedAt;
          audit.cleanup.archiveAction = "archived_for_cleanup";
        } else {
          audit.cleanup.agentArchivedAt = archivedAt;
          audit.cleanup.archiveAction = "already_archived";
        }
      } catch {
        audit.failureCategory ??= "agent_cleanup_archive_failed";
      }
      try {
        await fixture.cleanup();
        const observer = await connectSeedClient();
        try {
          audit.cleanup.projectAbsent = !(await observer.listProjects()).projects.some(
            (project) => project.projectId === audit.projectId,
          );
          audit.cleanup.workspaceAbsent = !(await observer.fetchWorkspaces()).entries.some(
            (workspace) => workspace.id === fixture?.workspaceId,
          );
        } finally {
          await observer.close();
        }
        audit.cleanup.repoAbsent = await access(fixture.cwd).then(
          () => false,
          () => true,
        );
      } catch {
        audit.failureCategory ??= "fixture_cleanup_unconfirmed";
      }
    }
    if (audit.daemonHome) {
      try {
        const destination = path.join(directory, "isolated-daemon.log");
        await copyFile(path.join(audit.daemonHome, "daemon.log"), destination);
        const bytes = await readFile(destination);
        audit.cleanup.daemonLog = { bytes: bytes.length, sha256: hash(bytes) };
      } catch {
        audit.failureCategory ??= "daemon_log_unavailable";
      }
    }
    audit.completed =
      failure === null &&
      audit.failureCategory === null &&
      audit.publicArchivedAtAfterRetry !== null &&
      audit.cleanup.archiveAction === "already_archived" &&
      audit.cleanup.projectAbsent &&
      audit.cleanup.workspaceAbsent &&
      audit.cleanup.repoAbsent &&
      Boolean(audit.cleanup.daemonLog?.bytes);
    await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  }
  if (failure) throw failure;
  expect(audit.completed).toBe(true);
});
