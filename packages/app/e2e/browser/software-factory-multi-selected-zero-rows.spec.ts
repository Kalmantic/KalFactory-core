import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload, addOfflineHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { getServerId } from "../support/helpers/server-id";

const SECONDARY_HOST_ID = "factory-multi-selected-empty-secondary";
const THIRD_HOST_ID = "factory-multi-selected-empty-unselected";

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  for (const disconnect of ["cold", "after-hydration"] as const) {
    test(`multi-selected zero-row list names a ${disconnect} offline host at ${viewport.name} width`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const primaryPort = Number(getE2EDaemonPort());
      expect(primaryPort).not.toBe(6767);
      const secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID);
      expect(secondary.port).not.toBe(6767);

      try {
        await page.goto("/");
        const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
        if (disconnect === "cold") await gate.drop();
        await addConnectedHostAndReload(page, {
          serverId: secondary.serverId,
          label: "Build Mac",
          port: secondary.port,
          primaryLabel: "Studio",
        });
        await addOfflineHostAndReload(page, { serverId: THIRD_HOST_ID, label: "Unselected Mac" });

        const selectedHostIds = [getServerId(), secondary.serverId];
        await page.addInitScript((hostFilters) => {
          localStorage.setItem(
            "sidebar-view",
            JSON.stringify({
              state: {
                groupMode: "project",
                hostFilters,
                projectFilters: [],
                labelFilter: { labels: [] },
              },
              version: 6,
            }),
          );
        }, selectedHostIds);
        await page.evaluate(() => {
          const nonce = localStorage.getItem("@openkals:e2e-seed-nonce");
          if (!nonce) throw new Error("Expected the e2e seed nonce before reloading host filters.");
          localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
        });
        await page.reload();

        await expect
          .poll(() =>
            page.evaluate(() => {
              const raw = localStorage.getItem("sidebar-view");
              return raw
                ? (JSON.parse(raw) as { state?: { hostFilters?: string[] } }).state?.hostFilters
                : null;
            }),
          )
          .toEqual(selectedHostIds);
        const menuToggle = page.getByTestId("menu-button");
        await expect(menuToggle).toBeVisible();
        if ((await menuToggle.getAttribute("aria-label")) === "Open menu") {
          await menuToggle.click();
        }

        const notice = page.getByTestId("sidebar-host-offline").filter({ hasText: "Build Mac" });
        const retry = notice.getByRole("button", { name: "Retry: Build Mac" });
        const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
        const workspaceRows = page.locator('[data-testid^="sidebar-workspace-row-"]');
        const unselectedNotice = page
          .getByTestId("sidebar-host-offline")
          .filter({ hasText: "Unselected Mac" });
        await expect(workspaceRows).toHaveCount(0);
        await expect(unselectedNotice).toHaveCount(0);

        if (disconnect === "after-hydration") {
          await expect(empty).toBeVisible({ timeout: 30_000 });
          await expect(empty).toContainText("No Factories yet");
          await gate.drop();
        }
        const requestsBeforeRecovery = gate.getClientRequestCount("fetch_workspaces_request");

        await expect(notice).toBeVisible({ timeout: 30_000 });
        await expect(notice).toContainText("Build Mac is offline");
        await expect(retry).toBeVisible();
        await expect(notice).toBeInViewport({ ratio: 1 });
        await expect(retry).toBeInViewport({ ratio: 1 });
        await expect(empty).toHaveCount(0);
        await expect(unselectedNotice).toHaveCount(0);
        await expect(workspaceRows).toHaveCount(0);
        const offlineScreenshot = testInfo.outputPath(
          `multi-selected-zero-rows-${disconnect}-${viewport.name}-offline.png`,
        );
        await page.screenshot({ path: offlineScreenshot, fullPage: true });
        const offlineSha256 = createHash("sha256")
          .update(await readFile(offlineScreenshot))
          .digest("hex");

        gate.restoreFresh();
        await retry.click();
        await expect(notice).toHaveCount(0, { timeout: 60_000 });
        await expect(empty).toBeVisible({ timeout: 60_000 });
        await expect(empty).toContainText("No Factories yet");
        await expect(unselectedNotice).toHaveCount(0);
        await expect(workspaceRows).toHaveCount(0);
        await expect
          .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
          .toBeGreaterThan(requestsBeforeRecovery);
        const recoveredScreenshot = testInfo.outputPath(
          `multi-selected-zero-rows-${disconnect}-${viewport.name}-recovered.png`,
        );
        await page.screenshot({ path: recoveredScreenshot, fullPage: true });
        const recoveredSha256 = createHash("sha256")
          .update(await readFile(recoveredScreenshot))
          .digest("hex");

        const manifest = testInfo.outputPath(
          `multi-selected-zero-rows-${disconnect}-${viewport.name}-boundary.json`,
        );
        await writeFile(
          manifest,
          `${JSON.stringify(
            {
              viewport,
              disconnect,
              selectedHostIds,
              unselectedHostId: THIRD_HOST_ID,
              primaryPort,
              secondaryPort: secondary.port,
              secondaryWorkspaceRequests: {
                beforeRecovery: requestsBeforeRecovery,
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
        await testInfo.attach(`multi-selected-zero-rows-${disconnect}-${viewport.name}-boundary`, {
          path: manifest,
          contentType: "application/json",
        });
      } finally {
        await secondary.close();
      }
    });
  }
}
