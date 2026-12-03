import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";

const SECONDARY_HOST_ID = "factory-all-host-zero-rows-secondary";
const SECONDARY_HOST_LABEL = "Build Mac";

async function openSidebar(page: Page): Promise<void> {
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") {
    await toggle.click();
  }
}

async function screenshotHash(page: Page, path: string): Promise<string> {
  await page.screenshot({ path, fullPage: true });
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function secondaryObservation(page: Page, serverId: string) {
  return page.evaluate((hostId) => {
    const raw = localStorage.getItem("sidebar-view");
    const hostFilters = raw
      ? (JSON.parse(raw) as { state?: { hostFilters?: string[] } }).state?.hostFilters
      : null;
    const runtime = (
      window as typeof window & {
        __openkalsHostRuntimeStore?: {
          getHosts: () => Array<{
            serverId: string;
            label: string;
            connections: Array<{ id: string }>;
          }>;
          getSnapshot: (serverId: string) => {
            connectionStatus: string;
            connectionEpoch: number;
            probeByConnectionId: Map<string, { status: string }>;
          } | null;
        };
      }
    ).__openkalsHostRuntimeStore;
    const snapshot = runtime?.getSnapshot(hostId);
    const host = runtime?.getHosts().find((item) => item.serverId === hostId);
    return {
      hostFilters,
      hosts: runtime?.getHosts().map((item) => ({ serverId: item.serverId, label: item.label })),
      status: snapshot?.connectionStatus ?? null,
      epoch: snapshot?.connectionEpoch ?? null,
      connectionProbes: host?.connections.map((connection) => ({
        id: connection.id,
        status: snapshot?.probeByConnectionId.get(connection.id)?.status ?? null,
      })),
    };
  }, serverId);
}

for (const viewport of [
  { name: "wide", width: 1280, height: 800 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  for (const disconnect of ["cold", "after-hydration"] as const) {
    test(`all-host zero-row Factory list names a ${disconnect} offline host at ${viewport.name} width`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const primaryPort = Number(getE2EDaemonPort());
      expect(primaryPort).not.toBe(6767);
      const secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID);
      expect(secondary.port).not.toBe(6767);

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
        await page.goto("/");
        const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
        if (disconnect === "cold") await gate.drop();
        await addConnectedHostAndReload(page, {
          serverId: secondary.serverId,
          label: SECONDARY_HOST_LABEL,
          port: secondary.port,
          primaryLabel: "Studio",
        });
        await openSidebar(page);

        const empty = page.getByTestId("sidebar-project-empty-state").filter({ visible: true });
        const notice = page
          .getByTestId("sidebar-host-offline")
          .filter({ hasText: SECONDARY_HOST_LABEL });
        const retry = notice.getByRole("button", { name: `Retry: ${SECONDARY_HOST_LABEL}` });
        const workspaceRows = page.locator('[data-testid^="sidebar-workspace-row-"]');
        await expect(workspaceRows).toHaveCount(0);

        if (disconnect === "after-hydration") {
          await expect(empty).toBeVisible({ timeout: 30_000 });
          await expect(empty).toContainText("No Factories yet");
          expect(gate.getClientRequestCount("fetch_workspaces_request")).toBeGreaterThan(0);
          await gate.drop();
        }
        const workspaceRequestsBeforeRecovery = gate.getClientRequestCount(
          "fetch_workspaces_request",
        );

        await expect
          .poll(
            async () => {
              const observation = await secondaryObservation(page, secondary.serverId);
              if (observation.status === "offline" || observation.status === "error") return true;
              return (
                observation.status === "connecting" &&
                observation.connectionProbes !== undefined &&
                observation.connectionProbes.length > 0 &&
                observation.connectionProbes.every((probe) => probe.status === "unavailable")
              );
            },
            { timeout: 30_000 },
          )
          .toBe(true);
        const offlineObservation = await secondaryObservation(page, secondary.serverId);
        expect(offlineObservation.hostFilters).toEqual([]);
        expect(offlineObservation.hosts).toHaveLength(2);

        await expect(notice).toBeVisible({ timeout: 30_000 });
        await expect(notice).toContainText("Build Mac is offline");
        await expect(retry).toBeVisible();
        await expect(notice).toBeInViewport({ ratio: 1 });
        await expect(retry).toBeInViewport({ ratio: 1 });
        await expect(empty).toHaveCount(0);
        await expect(workspaceRows).toHaveCount(0);
        const offlineScreenshot = testInfo.outputPath(
          `all-host-zero-rows-${disconnect}-${viewport.name}-offline.png`,
        );
        const offlineSha256 = await screenshotHash(page, offlineScreenshot);

        gate.restoreFresh();
        await retry.click();
        await expect(notice).toHaveCount(0, { timeout: 60_000 });
        await expect(empty).toBeVisible({ timeout: 60_000 });
        await expect(empty).toContainText("No Factories yet");
        await expect(workspaceRows).toHaveCount(0);
        await expect
          .poll(() => gate.getClientRequestCount("fetch_workspaces_request"))
          .toBeGreaterThan(workspaceRequestsBeforeRecovery);
        await expect
          .poll(async () => (await secondaryObservation(page, secondary.serverId)).status)
          .toBe("online");
        const recoveredScreenshot = testInfo.outputPath(
          `all-host-zero-rows-${disconnect}-${viewport.name}-recovered.png`,
        );
        const recoveredSha256 = await screenshotHash(page, recoveredScreenshot);

        const manifest = testInfo.outputPath(
          `all-host-zero-rows-${disconnect}-${viewport.name}-boundary.json`,
        );
        await writeFile(
          manifest,
          `${JSON.stringify(
            {
              viewport,
              disconnect,
              primaryPort,
              secondaryPort: secondary.port,
              secondaryHostId: secondary.serverId,
              offlineObservation,
              secondaryWorkspaceRequests: {
                beforeRecovery: workspaceRequestsBeforeRecovery,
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
        await testInfo.attach(`all-host-zero-rows-${disconnect}-${viewport.name}-boundary`, {
          path: manifest,
          contentType: "application/json",
        });
      } finally {
        await secondary.close();
      }
    });
  }
}
