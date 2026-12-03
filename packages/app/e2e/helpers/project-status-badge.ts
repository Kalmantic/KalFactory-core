import { expect, type Page } from "@playwright/test";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

export interface StatusProject {
  seed: SeededWorkspace;
  workingWorkspaceId: string;
  workingWorkspaceDirectory: string;
  needsInputWorkspaceId: string;
  needsInputWorkspaceDirectory: string;
  secondWorkspaceTitle: string;
}

export async function seedStatusProject(options?: {
  sameDirectory?: boolean;
  distinctWorktrees?: boolean;
  secondWorkspaceTitle?: string;
}): Promise<StatusProject> {
  const seed = await seedWorkspace({
    repoPrefix: "project-status-badge-",
    title: options?.distinctWorktrees ? "Project checkout" : "Working workspace",
  });
  try {
    let workingWorkspaceId = seed.workspaceId;
    let workingWorkspaceDirectory = seed.workspaceDirectory;
    if (options?.distinctWorktrees) {
      const working = await seed.client.createWorkspace({
        source: {
          kind: "worktree",
          cwd: seed.repoPath,
          projectId: seed.projectId,
          worktreeSlug: "status-working",
        },
        title: "Working workspace",
      });
      if (!working.workspace) {
        throw new Error(working.error ?? "Failed to create the working worktree");
      }
      workingWorkspaceId = working.workspace.id;
      workingWorkspaceDirectory = working.workspace.workspaceDirectory;
    }
    const created = await seed.client.createWorkspace({
      source: options?.sameDirectory
        ? { kind: "directory", path: seed.repoPath, projectId: seed.projectId }
        : {
            kind: "worktree",
            cwd: seed.repoPath,
            projectId: seed.projectId,
            worktreeSlug: options?.distinctWorktrees ? "status-failed" : "status-needs-input",
          },
      title: options?.secondWorkspaceTitle ?? "Needs input workspace",
    });
    if (!created.workspace) {
      throw new Error(created.error ?? "Failed to create the second status workspace");
    }
    if (
      (created.workspace.workspaceDirectory === workingWorkspaceDirectory) !==
      (options?.sameDirectory === true)
    ) {
      throw new Error("Status workspace directory did not match the requested fixture");
    }
    return {
      seed,
      workingWorkspaceId,
      workingWorkspaceDirectory,
      needsInputWorkspaceId: created.workspace.id,
      needsInputWorkspaceDirectory: created.workspace.workspaceDirectory,
      secondWorkspaceTitle: options?.secondWorkspaceTitle ?? "Needs input workspace",
    };
  } catch (error) {
    await seed.cleanup();
    throw error;
  }
}

export async function openAndCollapseStatusProject(
  page: Page,
  project: StatusProject,
): Promise<void> {
  await gotoAppShell(page);
  await waitForSidebarHydration(page);
  await projectRow(page, project).click();
  await page.mouse.move(1200, 850);
  await expect(workspaceRow(page, "Working workspace")).toHaveCount(0);
}

export async function expandStatusProject(page: Page, project: StatusProject): Promise<void> {
  await projectRow(page, project).click();
  await expect(workspaceRow(page, "Working workspace")).toBeVisible();
}

export async function startWorkingWorkspace(
  project: StatusProject,
): Promise<{ id: string; status: string }> {
  return project.seed.client.createAgent({
    provider: "mock",
    cwd: project.workingWorkspaceDirectory,
    workspaceId: project.workingWorkspaceId,
    title: "Working agent",
    modeId: "load-test",
    model: "thirty-minute-stream",
    initialPrompt: "keep streaming for the test",
  });
}

export async function startNeedsInputWorkspace(project: StatusProject): Promise<void> {
  const agent = await project.seed.client.createAgent({
    provider: "mock",
    cwd: project.needsInputWorkspaceDirectory,
    workspaceId: project.needsInputWorkspaceId,
    title: "Needs input agent",
    modeId: "load-test",
    model: "thirty-minute-stream",
    initialPrompt: "emit a synthetic plan approval",
  });
  const result = await project.seed.client.waitForFinish(agent.id, 30_000);
  expect(result.status).toBe("permission");
}

export async function expectCollapsedProjectStatus(
  page: Page,
  project: StatusProject,
  status: "Working" | "Needs input" | "Failed",
): Promise<void> {
  await expect(projectRow(page, project).getByRole("status", { name: status })).toBeVisible({
    timeout: 60_000,
  });
}

export async function expectProjectStatusHidden(page: Page, project: StatusProject): Promise<void> {
  await expect(projectRow(page, project).getByRole("status")).toHaveCount(0, {
    timeout: 60_000,
  });
}

export async function expectWorkspaceStatus(
  page: Page,
  workspaceName: string,
  status: "running" | "needs_input" | "failed",
): Promise<void> {
  await expect(
    workspaceRow(page, workspaceName).getByTestId(`workspace-status-indicator-${status}`),
  ).toBeVisible({ timeout: 60_000 });
}

function projectGroup(page: Page, project: StatusProject) {
  return page.getByRole("group", { name: project.seed.projectDisplayName, exact: true });
}

function projectRow(page: Page, project: StatusProject) {
  return projectGroup(page, project)
    .getByRole("button")
    .filter({ hasText: project.seed.projectDisplayName })
    .first();
}

function workspaceRow(page: Page, workspaceName: string) {
  return page.getByRole("button", {
    name: new RegExp(`^${escapeRegExp(workspaceName)}(?:,|$)`),
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
