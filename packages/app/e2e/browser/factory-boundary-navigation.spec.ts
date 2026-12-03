import { access } from "node:fs/promises";
import path from "node:path";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openCompactBoundaryFactoryFloor } from "./factory-boundary-navigation";

test("reopens the real compact Agent Factory without using its hidden sidebar row", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const workspace = await seedWorkspace({ repoPrefix: "factory-compact-route-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const serverId = getServerId();
  const targetRow = page.getByTestId(`sidebar-workspace-row-${serverId}:${workspace.workspaceId}`);

  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await page.setViewportSize({ width: 390, height: 844 });

    await openCompactBoundaryFactoryFloor({
      page,
      serverId,
      workspaceId: workspace.workspaceId,
    });

    await expect(page).toHaveURL(buildHostWorkspaceRoute(serverId, workspace.workspaceId));
    await expect(targetRow).toBeHidden();
    expect(
      (await targetRow.count()) === 0 ? null : await targetRow.first().boundingBox(),
    ).toBeNull();
    await expect(
      page.getByTestId("workspace-tab-switcher-trigger").filter({ visible: true }),
    ).toContainText("Agent Squad");
    await expect(page.getByTestId("factory-floor-composer").filter({ visible: true })).toHaveCount(
      1,
    );
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await workspace.cleanup().catch(() => undefined);
  }
});
