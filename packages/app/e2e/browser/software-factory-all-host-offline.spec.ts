import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

// This exercises the host sidebar without loading a Factory plugin or provider.
const SECONDARY_HOST_ID = "factory-all-host-offline-secondary";
const SECONDARY_HOST_LABEL = "Build Mac";

async function showSidebar(page: Page): Promise<void> {
  const display = page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true });
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") {
    await toggle.click();
  }
  await expect(display).toBeVisible({ timeout: 30_000 });
}

async function connectionObservation(page: Page, secondaryHostId: string) {
  return page.evaluate((hostId) => {
    const raw = localStorage.getItem("sidebar-view");
    const hostFilters = raw
      ? (JSON.parse(raw) as { state?: { hostFilters?: string[] } }).state?.hostFilters
      : null;
    const runtime = (
      window as typeof window & {
        __openkalsHostRuntimeStore?: {
          getHosts: () => Array<{ serverId: string; label: string }>;
          getVersion: () => number;
          getSnapshot: (serverId: string) => {
            connectionStatus: string;
            connectionEpoch: number;
          } | null;
          isRetryingConnection: (serverId: string) => boolean;
        };
      }
    ).__openkalsHostRuntimeStore;
    const snapshot = runtime?.getSnapshot(hostId);
    return {
      hostFilters,
      hosts: runtime?.getHosts().map((host) => ({ serverId: host.serverId, label: host.label })),
      version: runtime?.getVersion() ?? null,
      status: snapshot?.connectionStatus ?? null,
      epoch: snapshot?.connectionEpoch ?? null,
      retrying: runtime?.isRetryingConnection(hostId) ?? null,
    };
  }, secondaryHostId);
}

async function screenshotHash(page: Page, path: string): Promise<string> {
  await page.screenshot({ path, fullPage: true });
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  test(`all-host Factory list keeps both rows and identifies the disconnected host at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const primaryHostId = getServerId();
    const primaryPort = Number(getE2EDaemonPort());
    expect(primaryPort).not.toBe(6767);
    const secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID);
    expect(secondary.port).not.toBe(6767);
    const primaryWorkspace = await seedWorkspace({
      repoPrefix: `all-host-primary-${viewport.name}-`,
      title: "Studio workspace",
    });
    const secondaryWorkspace = await seedWorkspace({
      repoPrefix: `all-host-secondary-${viewport.name}-`,
      title: "Build workspace",
      port: secondary.port,
    });

    try {
      await page.addInitScript(() => {
        localStorage.setItem(
          "sidebar-view",
          JSON.stringify({
            state: {
              groupMode: "project",
              hostFilters: [],
              projectFilters: [],
              labelFilter: { labels: [] },
            },
            version: 6,
          }),
        );
      });
      await page.goto(buildHostWorkspaceRoute(primaryHostId, primaryWorkspace.workspaceId));
      await showSidebar(page);
      // The gate must be installed before the secondary host's browser socket exists.
      const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
      await addConnectedHostAndReload(page, {
        serverId: secondary.serverId,
        label: SECONDARY_HOST_LABEL,
        port: secondary.port,
        primaryLabel: "Studio",
      });
      await showSidebar(page);

      const primaryRow = page
        .getByTestId(`sidebar-workspace-row-${primaryHostId}:${primaryWorkspace.workspaceId}`)
        .filter({ visible: true });
      const secondaryRow = page
        .getByTestId(
          `sidebar-workspace-row-${secondary.serverId}:${secondaryWorkspace.workspaceId}`,
        )
        .filter({ visible: true });
      const notice = page
        .getByTestId("sidebar-host-offline")
        .filter({ hasText: SECONDARY_HOST_LABEL });
      const retry = notice.getByRole("button", { name: `Retry: ${SECONDARY_HOST_LABEL}` });

      await expect(primaryRow).toBeVisible({ timeout: 60_000 });
      await expect(secondaryRow).toBeVisible({ timeout: 60_000 });
      await expect(notice).toHaveCount(0);
      expect((await connectionObservation(page, secondary.serverId)).hostFilters).toEqual([]);
      const initialWorkspaceRequests = gate.getClientRequestCount("fetch_workspaces_request");
      expect(initialWorkspaceRequests).toBeGreaterThan(0);

      await gate.drop();
      await testInfo.attach(`secondary-disconnect-${viewport.name}`, {
        body: JSON.stringify(await connectionObservation(page, secondary.serverId), null, 2),
        contentType: "application/json",
      });
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(notice).toContainText("Build Mac is offline");
      await expect(retry).toBeVisible();
      await expect(primaryRow).toBeVisible();
      await expect(secondaryRow).toBeVisible();
      await expect(page.getByTestId("sidebar-project-empty-state")).toHaveCount(0);
      // Compact navigation animates into view. Keep the screenshot as proof of
      // what a user can see, not merely a mounted element translated offscreen.
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(primaryRow).toBeInViewport({ ratio: 1 });
      await expect(secondaryRow).toBeInViewport({ ratio: 1 });
      await expect
        .poll(async () => {
          const box = await notice.boundingBox();
          return Boolean(
            box &&
            box.x >= -1 &&
            box.x + box.width <= viewport.width + 1 &&
            box.y >= -1 &&
            box.y + box.height <= viewport.height + 1,
          );
        })
        .toBe(true);
      const offlineScreenshot = testInfo.outputPath(`all-host-offline-${viewport.name}.png`);
      const offlineSha256 = await screenshotHash(page, offlineScreenshot);

      await retry.click();
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(primaryRow).toBeVisible();
      await expect(secondaryRow).toBeVisible();

      gate.restoreFresh();
      await expect(notice).toHaveCount(0, { timeout: 60_000 });
      await expect(primaryRow).toBeVisible();
      await expect(secondaryRow).toBeVisible();
      await expect
        .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
        .toBeGreaterThan(initialWorkspaceRequests);
      const recoveredScreenshot = testInfo.outputPath(`all-host-recovered-${viewport.name}.png`);
      const recoveredSha256 = await screenshotHash(page, recoveredScreenshot);
      const manifest = testInfo.outputPath(`all-host-offline-${viewport.name}-boundary.json`);
      await writeFile(
        manifest,
        `${JSON.stringify(
          {
            viewport,
            primaryHostId,
            secondaryHostId: secondary.serverId,
            primaryPort,
            secondaryPort: secondary.port,
            primaryWorkspaceId: primaryWorkspace.workspaceId,
            secondaryWorkspaceId: secondaryWorkspace.workspaceId,
            secondaryWorkspaceRequests: {
              initial: initialWorkspaceRequests,
              afterRecovery: gate.getClientRequestCount("fetch_workspaces_request"),
            },
            screenshots: {
              offline: { path: offlineScreenshot, sha256: offlineSha256 },
              recovered: { path: recoveredScreenshot, sha256: recoveredSha256 },
            },
          },
          null,
          2,
        )}\n`,
      );
      await testInfo.attach(`all-host-offline-${viewport.name}-boundary`, {
        path: manifest,
        contentType: "application/json",
      });
    } finally {
      await secondaryWorkspace.cleanup();
      await primaryWorkspace.cleanup();
      await secondary.close();
    }
  });
}
