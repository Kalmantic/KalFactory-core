import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { connectSeedClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

test("Factory stations open only through their disclosure", async ({ page }) => {
  const parent = await mkdtemp(path.join(tmpdir(), "sidebar-factory-disclosure-"));
  const directory = path.join(parent, "factory-20261101-1200-abcd");
  await mkdir(directory);
  const client = await connectSeedClient();
  let projectId: string | null = null;
  try {
    const created = await client.createWorkspace({
      source: { kind: "directory", path: directory },
      title: "Disclosure test",
    });
    if (!created.workspace) throw new Error(created.error ?? "Workspace creation failed");
    const workspace = created.workspace;
    projectId = workspace.projectId;
    const key = `${getServerId()}:${workspace.id}`;
    await gotoAppShell(page);
    const project = page.getByRole("group", { name: "Disclosure test" });
    await expect(project).toBeVisible({ timeout: 30_000 });
    const workspaces = project.getByRole("button", { name: "Workspaces" });
    await expect(workspaces).toHaveAttribute("aria-expanded", "false");
    await workspaces.click();
    const row = page.getByTestId(`sidebar-workspace-row-${key}`).first();
    const toggle = page.getByTestId(`sidebar-factory-disclosure-${key}`).first();
    const tree = page.getByTestId(`sidebar-factory-tree-${key}`).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(tree).toBeVisible();
    await expect(page).not.toHaveURL(/\/workspace\//);
    await toggle.click();
    await expect(tree).not.toBeVisible();
    await row.click();
    await expect(page).toHaveURL(/\/workspace\//);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const agent = await client.createAgent({
      provider: "mock",
      cwd: directory,
      workspaceId: workspace.id,
      title: "Activity",
    });
    await client.waitForAgentUpsert(agent.id, (snapshot) => snapshot.status === "idle", 30_000);
    await expect(tree).not.toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  } finally {
    if (projectId) await client.removeProject(projectId);
    await client.close();
    await rm(parent, { recursive: true, force: true });
  }
});
