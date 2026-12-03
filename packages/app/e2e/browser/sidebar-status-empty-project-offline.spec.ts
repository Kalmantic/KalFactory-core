import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload, addOfflineHostAndReload } from "../support/helpers/hosts";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { connectSeedClient, type SeedDaemonClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { createTempGitRepo, resolveTempRoot } from "../support/helpers/workspace";

const SECONDARY_HOST_ID = "status-empty-project-secondary";
const UNSELECTED_HOST_ID = "status-empty-project-unselected";
type Selection = "all-host" | "multi-selected" | "single-selected";
interface Viewport {
  name: "wide" | "compact";
  width: number;
  height: number;
}

async function openSidebar(page: Page): Promise<void> {
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") await toggle.click();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  return { name, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function captureDiagnostic(page: Page, testInfo: TestInfo, name: string) {
  try {
    return await capture(page, testInfo, name);
  } catch {
    return null;
  }
}

function selectedHostIdsFor(
  selection: Selection,
  primaryHostId: string,
  secondaryHostId: string,
): string[] {
  if (selection === "all-host") return [];
  if (selection === "single-selected") return [secondaryHostId];
  return [primaryHostId, secondaryHostId];
}

async function hostObservation(page: Page, serverId: string) {
  return page.evaluate((hostId) => {
    const raw = localStorage.getItem("sidebar-view");
    const sidebarView = raw
      ? (JSON.parse(raw) as { state?: { groupMode?: string; hostFilters?: string[] } }).state
      : null;
    const runtime = (
      window as typeof window & {
        __openkalsHostRuntimeStore?: {
          getHosts: () => Array<{ serverId: string; connections: Array<{ id: string }> }>;
          getSnapshot: (id: string) => {
            connectionStatus: string;
            connectionEpoch: number;
            probeByConnectionId: Map<string, { status: string }>;
          } | null;
          isRetryingConnection: (id: string) => boolean;
        };
      }
    ).__openkalsHostRuntimeStore;
    const snapshot = runtime?.getSnapshot(hostId);
    const host = runtime?.getHosts().find((item) => item.serverId === hostId);
    return {
      groupMode: sidebarView?.groupMode ?? null,
      hostFilters: sidebarView?.hostFilters ?? null,
      connectionStatus: snapshot?.connectionStatus ?? null,
      connectionEpoch: snapshot?.connectionEpoch ?? null,
      retrying: runtime?.isRetryingConnection(hostId) ?? null,
      connectionProbes: host?.connections.map((connection) => ({
        id: connection.id,
        status: snapshot?.probeByConnectionId.get(connection.id)?.status ?? null,
      })),
    };
  }, serverId);
}

function hostUnavailable(observation: Awaited<ReturnType<typeof hostObservation>>): boolean {
  if (observation.connectionStatus === "offline" || observation.connectionStatus === "error") {
    return true;
  }
  return (
    observation.connectionStatus === "connecting" &&
    observation.connectionProbes !== undefined &&
    observation.connectionProbes.length > 0 &&
    observation.connectionProbes.every((probe) => probe.status === "unavailable")
  );
}

async function runEmptyProjectOfflineCell(
  page: Page,
  testInfo: TestInfo,
  selection: Selection,
  viewport: Viewport,
): Promise<void> {
  const root = path.resolve(process.cwd(), "../..");
  const sourcePath = "packages/app/e2e/browser/sidebar-status-empty-project-offline.spec.ts";
  const audit = {
    schemaVersion: 1,
    surface: "status-grouped existing empty project with selected host offline",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }).toString().trim(),
    testSourceSha256: createHash("sha256")
      .update(await readFile(path.join(root, sourcePath)))
      .digest("hex"),
    productSourceSha256: createHash("sha256")
      .update(
        await readFile(
          path.join(root, "packages/app/src/components/sidebar/sidebar-status-list.tsx"),
        ),
      )
      .digest("hex"),
    selection,
    viewport,
    primaryPort: Number(getE2EDaemonPort()),
    secondaryPort: null as number | null,
    primaryHome: process.env.E2E_OPENKALS_HOME ?? null,
    secondaryHome: null as string | null,
    project: null as null | { id: string; path: string; displayName: string },
    selectedHostIds: [] as string[],
    projectModeRowVisibleBeforeStatus: false,
    onlineBeforeDrop: null as null | Awaited<ReturnType<typeof hostObservation>>,
    unavailableAfterDrop: null as null | Awaited<ReturnType<typeof hostObservation>>,
    secondaryWorkspaceResponsesBeforeDrop: 0,
    workspaceRequestsBeforeDrop: 0,
    requests: null as null | { beforeDrop: number; beforeRecovery: number; afterRecovery: number },
    screenshots: {} as Record<string, { name: string; sha256: string }>,
    completed: false,
    failure: null as string | null,
    cleanupErrors: [] as string[],
  };
  expect(audit.primaryPort).not.toBe(6767);
  let repo: Awaited<ReturnType<typeof createTempGitRepo>> | null = null;
  let secondary: IsolatedHostDaemon | null = null;
  let client: SeedDaemonClient | null = null;
  let projectId: string | null = null;

  try {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    repo = await createTempGitRepo("status-empty-project-");
    const secondaryHome = await mkdtemp(path.join(await resolveTempRoot(), "status-empty-host-"));
    secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID, {
      openkalsHome: secondaryHome,
      preserveHome: Boolean(process.env.OPENKALS_E2E_TEMP_ROOT?.trim()),
    });
    audit.secondaryPort = secondary.port;
    audit.secondaryHome = secondary.openkalsHome;
    const secondaryHostId = secondary.serverId;
    expect(secondary.port).not.toBe(6767);
    client = await connectSeedClient({ port: secondary.port });
    const created = await client.addProject(repo.path);
    expect(created.error).toBeNull();
    expect(created.project).not.toBeNull();
    projectId = created.project!.projectId;
    audit.project = {
      id: projectId,
      path: repo.path,
      displayName: created.project!.projectDisplayName,
    };
    expect(
      (await client.listProjects()).projects.some((project) => project.projectId === projectId),
    ).toBe(true);
    expect((await client.fetchWorkspaces({ filter: { projectId } })).entries).toEqual([]);

    await page.goto("/");
    const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
    await addConnectedHostAndReload(page, {
      serverId: secondaryHostId,
      label: "Build Mac",
      port: secondary.port,
      primaryLabel: "Studio",
    });
    await gate.waitForServerMessage("project.list.response");
    await gate.waitForServerMessage("fetch_workspaces_response");
    await expect
      .poll(async () => (await hostObservation(page, secondaryHostId)).connectionStatus)
      .toBe("online");
    await openSidebar(page);
    const projectRow = page
      .locator('[data-testid^="sidebar-project-row-"]')
      .filter({ hasText: created.project!.projectDisplayName });
    await expect(projectRow).toBeVisible({ timeout: 30_000 });
    const projectRowTestId = await projectRow.getAttribute("data-testid");
    expect(projectRowTestId).not.toBeNull();
    const projectViewKey = projectRowTestId!.replace("sidebar-project-row-", "");
    const newWorkspaceRow = page.getByTestId(`sidebar-project-new-workspace-row-${projectViewKey}`);
    await expect(newWorkspaceRow).toBeVisible();
    await expect(newWorkspaceRow).toContainText("New workspace");
    audit.projectModeRowVisibleBeforeStatus = true;

    if (selection === "multi-selected") {
      await addOfflineHostAndReload(page, {
        serverId: UNSELECTED_HOST_ID,
        label: "Unselected Mac",
      });
      await gate.waitForServerMessage("fetch_workspaces_response", 2);
      await expect
        .poll(async () => (await hostObservation(page, secondaryHostId)).connectionStatus)
        .toBe("online");
      await openSidebar(page);
      await expect(projectRow).toBeVisible();
    }
    audit.selectedHostIds = selectedHostIdsFor(selection, getServerId(), secondaryHostId);
    await page.addInitScript((hostFilters) => {
      localStorage.setItem(
        "sidebar-view",
        JSON.stringify({
          state: {
            groupMode: "status",
            hostFilters,
            projectFilters: [],
            labelFilter: { labels: [] },
          },
          version: 6,
        }),
      );
    }, audit.selectedHostIds);
    await page.evaluate(() => {
      const nonce = localStorage.getItem("@openkals:e2e-seed-nonce");
      if (!nonce) throw new Error("Expected the e2e seed nonce before status-grouped reload.");
      localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
    });
    await page.reload();
    await openSidebar(page);
    await expect(page.getByTestId("sidebar-status-list-scroll")).toBeVisible();
    await expect(page.getByTestId("sidebar-project-workspace-list-scroll")).toHaveCount(0);
    await gate.waitForServerMessage(
      "fetch_workspaces_response",
      selection === "multi-selected" ? 3 : 2,
    );
    await expect
      .poll(async () => await hostObservation(page, secondaryHostId))
      .toMatchObject({
        groupMode: "status",
        hostFilters: audit.selectedHostIds,
        connectionStatus: "online",
      });
    audit.onlineBeforeDrop = await hostObservation(page, secondaryHostId);
    audit.secondaryWorkspaceResponsesBeforeDrop = selection === "multi-selected" ? 3 : 2;
    const workspaceRows = page.locator('[data-testid^="sidebar-workspace-row-"]');
    const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
    const allNotices = page.getByTestId("sidebar-host-offline").filter({ visible: true });
    await expect(workspaceRows).toHaveCount(0);
    await expect(empty).toHaveCount(0);
    await expect(allNotices).toHaveCount(0);
    await expect
      .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
      .toBeGreaterThan(0);
    expect(
      (await client.listProjects()).projects.some((project) => project.projectId === projectId),
    ).toBe(true);
    expect((await client.fetchWorkspaces({ filter: { projectId } })).entries).toEqual([]);
    const beforeDrop = gate.getClientRequestCount("fetch_workspaces_request");
    audit.workspaceRequestsBeforeDrop = beforeDrop;
    await gate.drop();
    await expect
      .poll(async () => hostUnavailable(await hostObservation(page, secondaryHostId)), {
        timeout: 30_000,
      })
      .toBe(true);
    audit.unavailableAfterDrop = await hostObservation(page, secondaryHostId);

    const notice =
      selection === "single-selected" ? allNotices : allNotices.filter({ hasText: "Build Mac" });
    const retry = notice.getByRole("button", {
      name: selection === "single-selected" ? "Retry" : "Retry: Build Mac",
    });
    const unselectedNotice = allNotices.filter({ hasText: "Unselected Mac" });
    try {
      await expect(notice).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      audit.screenshots.red = await capture(
        page,
        testInfo,
        `${selection}-${viewport.name}-red.png`,
      );
      throw error;
    }
    await expect(allNotices).toHaveCount(1);
    await expect(notice).toContainText(
      selection === "single-selected" ? "Host offline" : "Build Mac is offline",
    );
    if (selection === "single-selected") await expect(notice).not.toContainText("Build Mac");
    await expect(retry).toBeVisible();
    await expect(notice).toBeInViewport({ ratio: 1 });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(unselectedNotice).toHaveCount(0);
    await expect(empty).toHaveCount(0);
    await expect(
      page.getByText("No Factories yet", { exact: true }).filter({ visible: true }),
    ).toHaveCount(0);
    await expect(workspaceRows).toHaveCount(0);
    audit.screenshots.offline = await capture(
      page,
      testInfo,
      `${selection}-${viewport.name}-offline.png`,
    );
    const beforeRecovery = gate.getClientRequestCount("fetch_workspaces_request");

    await retry.click();
    await expect(notice).toBeVisible();
    gate.restoreFresh();
    await expect(allNotices).toHaveCount(0, { timeout: 60_000 });
    await expect(empty).toHaveCount(0);
    await expect(workspaceRows).toHaveCount(0);
    await expect
      .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
      .toBeGreaterThan(beforeRecovery);
    expect(
      (await client.listProjects()).projects.some((project) => project.projectId === projectId),
    ).toBe(true);
    expect((await client.fetchWorkspaces({ filter: { projectId } })).entries).toEqual([]);
    audit.requests = {
      beforeDrop,
      beforeRecovery,
      afterRecovery: gate.getClientRequestCount("fetch_workspaces_request"),
    };
    audit.screenshots.recovered = await capture(
      page,
      testInfo,
      `${selection}-${viewport.name}-recovered.png`,
    );
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (!audit.screenshots.red) {
      const diagnostic = await captureDiagnostic(
        page,
        testInfo,
        `${selection}-${viewport.name}-diagnostic.png`,
      );
      if (diagnostic) audit.screenshots.diagnostic = diagnostic;
    }
    throw error;
  } finally {
    if (client) {
      if (projectId) {
        await client.removeProject(projectId).catch((error) => {
          audit.cleanupErrors.push(`removeProject: ${String(error)}`);
        });
      }
      await client.close().catch((error) => {
        audit.cleanupErrors.push(`client.close: ${String(error)}`);
      });
    }
    if (secondary) {
      await secondary.close().catch((error) => {
        audit.cleanupErrors.push(`secondary.close: ${String(error)}`);
      });
    }
    if (repo) {
      await repo.cleanup().catch((error) => {
        audit.cleanupErrors.push(`repo.cleanup: ${String(error)}`);
      });
    }
    await writeFile(
      testInfo.outputPath(`${selection}-${viewport.name}-audit.json`),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
  expect(audit.cleanupErrors).toEqual([]);
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  for (const selection of ["all-host", "multi-selected"] as const) {
    test(`status-grouped existing empty project keeps ${selection} offline notice at ${viewport.name} width`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(180_000);
      await runEmptyProjectOfflineCell(page, testInfo, selection, viewport);
    });
  }
}

test("status-grouped existing empty project keeps one generic single-selected offline notice", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await runEmptyProjectOfflineCell(page, testInfo, "single-selected", {
    name: "wide",
    width: 1280,
    height: 800,
  });
});
