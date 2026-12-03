import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";

const SECONDARY_HOST_ID = "factory-selected-cold-zero-secondary";
const SECONDARY_LABEL = "Build Mac";

async function sourceBinding(pluginRoot: string) {
  const hostRoot = path.resolve(process.cwd(), "../..");
  const hash = async (file: string) =>
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
  return {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: hostRoot,
      encoding: "utf8",
    }).trim(),
    pluginRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: pluginRoot,
      encoding: "utf8",
    }).trim(),
    sourceSha256: {
      spec: await hash(
        path.join(
          hostRoot,
          "packages/app/e2e/browser/software-factory-selected-host-cold-zero.local.spec.ts",
        ),
      ),
      emptyState: await hash(
        path.join(hostRoot, "packages/app/src/components/sidebar/empty-states.tsx"),
      ),
      pluginManifest: await hash(path.join(pluginRoot, "openkals-plugin.json")),
    },
  };
}

function observeSidebarHosts(page: Page, primaryServerId: string, selectedServerId: string) {
  return page.evaluate(
    ({ primaryHostId, selectedHostId }) => {
      const raw = localStorage.getItem("sidebar-view");
      const view = raw
        ? (
            JSON.parse(raw) as {
              state?: {
                groupMode?: string;
                hostFilters?: string[];
                projectFilters?: string[];
                labelFilter?: { labels?: string[] };
              };
            }
          ).state
        : null;
      const runtime = (
        window as typeof window & {
          __openkalsHostRuntimeStore?: {
            getHosts: () => Array<{ serverId: string; connections: Array<{ id: string }> }>;
            getSnapshot: (serverId: string) => {
              connectionStatus: string;
              connectionEpoch: number;
              probeByConnectionId: Map<string, { status: string }>;
            } | null;
          };
        }
      ).__openkalsHostRuntimeStore;
      const selectedHost = runtime?.getHosts().find((host) => host.serverId === selectedHostId);
      const selectedSnapshot = runtime?.getSnapshot(selectedHostId);
      return {
        view,
        registeredHostIds: runtime?.getHosts().map((host) => host.serverId) ?? [],
        primaryStatus: runtime?.getSnapshot(primaryHostId)?.connectionStatus ?? null,
        selectedStatus: selectedSnapshot?.connectionStatus ?? null,
        selectedEpoch: selectedSnapshot?.connectionEpoch ?? null,
        selectedProbes:
          selectedHost?.connections.map((connection) => ({
            id: connection.id,
            status: selectedSnapshot?.probeByConnectionId.get(connection.id)?.status ?? null,
          })) ?? [],
      };
    },
    { primaryHostId: primaryServerId, selectedHostId: selectedServerId },
  );
}

async function showSidebar(page: Page) {
  const menu = page.getByTestId("menu-button");
  await expect(menu).toBeVisible();
  if ((await menu.getAttribute("aria-label")) === "Open menu") await menu.click();
  await expect(page.getByTestId("sidebar-project-workspace-list-scroll")).toBeVisible();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  test(`single-selected cold zero-project host defers empty Factory action at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const root = process.env.OPENKALS_E2E_TEMP_ROOT;
    if (!root) throw new Error("OPENKALS_E2E_TEMP_ROOT is required for retained evidence");
    const primaryPort = Number(getE2EDaemonPort());
    const primaryHostId = getServerId();
    const pluginRoot = pairedFactoryPluginRoot();
    const audit = {
      schemaVersion: 1,
      surface: "project-mode single-selected cold zero-project host",
      viewport,
      ...(await sourceBinding(pluginRoot)),
      primaryPort,
      primaryHostId,
      primaryHome: process.env.E2E_OPENKALS_HOME ?? null,
      secondaryPort: null as number | null,
      secondaryHostId: SECONDARY_HOST_ID,
      secondaryHome: path.join(root, `selected-cold-zero-secondary-${viewport.name}`),
      publicZeroProjectsBefore: false,
      publicZeroWorkspacesBefore: false,
      offline: null as null | Awaited<ReturnType<typeof observeSidebarHosts>>,
      blockedRetry: null as null | Awaited<ReturnType<typeof observeSidebarHosts>>,
      recovered: null as null | Awaited<ReturnType<typeof observeSidebarHosts>>,
      browserWorkspaceRequests: { offline: 0, afterBlockedRetry: 0, recovered: 0 },
      screenshots: [] as Array<Awaited<ReturnType<typeof capture>>>,
      completed: false,
      failure: null as string | null,
      cleanupAttemptCompleted: false,
      cleanupErrors: [] as string[],
      logCopyErrors: [] as string[],
    };
    expect(primaryPort).toBeGreaterThan(0);
    expect(primaryPort).not.toBe(6767);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID, {
      openkalsHome: audit.secondaryHome,
      preserveHome: true,
    });
    audit.secondaryPort = secondary.port;
    expect(secondary.port).not.toBe(6767);
    const secondaryClient = await connectNewWorkspaceDaemonClient({
      port: secondary.port,
      ownProjects: false,
    });
    const originalConfig = await secondaryClient.getDaemonConfig();

    try {
      audit.publicZeroProjectsBefore = (await secondaryClient.listProjects()).projects.length === 0;
      audit.publicZeroWorkspacesBefore =
        (await secondaryClient.fetchWorkspaces()).entries.length === 0;
      expect(audit.publicZeroProjectsBefore).toBe(true);
      expect(audit.publicZeroWorkspacesBefore).toBe(true);
      await secondaryClient.patchDaemonConfig({ pluginsEnabled: true });
      await secondaryClient.installDirectoryPlugin(pluginRoot);

      await page.goto("/");
      const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
      await gate.drop();
      await addConnectedHostAndReload(page, {
        serverId: secondary.serverId,
        label: SECONDARY_LABEL,
        port: secondary.port,
        primaryLabel: "Studio",
      });
      await page.addInitScript((hostId) => {
        localStorage.setItem(
          "sidebar-view",
          JSON.stringify({
            state: {
              groupMode: "project",
              hostFilters: [hostId],
              projectFilters: [],
              labelFilter: { labels: [] },
            },
            version: 6,
          }),
        );
      }, secondary.serverId);
      await page.evaluate(() => {
        const nonce = localStorage.getItem("@openkals:e2e-seed-nonce");
        if (!nonce) throw new Error("Expected e2e seed nonce before selected-filter reload");
        localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
      });
      await page.reload();
      await showSidebar(page);

      const notice = page.getByTestId("sidebar-host-offline").filter({ visible: true });
      const retry = notice.getByRole("button", { name: "Retry", exact: true });
      const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
      const loading = page.getByTestId("sidebar-project-loading-state").filter({ visible: true });
      const projectRows = page.locator('[data-testid^="sidebar-project-row-"]');
      const workspaceRows = page.locator('[data-testid^="sidebar-workspace-row-"]');
      await expect
        .poll(async () => observeSidebarHosts(page, primaryHostId, secondary.serverId))
        .toEqual(
          expect.objectContaining({
            view: expect.objectContaining({
              groupMode: "project",
              hostFilters: [secondary.serverId],
              projectFilters: [],
              labelFilter: { labels: [] },
            }),
            primaryStatus: "online",
          }),
        );
      await expect(notice).toHaveCount(1, { timeout: 30_000 });
      await expect(notice).toContainText("Host offline");
      await expect(notice).not.toContainText(SECONDARY_LABEL);
      await expect(retry).toBeVisible();
      await expect(retry).toBeInViewport({ ratio: 1 });
      await expect(empty).toHaveCount(0);
      await expect(loading).toHaveCount(0);
      await expect(projectRows).toHaveCount(0);
      await expect(workspaceRows).toHaveCount(0);
      await expect(page.getByText("No Factories yet", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "New Factory" })).toHaveCount(0);
      audit.offline = await observeSidebarHosts(page, primaryHostId, secondary.serverId);
      expect(audit.offline.registeredHostIds).toContain(primaryHostId);
      expect(audit.offline.registeredHostIds).toContain(secondary.serverId);
      expect(["offline", "error", "connecting"]).toContain(audit.offline.selectedStatus);
      audit.browserWorkspaceRequests.offline = gate.getClientRequestCount(
        "fetch_workspaces_request",
      );
      expect(audit.browserWorkspaceRequests.offline).toBe(0);
      audit.screenshots.push(
        await capture(page, testInfo, `selected-cold-zero-${viewport.name}-offline.png`),
      );

      await retry.click();
      await expect(notice).toHaveCount(1, { timeout: 30_000 });
      await expect(retry).toBeVisible({ timeout: 30_000 });
      await expect(empty).toHaveCount(0);
      await expect(loading).toHaveCount(0);
      audit.blockedRetry = await observeSidebarHosts(page, primaryHostId, secondary.serverId);
      audit.browserWorkspaceRequests.afterBlockedRetry = gate.getClientRequestCount(
        "fetch_workspaces_request",
      );
      expect(audit.browserWorkspaceRequests.afterBlockedRetry).toBe(0);
      audit.screenshots.push(
        await capture(page, testInfo, `selected-cold-zero-${viewport.name}-retry-blocked.png`),
      );

      gate.restoreFresh();
      await expect
        .poll(
          async () =>
            (await observeSidebarHosts(page, primaryHostId, secondary.serverId)).selectedStatus,
          {
            timeout: 60_000,
          },
        )
        .toBe("online");
      await gate.waitForServerMessage("fetch_workspaces_response");
      await expect(notice).toHaveCount(0, { timeout: 60_000 });
      await expect(empty).toBeVisible({ timeout: 60_000 });
      await expect(empty).toContainText("No Factories yet");
      await expect(empty.getByRole("button", { name: "New Factory" })).toBeVisible();
      await expect(projectRows).toHaveCount(0);
      await expect(workspaceRows).toHaveCount(0);
      audit.recovered = await observeSidebarHosts(page, primaryHostId, secondary.serverId);
      expect(audit.recovered.view?.hostFilters).toEqual([secondary.serverId]);
      audit.browserWorkspaceRequests.recovered = gate.getClientRequestCount(
        "fetch_workspaces_request",
      );
      expect(audit.browserWorkspaceRequests.recovered).toBeGreaterThan(0);
      expect((await secondaryClient.listProjects()).projects).toEqual([]);
      expect((await secondaryClient.fetchWorkspaces()).entries).toEqual([]);
      audit.screenshots.push(
        await capture(page, testInfo, `selected-cold-zero-${viewport.name}-recovered.png`),
      );
      audit.completed = true;
    } catch (error) {
      audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
      try {
        audit.screenshots.push(
          await capture(page, testInfo, `selected-cold-zero-${viewport.name}-diagnostic.png`),
        );
      } catch {
        // Preserve the boundary failure if a partial page cannot be captured.
      }
      throw error;
    } finally {
      await secondaryClient.removePlugin(FACTORY_PLUGIN_ID).catch((error) => {
        audit.cleanupErrors.push(`removePlugin: ${String(error)}`);
      });
      await secondaryClient
        .patchDaemonConfig({ pluginsEnabled: originalConfig.config.pluginsEnabled ?? false })
        .catch((error) => {
          audit.cleanupErrors.push(`restoreConfig: ${String(error)}`);
        });
      await secondaryClient.close().catch((error) => {
        audit.cleanupErrors.push(`closeClient: ${String(error)}`);
      });
      await secondary.close().catch((error) => {
        audit.cleanupErrors.push(`closeDaemon: ${String(error)}`);
      });
      audit.cleanupAttemptCompleted = true;
      for (const [name, home] of [
        ["primary", audit.primaryHome],
        ["secondary", audit.secondaryHome],
      ] as const) {
        if (!home) continue;
        try {
          await copyFile(path.join(home, "daemon.log"), testInfo.outputPath(`${name}-daemon.log`));
        } catch (error) {
          audit.logCopyErrors.push(`${name}: ${String(error)}`);
        }
      }
      const artifact = testInfo.outputPath(`selected-cold-zero-${viewport.name}-audit.json`);
      await writeFile(artifact, `${JSON.stringify(audit, null, 2)}\n`);
      await testInfo.attach(`selected-cold-zero-${viewport.name}-audit.json`, {
        path: artifact,
        contentType: "application/json",
      });
    }
  });
}
