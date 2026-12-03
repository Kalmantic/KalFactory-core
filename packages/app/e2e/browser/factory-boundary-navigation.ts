import { expect, type Page } from "@playwright/test";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenter } from "../support/helpers/command-center";
import { expectAppRoute } from "../support/helpers/route-assertions";
import { closeMobileAgentSidebar } from "../support/helpers/sidebar";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

/**
 * Re-enters a compact Agent Factory without depending on the intentionally hidden sidebar.
 */
export async function openCompactBoundaryFactoryFloor(input: {
  page: Page;
  serverId: string;
  workspaceId: string;
}): Promise<void> {
  const workspaceRoute = buildHostWorkspaceRoute(input.serverId, input.workspaceId);
  const workspaceRow = input.page.getByTestId(
    `sidebar-workspace-row-${input.serverId}:${input.workspaceId}`,
  );

  await gotoAppShell(input.page);
  const openMenu = input.page
    .getByRole("button", { name: "Open menu", exact: true })
    .filter({ visible: true });
  await expect(openMenu).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(workspaceRow).toBeHidden();
  expect(
    (await workspaceRow.count()) === 0 ? null : await workspaceRow.first().boundingBox(),
  ).toBeNull();

  await openMenu.click();
  if (!(await workspaceRow.isVisible())) {
    const otherProjects = input.page.getByTestId("sidebar-other-projects-toggle");
    await expect(otherProjects).toBeVisible({ timeout: 30_000 });
    await otherProjects.click();
  }
  await waitForWorkspaceInSidebar(input.page, {
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });
  await expect(workspaceRow).toBeVisible();
  expect(await workspaceRow.boundingBox()).not.toBeNull();
  await switchWorkspaceViaSidebar({
    page: input.page,
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });

  await expectAppRoute(input.page, workspaceRoute, { timeout: 30_000 });
  await expect(
    input.page.getByText("Workspace unavailable", { exact: true }).filter({ visible: true }),
  ).toHaveCount(0);

  const currentUrl = new URL(input.page.url());
  expect(currentUrl.protocol).toMatch(/^https?:$/);
  expect(currentUrl.origin).not.toBe("null");

  const reopenMenu = input.page
    .getByRole("button", { name: "Open menu", exact: true })
    .filter({ visible: true });
  await expect(reopenMenu).toHaveCount(1, { timeout: 30_000 });
  await reopenMenu.click();
  await expect(input.page.getByTestId("sidebar-command-center-search")).toBeVisible({
    timeout: 30_000,
  });
  const commandCenter = await openCommandCenter(input.page);

  const commandInput = commandCenter.getByTestId("command-center-input").filter({ visible: true });
  await expect(commandInput).toHaveCount(1);
  await commandInput.fill("Open Factory");

  const openFactory = commandCenter
    .getByRole("button", { name: "Open Factory", exact: true })
    .filter({ visible: true });
  await expect(openFactory).toHaveCount(1);
  await expect(openFactory).toBeEnabled();
  await openFactory.click();

  await expect(commandCenter).toHaveCount(0);
  await expectAppRoute(input.page, workspaceRoute, { timeout: 30_000 });
  await expect(
    input.page.getByTestId("workspace-tab-switcher-trigger").filter({ visible: true }),
  ).toContainText("Agent Squad", { timeout: 30_000 });
  await expect(
    input.page.getByTestId("factory-floor-composer").filter({ visible: true }),
  ).toHaveCount(1, { timeout: 30_000 });

  await closeMobileAgentSidebar(input.page);
  await expect(workspaceRow).toBeHidden();
  expect(
    (await workspaceRow.count()) === 0 ? null : await workspaceRow.first().boundingBox(),
  ).toBeNull();
}
