import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload, addOfflineHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

const SECONDARY_HOST_ID = "factory-multi-selected-offline-secondary";
const THIRD_HOST_ID = "factory-multi-selected-offline-unselected";

async function showSidebar(page: Page): Promise<void> {
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") await toggle.click();
  await expect(
    page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true }),
  ).toBeVisible({ timeout: 30_000 });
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
  test(`multi-selected Factory list retains rows and names the offline selected host at ${viewport.name} width`, async ({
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
      repoPrefix: `multi-selected-primary-${viewport.name}-`,
    });
    const secondaryWorkspace = await seedWorkspace({
      repoPrefix: `multi-selected-secondary-${viewport.name}-`,
      port: secondary.port,
    });

    try {
      await page.addInitScript(
        ({ primaryId, secondaryId }) => {
          localStorage.setItem(
            "sidebar-view",
            JSON.stringify({
              state: {
                groupMode: "project",
                hostFilters: [primaryId, secondaryId],
                projectFilters: [],
                labelFilter: { labels: [] },
              },
              version: 6,
            }),
          );
        },
        { primaryId: primaryHostId, secondaryId: secondary.serverId },
      );
      await page.goto(buildHostWorkspaceRoute(primaryHostId, primaryWorkspace.workspaceId));
      const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
      await addConnectedHostAndReload(page, {
        serverId: secondary.serverId,
        label: "Build Mac",
        port: secondary.port,
        primaryLabel: "Studio",
      });
      await addOfflineHostAndReload(page, { serverId: THIRD_HOST_ID, label: "Unselected Mac" });
      await showSidebar(page);

      const primaryRow = page
        .getByTestId(`sidebar-workspace-row-${primaryHostId}:${primaryWorkspace.workspaceId}`)
        .filter({ visible: true });
      const secondaryRow = page
        .getByTestId(
          `sidebar-workspace-row-${secondary.serverId}:${secondaryWorkspace.workspaceId}`,
        )
        .filter({ visible: true });
      const notice = page.getByTestId("sidebar-host-offline").filter({ hasText: "Build Mac" });
      const retry = notice.getByRole("button", { name: "Retry: Build Mac" });
      const unselectedNotice = page
        .getByTestId("sidebar-host-offline")
        .filter({ hasText: "Unselected Mac" });

      await expect(primaryRow).toBeVisible({ timeout: 60_000 });
      await expect(secondaryRow).toBeVisible({ timeout: 60_000 });
      await expect(notice).toHaveCount(0);
      await expect(unselectedNotice).toHaveCount(0);
      const selectedHostIds = await page.evaluate(() => {
        const raw = localStorage.getItem("sidebar-view");
        return raw
          ? (JSON.parse(raw) as { state?: { hostFilters?: string[] } }).state?.hostFilters
          : null;
      });
      expect(selectedHostIds).toEqual([primaryHostId, secondary.serverId]);
      const initialWorkspaceRequests = gate.getClientRequestCount("fetch_workspaces_request");
      expect(initialWorkspaceRequests).toBeGreaterThan(0);

      await gate.drop();
      await expect(primaryRow).toBeVisible();
      await expect(secondaryRow).toBeVisible();
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(notice).toContainText("Build Mac is offline");
      await expect(retry).toBeVisible();
      await expect(unselectedNotice).toHaveCount(0);
      await expect(page.getByTestId("sidebar-project-empty-state")).toHaveCount(0);
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(primaryRow).toBeInViewport({ ratio: 1 });
      await expect(secondaryRow).toBeInViewport({ ratio: 1 });
      const offlineScreenshot = testInfo.outputPath(`multi-selected-offline-${viewport.name}.png`);
      const offlineSha256 = await screenshotHash(page, offlineScreenshot);

      await retry.click();
      await expect(notice).toBeVisible();
      await expect(primaryRow).toBeVisible();
      await expect(secondaryRow).toBeVisible();

      gate.restoreFresh();
      await expect(notice).toHaveCount(0, { timeout: 60_000 });
      await expect(primaryRow).toBeVisible();
      await expect(secondaryRow).toBeVisible();
      await expect(unselectedNotice).toHaveCount(0);
      await expect
        .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
        .toBeGreaterThan(initialWorkspaceRequests);
      const recoveredScreenshot = testInfo.outputPath(
        `multi-selected-recovered-${viewport.name}.png`,
      );
      const recoveredSha256 = await screenshotHash(page, recoveredScreenshot);
      const manifest = testInfo.outputPath(`multi-selected-offline-${viewport.name}-boundary.json`);
      await writeFile(
        manifest,
        `${JSON.stringify(
          {
            viewport,
            selectedHostIds,
            unselectedHostId: THIRD_HOST_ID,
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
      await testInfo.attach(`multi-selected-offline-${viewport.name}-boundary`, {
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
