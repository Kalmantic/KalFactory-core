import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload, addOfflineHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { getServerId } from "../support/helpers/server-id";

const SECONDARY_HOST_ID = "factory-status-zero-secondary";
const THIRD_HOST_ID = "factory-status-zero-unselected";

async function openSidebar(page: Page): Promise<void> {
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") await toggle.click();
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
  for (const selection of ["all-host", "multi-selected"] as const) {
    for (const disconnect of ["cold", "after-hydration"] as const) {
      test(`status-grouped ${selection} zero-project list names a ${disconnect} offline host at ${viewport.name} width`, async ({
        page,
      }, testInfo) => {
        test.setTimeout(180_000);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const primaryPort = Number(getE2EDaemonPort());
        const primaryHostId = getServerId();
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
          if (selection === "multi-selected") {
            await addOfflineHostAndReload(page, {
              serverId: THIRD_HOST_ID,
              label: "Unselected Mac",
            });
          }

          const selectedHostIds =
            selection === "all-host" ? [] : [primaryHostId, secondary.serverId];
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
          }, selectedHostIds);
          await page.evaluate(() => {
            const nonce = localStorage.getItem("@openkals:e2e-seed-nonce");
            if (!nonce)
              throw new Error("Expected the e2e seed nonce before reloading status mode.");
            localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
          });
          await page.reload();
          await openSidebar(page);

          await expect
            .poll(() =>
              page.evaluate(() => {
                const raw = localStorage.getItem("sidebar-view");
                return raw
                  ? (JSON.parse(raw) as { state?: { groupMode?: string; hostFilters?: string[] } })
                      .state
                  : null;
              }),
            )
            .toEqual(
              expect.objectContaining({ groupMode: "status", hostFilters: selectedHostIds }),
            );
          await expect(page.getByTestId("sidebar-status-list-scroll")).toBeVisible();
          await expect(page.getByTestId("sidebar-project-workspace-list-scroll")).toHaveCount(0);
          const notice = page.getByTestId("sidebar-host-offline").filter({ hasText: "Build Mac" });
          const retry = notice.getByRole("button", { name: "Retry: Build Mac" });
          const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
          const workspaceRows = page.locator('[data-testid^="sidebar-workspace-row-"]');
          const unselectedNotice = page
            .getByTestId("sidebar-host-offline")
            .filter({ hasText: "Unselected Mac" });
          await expect(workspaceRows).toHaveCount(0);

          if (disconnect === "after-hydration") {
            await expect(empty).toBeVisible({ timeout: 30_000 });
            await expect(empty).toContainText("No Factories yet");
            expect(gate.getClientRequestCount("fetch_workspaces_request")).toBeGreaterThan(0);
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
            `status-zero-${selection}-${disconnect}-${viewport.name}-offline.png`,
          );
          const offlineSha256 = await screenshotHash(page, offlineScreenshot);

          await retry.click();
          await expect(notice).toBeVisible();
          gate.restoreFresh();
          await expect(notice).toHaveCount(0, { timeout: 60_000 });
          await expect(empty).toBeVisible({ timeout: 60_000 });
          await expect(empty).toContainText("No Factories yet");
          await expect(unselectedNotice).toHaveCount(0);
          await expect(workspaceRows).toHaveCount(0);
          await expect
            .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
            .toBeGreaterThan(requestsBeforeRecovery);
          const recoveredScreenshot = testInfo.outputPath(
            `status-zero-${selection}-${disconnect}-${viewport.name}-recovered.png`,
          );
          const recoveredSha256 = await screenshotHash(page, recoveredScreenshot);
          const manifest = testInfo.outputPath(
            `status-zero-${selection}-${disconnect}-${viewport.name}-boundary.json`,
          );
          await writeFile(
            manifest,
            `${JSON.stringify(
              {
                viewport,
                selection,
                disconnect,
                selectedHostIds,
                unselectedHostId: selection === "multi-selected" ? THIRD_HOST_ID : null,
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
          await testInfo.attach(
            `status-zero-${selection}-${disconnect}-${viewport.name}-boundary`,
            {
              path: manifest,
              contentType: "application/json",
            },
          );
        } finally {
          await secondary.close();
        }
      });
    }
  }
}

test("status-grouped zero-project single-selected host keeps one generic offline notice", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const primaryPort = Number(getE2EDaemonPort());
  expect(primaryPort).not.toBe(6767);
  const secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID);
  expect(secondary.port).not.toBe(6767);

  try {
    await page.goto("/");
    const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
    await gate.drop();
    await addConnectedHostAndReload(page, {
      serverId: secondary.serverId,
      label: "Build Mac",
      port: secondary.port,
      primaryLabel: "Studio",
    });
    await page.addInitScript((hostId) => {
      localStorage.setItem(
        "sidebar-view",
        JSON.stringify({
          state: {
            groupMode: "status",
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
      if (!nonce) throw new Error("Expected the e2e seed nonce before reloading selected host.");
      localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
    });
    await page.reload();
    await openSidebar(page);
    await expect(page.getByTestId("sidebar-status-list-scroll")).toBeVisible();
    await expect(page.getByTestId("sidebar-project-workspace-list-scroll")).toHaveCount(0);

    const notice = page.getByTestId("sidebar-host-offline").filter({ visible: true });
    const retry = notice.getByRole("button", { name: "Retry" });
    const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
    await expect(notice).toHaveCount(1, { timeout: 30_000 });
    await expect(notice).toContainText("Host offline");
    await expect(notice).not.toContainText("Build Mac");
    await expect(retry).toBeVisible();
    await expect(empty).toHaveCount(0);
    const offlineScreenshot = testInfo.outputPath("status-zero-selected-offline-wide.png");
    const offlineSha256 = await screenshotHash(page, offlineScreenshot);
    const requestsBeforeRecovery = gate.getClientRequestCount("fetch_workspaces_request");

    await retry.click();
    await expect(notice).toBeVisible();
    gate.restoreFresh();
    await expect(notice).toHaveCount(0, { timeout: 60_000 });
    await expect(empty).toBeVisible({ timeout: 60_000 });
    await expect(empty).toContainText("No Factories yet");
    await expect
      .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
      .toBeGreaterThan(requestsBeforeRecovery);
    const recoveredScreenshot = testInfo.outputPath("status-zero-selected-recovered-wide.png");
    const recoveredSha256 = await screenshotHash(page, recoveredScreenshot);
    const manifest = testInfo.outputPath("status-zero-selected-wide-boundary.json");
    await writeFile(
      manifest,
      `${JSON.stringify(
        {
          selection: "single-selected",
          selectedHostId: secondary.serverId,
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
    await testInfo.attach("status-zero-selected-wide-boundary", {
      path: manifest,
      contentType: "application/json",
    });
  } finally {
    await secondary.close();
  }
});
