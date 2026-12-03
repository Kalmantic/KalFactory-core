import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";
import { renameModalInput, renameModalSubmit } from "../support/helpers/rename";

test("project tree lists chats, opens a new draft, and persists renames", async ({ page }) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({
    repoPrefix: "sidebar-project-tree-",
    title: "Project tree",
  });
  try {
    const first = await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "First chat",
    });
    const second = await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Second chat",
    });
    await workspace.client.waitForAgentUpsert(first.id, (agent) => agent.status === "idle", 30_000);
    await workspace.client.waitForAgentUpsert(
      second.id,
      (agent) => agent.status === "idle",
      30_000,
    );
    await gotoAppShell(page);
    const project = page.getByRole("group", { name: workspace.projectDisplayName });
    const firstRow = page.getByTestId(`sidebar-project-chat-${getServerId()}-${first.id}`);
    const secondRow = page.getByTestId(`sidebar-project-chat-${getServerId()}-${second.id}`);
    await expect(project).toBeVisible({ timeout: 30_000 });
    await expect(firstRow).toHaveText("First chat");
    await expect(secondRow).toHaveText("Second chat");
    const workspaces = project.getByRole("button", { name: "Workspaces" });
    await expect(workspaces).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`),
    ).not.toBeVisible();
    await page.getByTestId(`sidebar-project-chat-rename-${getServerId()}-${first.id}`).click();
    const input = renameModalInput(page, "sidebar-project-chat-rename-modal");
    await expect(input).toHaveValue("First chat");
    await input.fill("Renamed chat");
    await renameModalSubmit(page, "sidebar-project-chat-rename-modal").click();
    await expect(firstRow).toHaveText("Renamed chat");
    await expect
      .poll(
        async () =>
          (await workspace.client.fetchAgents({ scope: "active" })).entries.find(
            ({ agent }) => agent.id === first.id,
          )?.agent.title,
      )
      .toBe("Renamed chat");
    await page.reload();
    await expect(firstRow).toHaveText("Renamed chat", { timeout: 30_000 });
    await project.getByRole("button", { name: "New chat" }).click();
    await expect(page).toHaveURL(new RegExp(`/workspace/${workspace.workspaceId}`));
    await expect(
      page.locator('[data-testid^="workspace-tab-draft"]').filter({ visible: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Message agent..." }).filter({ visible: true }),
    ).toBeVisible();
  } finally {
    await workspace.cleanup();
  }
});
