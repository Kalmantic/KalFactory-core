import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";

test("sidebar chat is available without a plugin and opens the project chooser", async ({
  page,
}) => {
  expect(Number(getE2EDaemonPort())).not.toBe(6767);
  await gotoAppShell(page);
  // The isolated test daemon starts without any plugin contributions.
  await expect(page.getByTestId("sidebar-new")).toHaveCount(0);
  const chat = page.getByTestId("sidebar-new-chat");
  await expect(chat).toBeVisible({ timeout: 30_000 });
  await expect(chat).toHaveAccessibleName("New chat");
  await chat.click();
  await expect(page).toHaveURL(/\/new(?:[?#]|$)/);
  await expect(page.getByTestId("new-workspace-project-picker-trigger")).toBeVisible();
});

test("sidebar chat creates a distinct draft on each click in the current project", async ({
  page,
}) => {
  const workspace = await seedWorkspace({
    repoPrefix: "sidebar-direct-chat-",
    title: "Direct chat",
  });
  try {
    await page.goto(buildHostWorkspaceRoute(getServerId(), workspace.workspaceId));
    const chat = page.getByTestId("sidebar-new-chat");
    await expect(chat).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("workspace-tabs-row").filter({ visible: true })).toBeVisible({
      timeout: 30_000,
    });
    const drafts = page.locator('[data-testid^="workspace-tab-draft_"]');
    const before = await drafts.count();
    await chat.click();
    await expect(drafts).toHaveCount(before + 1);
    const firstId = await drafts.last().getAttribute("data-testid");
    await expect(
      page.getByRole("textbox", { name: "Message agent..." }).filter({ visible: true }),
    ).toBeVisible();
    await chat.click();
    await expect(drafts).toHaveCount(before + 2);
    const secondId = await drafts.last().getAttribute("data-testid");
    expect(firstId).toBeTruthy();
    expect(secondId).toBeTruthy();
    expect(firstId).not.toBe(secondId);
    await expect(page).toHaveURL(new RegExp(`/workspace/${workspace.workspaceId}`));
  } finally {
    await workspace.cleanup();
  }
});

test.describe("collapsed sidebar", () => {
  test.use({ viewport: { width: 1280, height: 800 }, freshSidebarProfile: true });

  test("offers chat without automatically expanding the sidebar", async ({ page }) => {
    await gotoAppShell(page);
    const rail = page.getByTestId("desktop-sidebar-mini-rail");
    const toggle = page.getByTestId("menu-button").filter({ visible: true });
    await expect(rail).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const chat = page.getByTestId("mini-sidebar-new-chat");
    await expect(chat).toBeVisible();
    await expect(chat).toHaveAccessibleName("New chat");
    await chat.click();
    await expect(page).toHaveURL(/\/new(?:[?#]|$)/);
    await expect(page.getByTestId("new-workspace-project-picker-trigger")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});
