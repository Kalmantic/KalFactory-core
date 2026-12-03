import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";

test("Factory plugin keeps projects visible and opens the selected squad", async ({ page }) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "sidebar-factory-project-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  const calls: Array<{ method: string; input: unknown }> = [];
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(
      path.resolve(process.cwd(), "../../../Software-Factory-Plugins"),
    );
    const row = (factoryId: string, name: string) => ({
      factoryId,
      workspaceId: workspace.workspaceId,
      cwd: workspace.workspaceDirectory,
      name,
      revision: 1,
      status: "forming",
      mode: "greenfield_product",
      engineAttached: false,
      occupiesSlot: false,
      pendingDecisionId: null,
      pendingDecisionQuestion: null,
      stageLabel: null,
      lastActivityAt: null,
      attentionAgents: [],
    });
    await page.routeWebSocket(daemonWsRoutePattern(), (browserSocket) => {
      const server = browserSocket.connectToServer();
      const pending = new Map<string, string>();
      browserSocket.onMessage((message) => {
        try {
          const envelope = JSON.parse(
            typeof message === "string" ? message : message.toString("utf8"),
          );
          const request = envelope.message;
          if (
            request?.type === "plugin.rpc.invoke.request" &&
            request.pluginId === "software-factory"
          ) {
            calls.push({ method: request.method, input: request.input });
            if (request.method === "factory.sidebar.summary")
              pending.set(request.requestId, request.method);
          }
        } catch {
          /* Non-JSON frames pass through. */
        }
        server.send(message);
      });
      server.onMessage((message) => {
        try {
          const envelope = JSON.parse(
            typeof message === "string" ? message : message.toString("utf8"),
          );
          const response = envelope.message;
          if (
            response?.type === "plugin.rpc.invoke.response" &&
            pending.has(response.payload?.requestId)
          ) {
            pending.delete(response.payload.requestId);
            response.payload.output = {
              schemaVersion: 1,
              coverage: "complete",
              observedAt: "2026-01-01T00:00:00.000Z",
              rows: [row("factory_first", "First squad"), row("factory_second", "Second squad")],
              errors: [],
            };
            browserSocket.send(JSON.stringify(envelope));
            return;
          }
        } catch {
          /* Non-JSON frames pass through. */
        }
        browserSocket.send(message);
      });
    });
    await gotoAppShell(page);
    const project = page.getByRole("group", { name: workspace.projectDisplayName });
    await expect(page.getByTestId("sidebar-factory-overview-toggle")).toBeVisible({
      timeout: 30_000,
    });
    await expect(project).toBeVisible();
    await expect(page.getByTestId("sidebar-other-projects-toggle")).not.toBeVisible();
    const squad = page.getByTestId(`sidebar-project-squad-${getServerId()}-factory_second`);
    await expect(squad).toBeVisible({ timeout: 30_000 });
    await squad.click();
    await expect(page).toHaveURL(new RegExp(`/workspace/${workspace.workspaceId}`));
    await expect
      .poll(
        () => calls.filter((call) => call.method === "factory.snapshot").map((call) => call.input),
        { timeout: 30_000 },
      )
      .toContainEqual(
        expect.objectContaining({ factoryId: "factory_second", cwd: workspace.workspaceDirectory }),
      );
  } finally {
    await client.removePlugin("software-factory").catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await workspace.cleanup();
  }
});
