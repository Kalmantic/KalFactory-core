import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import type { Locator } from "@playwright/test";
import type { WSOutboundMessage } from "@openkals/protocol/messages";
import { gotoAppShell } from "../support/helpers/app";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { closeMobileAgentSidebar } from "../support/helpers/sidebar";
import { factoryPermissionPluginSource } from "../support/helpers/factory-permission-panel";

const PLUGIN_ID = "station-permissions-e2e";
const FACTORY_ID = "factory_permission_regression";
const STATION_ID = "station_checker";

async function openStationPanel(page: Page, width: number) {
  await page.getByTestId("workspace-tabs-row").filter({ visible: true }).waitFor();
  if (width < 768) {
    await page.getByRole("button", { name: /^(Expand sidebar|Open menu)$/ }).click();
    await page.getByTestId("sidebar-command-center-search").click();
  } else {
    await page.keyboard.press("ControlOrMeta+k");
  }
  const command = page.getByTestId("command-center-panel");
  await command.getByTestId("command-center-input").fill("Permission station");
  await command.getByRole("button", { name: "Permission station", exact: true }).click();
  await expect(command).not.toBeVisible();
  if (width < 768) await closeMobileAgentSidebar(page);
}

async function waitForSheetPaint(station: Locator) {
  // RN Web's fading Modal has layout before it has painted. Visibility alone
  // allows a screenshot of the Floor behind a still-transparent sheet.
  await expect
    .poll(() =>
      station.evaluate((node) => {
        let opacity = 1;
        for (let element: Element | null = node; element; element = element.parentElement) {
          opacity *= Number(getComputedStyle(element).opacity);
        }
        return opacity;
      }),
    )
    .toBe(1);
}

async function failNextPermissionFetch(page: Page, agentId: string) {
  let armed = false;
  // Inject one read failure into the real daemon response. The remaining
  // protocol traffic and both approval attempts use the actual daemon.
  await page.routeWebSocket(
    (url) => url.port === process.env.E2E_DAEMON_PORT && url.pathname === "/ws",
    (route) => {
      const server = route.connectToServer();
      server.onMessage((message) => {
        let frame: WSOutboundMessage;
        try {
          frame = JSON.parse(String(message)) as WSOutboundMessage;
        } catch {
          route.send(message);
          return;
        }
        if (
          armed &&
          frame.type === "session" &&
          frame.message.type === "fetch_agent_response" &&
          frame.message.payload.agent?.id === agentId
        ) {
          armed = false;
          frame.message.payload.agent = null;
          frame.message.payload.error = "Scripted permission fetch failure";
          route.send(JSON.stringify(frame));
        } else route.send(message);
      });
    },
  );
  return () => {
    armed = true;
  };
}

for (const width of [1280, 390]) {
  test(`Factory station card resolves real permission replies at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-station-permission-e2e-"));
    const daemon = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await daemon.getDaemonConfig();
    const workspace = await seedWorkspace({ repoPrefix: "station-permission-" });
    const resolutions: string[] = [];
    let unsubscribe = () => {};
    try {
      const agent = await workspace.client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Checker",
        model: "ten-second-stream",
        modeId: "load-test",
        initialPrompt: "Emit synthetic tool permission.",
        featureValues: { mockPermissionReplyRejections: width === 1280 ? 1 : 0 },
        labels: {
          "openkals.factory.id": FACTORY_ID,
          "openkals.factory.station": STATION_ID,
          "openkals.factory.generation": "2",
        },
      });
      unsubscribe = daemon.on((event) => {
        if (event.type === "agent_permission_resolved" && event.agentId === agent.id)
          resolutions.push(event.resolution.behavior);
      });
      await expect
        .poll(
          async () =>
            (await daemon.fetchAgent({ agentId: agent.id }))?.agent.pendingPermissions.length,
        )
        .toBe(1);
      await writeFile(
        path.join(directory, "openkals-plugin.json"),
        JSON.stringify({ id: PLUGIN_ID }),
      );
      await writeFile(
        path.join(directory, "index.tsx"),
        factoryPermissionPluginSource({
          factorySourceRoot: path.resolve(process.cwd(), "../../../Software-Factory-Plugins/src"),
          factoryId: FACTORY_ID,
          stationId: STATION_ID,
          agentId: agent.id,
          workspaceId: workspace.workspaceId,
          cwd: workspace.repoPath,
          stale: width === 390,
        }),
      );
      await daemon.patchDaemonConfig({ pluginsEnabled: true });
      await daemon.installDirectoryPlugin(directory);
      const failFetch = width === 1280 ? await failNextPermissionFetch(page, agent.id) : () => {};
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await gotoAppShell(page);
      await page.goto(`/h/${getServerId()}/workspace/${workspace.workspaceId}`);
      await openStationPanel(page, width);
      failFetch();
      await page
        .getByRole("button", { name: /Checker.*Needs your permission/i })
        .first()
        .click();
      const station = page.getByTestId("factory-station-permissions");
      await expect(station).toBeVisible();
      await expect(page.getByTestId("factory-agent-sheet-open")).toBeVisible();
      if (width === 1280) {
        await expect(station.getByRole("alert")).toContainText(
          "Could not load permission requests",
        );
        await expect(station.getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
        await waitForSheetPaint(station);
        await page.screenshot({ path: testInfo.outputPath("station-permission-load-retry.png") });
        await station.getByRole("button", { name: "Retry", exact: true }).click();
      }
      if (width === 390) {
        await expect(station.getByRole("alert")).toContainText("agent has changed");
        await expect(station.getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
        await waitForSheetPaint(station);
        await page.screenshot({ path: testInfo.outputPath("station-identity-changed-390.png") });
        await page.getByRole("button", { name: "Esc", exact: true }).click();
        await page.getByRole("button", { name: "Refresh station", exact: true }).click();
        await page
          .getByRole("button", { name: /Checker.*Needs your permission/i })
          .first()
          .click();
      }
      const permissions = station.getByTestId("embedded-agent-permissions");
      await expect(permissions.getByText("Run harmless command", { exact: true })).toBeVisible();
      await waitForSheetPaint(station);
      const bounds = await station.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath(`station-approval-${width}.png`) });
      const action = permissions.getByRole("button", {
        name: width === 1280 ? "Accept" : "Deny",
        exact: true,
      });
      await action.click();
      if (width === 1280) {
        await expect(permissions.getByTestId("permission-response-error")).toBeVisible();
        expect(
          (await daemon.fetchAgent({ agentId: agent.id }))?.agent.pendingPermissions,
        ).toHaveLength(1);
        expect(resolutions).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath("station-approval-retry.png") });
        await expect(action).toBeEnabled();
        await action.click();
      }
      await expect(station.getByTestId("agent-permissions-empty")).toBeVisible();
      expect(
        (await daemon.fetchAgent({ agentId: agent.id }))?.agent.pendingPermissions,
      ).toHaveLength(0);
      expect(resolutions).toEqual([width === 1280 ? "allow" : "deny"]);
      await testInfo.attach("permission-evidence", {
        body: JSON.stringify({
          width,
          agentId: agent.id,
          workspaceId: workspace.workspaceId,
          provider: "mock",
          resolutions,
          staleGenerationBlocked: width === 390,
          failedReplyRetained: width === 1280,
          failedLoadRetried: width === 1280,
        }),
        contentType: "application/json",
      });
    } catch (error) {
      await page
        .screenshot({ path: testInfo.outputPath("permission-failure-before-cleanup.png") })
        .catch(() => {});
      throw error;
    } finally {
      unsubscribe();
      await daemon.removePlugin(PLUGIN_ID).catch(() => {});
      await daemon
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => {});
      await daemon.close();
      await workspace.cleanup();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
