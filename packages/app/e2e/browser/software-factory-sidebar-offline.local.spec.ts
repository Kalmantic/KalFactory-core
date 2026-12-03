import { writeFile } from "node:fs/promises";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

async function showSidebar(page: Page): Promise<void> {
  const display = page.getByTestId("sidebar-display-preferences-menu").filter({ visible: true });
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") {
    await toggle.click();
  }
  await expect(display).toBeVisible({ timeout: 60_000 });
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  test(`Factory list retains rows and offers Retry after an interrupted refresh at ${viewport.name} width`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const serverId = getServerId();
    const daemonPort = Number(getE2EDaemonPort());
    expect(daemonPort).not.toBe(6767);
    const seeded = await seedWorkspace({ repoPrefix: `factory-sidebar-offline-${viewport.name}-` });

    try {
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
      }, serverId);
      const gate = await installDaemonWebSocketGate(page);
      const workspaceRoute = buildHostWorkspaceRoute(serverId, seeded.workspaceId);
      await page.goto(workspaceRoute);
      await expect(page).toHaveURL(workspaceRoute);
      await showSidebar(page);

      const project = page.locator('[data-testid^="sidebar-project-row-"]:visible').first();
      const workspace = page
        .getByTestId(`sidebar-workspace-row-${serverId}:${seeded.workspaceId}`)
        .filter({ visible: true });
      const notice = page.getByTestId("sidebar-host-offline").filter({ visible: true });
      const retry = notice.getByRole("button", { name: "Retry", exact: true });
      const display = page
        .getByTestId("sidebar-display-preferences-menu")
        .filter({ visible: true });

      await expect(project).toBeVisible({ timeout: 60_000 });
      await expect(workspace).toBeVisible();
      await expect(notice).toBeHidden();
      await expect(display).toBeVisible();
      const initialWorkspaceRequestCount = gate.getClientRequestCount("fetch_workspaces_request");
      expect(initialWorkspaceRequestCount).toBeGreaterThan(0);

      // The test gate closes only this worker's real daemon WebSocket. Its persisted project and
      // workspace records remain on the daemon and must remain visible in the browser replica.
      await gate.drop();
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(notice).toContainText("Host offline");
      await expect(project).toBeVisible();
      await expect(workspace).toBeVisible();
      await expect(retry).toBeInViewport();
      await expect(page.getByTestId("sidebar-project-empty-state")).toBeHidden();
      const firstOfflineScreenshot = testInfo.outputPath(
        `factory-sidebar-offline-${viewport.name}.png`,
      );
      await page.screenshot({ path: firstOfflineScreenshot, fullPage: true });

      // Retry against a still-blocked transport fails without throwing away the cached list.
      await retry.click();
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(retry).toBeVisible({ timeout: 30_000 });
      await expect(project).toBeVisible();
      await expect(workspace).toBeVisible();

      // Let the real client reconnect, but stop the next real directory response. A second
      // disconnect during that refresh must leave the previously loaded rows intact.
      gate.holdNextServerMessage("fetch_workspaces_response");
      gate.restoreFresh();
      await gate.waitForHeldServerMessage("fetch_workspaces_response");
      const interruptedWorkspaceRequestCount = gate.getClientRequestCount(
        "fetch_workspaces_request",
      );
      expect(interruptedWorkspaceRequestCount).toBeGreaterThan(initialWorkspaceRequestCount);
      await gate.drop();
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(project).toBeVisible();
      await expect(workspace).toBeVisible();
      await expect(retry).toBeVisible();
      const interruptedScreenshot = testInfo.outputPath(
        `factory-sidebar-refresh-interrupted-${viewport.name}.png`,
      );
      await page.screenshot({ path: interruptedScreenshot, fullPage: true });

      gate.restoreFresh();
      await expect(notice).toBeHidden({ timeout: 60_000 });
      await expect(project).toBeVisible();
      await expect(workspace).toBeVisible();
      await expect(page.locator('[data-testid^="sidebar-project-row-"]:visible')).toHaveCount(1);
      await expect(display).toBeVisible();
      const savedHostFilters = await page.evaluate(() => {
        const value = localStorage.getItem("sidebar-view");
        if (!value) return null;
        return (JSON.parse(value) as { state?: { hostFilters?: string[] } }).state?.hostFilters;
      });
      expect(savedHostFilters).toEqual([serverId]);
      const recoveredScreenshot = testInfo.outputPath(
        `factory-sidebar-recovered-${viewport.name}.png`,
      );
      await page.screenshot({ path: recoveredScreenshot, fullPage: true });

      const manifest = testInfo.outputPath(
        `factory-sidebar-offline-${viewport.name}-boundary.json`,
      );
      await writeFile(
        manifest,
        `${JSON.stringify(
          {
            viewport,
            serverId,
            daemonPort,
            workspaceId: seeded.workspaceId,
            workspaceRoute,
            selectedHostFilters: savedHostFilters,
            interruptedRealResponse: "fetch_workspaces_response",
            workspaceDirectoryRequests: {
              afterInitialLoad: initialWorkspaceRequestCount,
              whenRefreshInterrupted: interruptedWorkspaceRequestCount,
            },
            retainedProjectRows: 1,
            screenshots: {
              offline: firstOfflineScreenshot,
              refreshInterrupted: interruptedScreenshot,
              recovered: recoveredScreenshot,
            },
          },
          null,
          2,
        )}\n`,
      );
      for (const [name, path] of [
        ["offline", firstOfflineScreenshot],
        ["refresh-interrupted", interruptedScreenshot],
        ["recovered", recoveredScreenshot],
      ] as const) {
        await testInfo.attach(`factory-sidebar-${name}-${viewport.name}`, {
          path,
          contentType: "image/png",
        });
      }
      await testInfo.attach(`factory-sidebar-offline-${viewport.name}-boundary`, {
        path: manifest,
        contentType: "application/json",
      });
    } finally {
      await seeded.cleanup();
    }
  });
}
