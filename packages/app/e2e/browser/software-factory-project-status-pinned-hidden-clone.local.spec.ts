import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentSnapshotPayload } from "@openkals/protocol/messages";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import {
  expectMobileAgentSidebarVisible,
  openMobileAgentSidebar,
} from "../support/helpers/sidebar";
import {
  expectCollapsedProjectStatus,
  openAndCollapseStatusProject,
  seedStatusProject,
  startWorkingWorkspace,
  type StatusProject,
} from "../helpers/project-status-badge";

async function captureFailure(page: Page, testInfo: TestInfo, name: string) {
  try {
    const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
    return { name, sha256: createHash("sha256").update(bytes).digest("hex") };
  } catch {
    return null;
  }
}

async function createAudit() {
  const root = path.resolve(process.cwd(), "../..");
  const sourcePaths = [
    "packages/app/e2e/browser/software-factory-project-status-pinned-hidden-clone.local.spec.ts",
    "packages/app/e2e/helpers/project-status-badge.ts",
    "packages/app/src/components/sidebar/sidebar-projection.ts",
    "packages/app/src/components/sidebar-workspace-list.tsx",
    "packages/app/src/hooks/use-sidebar-pins.ts",
    "packages/app/src/hooks/sidebar-workspaces-view-model.ts",
    "packages/app/src/hooks/use-sidebar-workspaces-list.ts",
    "packages/app/src/utils/factory-occupancy.ts",
    "packages/app/src/utils/factory-sidebar.ts",
    "packages/app/src/utils/sidebar-project-row-model.ts",
  ];
  return {
    schemaVersion: 1,
    surface: "pinned Working row with hidden same-directory Needs input sibling",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }).toString().trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (sourcePath) => [
          sourcePath,
          createHash("sha256")
            .update(await readFile(path.join(root, sourcePath)))
            .digest("hex"),
        ]),
      ),
    ),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    permissionCheckpoint: null as null | Record<string, unknown>,
    publicSnapshot: null as null | Record<string, unknown>,
    preconditionsPassed: false,
    uiOracleAttempted: false,
    uiOraclePassed: false,
    screenshots: [] as Array<{ name: string; sha256: string }>,
    navigationTarget: null as string | null,
    postNavigation: null as null | {
      hiddenWorkspaceRowVisible: boolean;
      pinnedWorkspaceRowCount: number;
      returnedToPinned: boolean;
      reopenedHidden: boolean;
    },
    failure: null as string | null,
    cleanup: {
      removalReturnedBothWorkspaces: false,
      projectAbsent: false,
      workspacesAbsent: false,
      activeAgentsAbsent: false,
      repoAbsent: false,
    },
    cleanupError: null as string | null,
  };
}

async function capturePublicState(input: {
  project: StatusProject;
  workingAgentId: string;
  hiddenAgentId: string;
  pinnedAt: string;
  waitForFinishStatus: string;
}) {
  const { project } = input;
  const workspaces = (
    await project.seed.client.fetchWorkspaces({ filter: { projectId: project.seed.projectId } })
  ).entries;
  const agents = (await project.seed.client.fetchAgents({ scope: "active" })).entries;
  const workingWorkspace = workspaces.find((entry) => entry.id === project.workingWorkspaceId);
  const hiddenWorkspace = workspaces.find((entry) => entry.id === project.needsInputWorkspaceId);
  const workingSnapshot = agents.find((entry) => entry.agent.id === input.workingAgentId)?.agent as
    | AgentSnapshotPayload
    | undefined;
  const hiddenSnapshot = agents.find((entry) => entry.agent.id === input.hiddenAgentId)?.agent as
    | AgentSnapshotPayload
    | undefined;
  expect(workingWorkspace).toMatchObject({ pinnedAt: input.pinnedAt });
  expect(hiddenWorkspace).toMatchObject({ pinnedAt: null });
  expect(workingSnapshot).toMatchObject({
    id: input.workingAgentId,
    workspaceId: project.workingWorkspaceId,
    status: "running",
  });
  expect(hiddenSnapshot).toMatchObject({
    id: input.hiddenAgentId,
    workspaceId: project.needsInputWorkspaceId,
  });
  expect(hiddenSnapshot?.pendingPermissions.length).toBeGreaterThan(0);
  return {
    projectId: project.seed.projectId,
    sameDirectory: project.workingWorkspaceDirectory,
    workingWorkspace: { id: workingWorkspace?.id, pinnedAt: input.pinnedAt },
    hiddenWorkspace: { id: hiddenWorkspace?.id, pinnedAt: null },
    workingAgent: {
      id: workingSnapshot?.id,
      workspaceId: workingSnapshot?.workspaceId,
      status: workingSnapshot?.status,
    },
    hiddenAgent: {
      id: hiddenSnapshot?.id,
      workspaceId: hiddenSnapshot?.workspaceId,
      status: hiddenSnapshot?.status,
      attentionReason: hiddenSnapshot?.attentionReason,
      pendingPermissionIds: hiddenSnapshot?.pendingPermissions.map((request) => request.id),
      waitForFinishStatus: input.waitForFinishStatus,
    },
  };
}

test("a pinned Working row still exposes its hidden same-directory Needs input sibling", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const audit = await createAudit();
  expect(audit.daemonPort).toBeGreaterThan(0);
  expect(audit.daemonPort).not.toBe(6767);
  const project = await seedStatusProject({ sameDirectory: true });

  try {
    expect(project.workingWorkspaceId).not.toBe(project.needsInputWorkspaceId);
    expect(project.workingWorkspaceDirectory).toBe(project.needsInputWorkspaceDirectory);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAndCollapseStatusProject(page, project);

    const workingAgent = await startWorkingWorkspace(project);
    await project.seed.client.waitForAgentUpsert(
      workingAgent.id,
      (agent) => agent.status === "running",
      30_000,
    );
    await expectCollapsedProjectStatus(page, project, "Working");

    const hiddenAgent = await project.seed.client.createAgent({
      provider: "mock",
      cwd: project.needsInputWorkspaceDirectory,
      workspaceId: project.needsInputWorkspaceId,
      title: "Hidden Needs input agent",
      modeId: "load-test",
      model: "thirty-minute-stream",
      initialPrompt: "emit a synthetic plan approval",
    });
    const permissionResult = await project.seed.client.waitForFinish(hiddenAgent.id, 30_000);
    expect(permissionResult.status).toBe("permission");
    const checkpoint = (await project.seed.client.fetchAgent({ agentId: hiddenAgent.id }))
      ?.agent as AgentSnapshotPayload | undefined;
    audit.permissionCheckpoint = {
      waitForFinishStatus: permissionResult.status,
      agentStatus: checkpoint?.status,
      pendingPermissionIds: checkpoint?.pendingPermissions.map((request) => request.id),
      attentionReason: checkpoint?.attentionReason,
    };
    await project.seed.client.waitForAgentUpsert(
      hiddenAgent.id,
      (agent) => (agent as AgentSnapshotPayload).pendingPermissions.length > 0,
      30_000,
    );
    await expectCollapsedProjectStatus(page, project, "Needs input");

    // Pin while the project is expanded: the cue-only row must not depend on the saved collapse flag.
    const projectBeforePin = page
      .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
      .locator('[data-testid^="sidebar-project-row-"]');
    await projectBeforePin.click();
    // The same-directory projection shows one representative. Live agent timing can choose
    // either sibling before pinning; the aggregate status, not that choice, is the contract.
    await expect(
      page.getByTestId(
        new RegExp(
          `^sidebar-workspace-row-${getServerId()}:(?:${project.workingWorkspaceId}|${project.needsInputWorkspaceId})$`,
        ),
      ),
    ).toHaveCount(1);

    const pin = await project.seed.client.setWorkspacePinned(project.workingWorkspaceId, true);
    expect(pin.pinnedAt).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(pin.pinnedAt!))).toBe(false);
    audit.publicSnapshot = await capturePublicState({
      project,
      workingAgentId: workingAgent.id,
      hiddenAgentId: hiddenAgent.id,
      pinnedAt: pin.pinnedAt!,
      waitForFinishStatus: permissionResult.status,
    });

    audit.preconditionsPassed = true;

    // The pinned row remains about its own workspace; the sibling's cue belongs to the project.
    audit.uiOracleAttempted = true;
    for (const cell of [
      {
        theme: "light",
        width: 1280,
        height: 800,
        panel: "rgb(241, 244, 235)",
        amber: "rgb(123, 93, 57)",
      },
      {
        theme: "dark",
        width: 1280,
        height: 800,
        panel: "rgb(42, 37, 25)",
        amber: "rgb(192, 150, 100)",
      },
      {
        theme: "light",
        width: 390,
        height: 844,
        panel: "rgb(241, 244, 235)",
        amber: "rgb(123, 93, 57)",
      },
      {
        theme: "dark",
        width: 390,
        height: 844,
        panel: "rgb(42, 37, 25)",
        amber: "rgb(192, 150, 100)",
      },
    ] as const) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
      if (cell.width === 390 && cell.theme === "light") {
        await openMobileAgentSidebar(page);
        await expectMobileAgentSidebarVisible(page);
      }
      // The expand click leaves pointer hover on the row. Compare its resting neutral shell.
      await page.mouse.move(cell.width - 20, 40);
      const sidebar = page.getByTestId("sidebar-project-workspace-list-scroll");
      const pinnedRow = page
        .getByTestId("sidebar-pinned-section")
        .getByTestId(`sidebar-workspace-row-${getServerId()}:${project.workingWorkspaceId}`);
      const projectRow = sidebar
        .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
        .locator('[data-testid^="sidebar-project-row-"]');
      const projectRowId = await projectRow.getAttribute("data-testid");
      expect(projectRowId).toMatch(/^sidebar-project-row-.+$/);
      const projectViewKey = projectRowId!.slice("sidebar-project-row-".length);
      await expect(pinnedRow).toBeVisible({ timeout: 30_000 });
      await expect(pinnedRow).toBeInViewport({ ratio: 1 });
      await expect(pinnedRow.getByRole("status", { name: "Working" })).toBeVisible();
      await expect(projectRow).toBeVisible();
      const projectMark = projectRow.getByRole("status", { name: "Needs input" });
      await expect(projectMark).toBeVisible();
      await expect(projectMark).toHaveCSS("background-color", cell.panel);
      await expect(projectMark.locator("svg")).toHaveCSS("fill", cell.amber);
      await projectRow.hover();
      await expect(projectMark).toBeVisible();
      await expect(
        page.getByTestId(`sidebar-project-new-workspace-row-${projectViewKey}`),
      ).toHaveCount(0);
      await expect(page.getByTestId(`sidebar-workspace-list-${projectViewKey}`)).toHaveCount(0);
      await expect(page.getByTestId(`sidebar-project-show-more-${projectViewKey}`)).toHaveCount(0);
      await expect(
        page.getByTestId(`sidebar-workspace-row-${getServerId()}:${project.needsInputWorkspaceId}`),
      ).toHaveCount(0);
      const screenshot = await page.screenshot({
        path: testInfo.outputPath(`pinned-hidden-needs-input-${cell.theme}-${cell.width}.png`),
        fullPage: true,
      });
      audit.screenshots.push({
        name: `pinned-hidden-needs-input-${cell.theme}-${cell.width}.png`,
        sha256: createHash("sha256").update(screenshot).digest("hex"),
      });
    }

    const projectRow = page
      .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
      .locator('[data-testid^="sidebar-project-row-"]');
    await projectRow.click();
    await expect(page).toHaveURL(
      new RegExp(`/h/${getServerId()}/workspace/${project.needsInputWorkspaceId}(?:[?#]|$)`),
    );
    audit.navigationTarget = page.url();
    await openMobileAgentSidebar(page);
    await expectMobileAgentSidebarVisible(page);
    const hiddenWorkspaceRow = page.getByTestId(
      `sidebar-workspace-row-${getServerId()}:${project.needsInputWorkspaceId}`,
    );
    await expect(hiddenWorkspaceRow).toBeVisible();
    const pinnedWorkspaceRow = page
      .getByTestId("sidebar-pinned-section")
      .getByTestId(`sidebar-workspace-row-${getServerId()}:${project.workingWorkspaceId}`);
    await expect(pinnedWorkspaceRow).toHaveCount(1);
    await expect(pinnedWorkspaceRow).toBeVisible();
    await expect(pinnedWorkspaceRow.getByRole("status", { name: "Working" })).toBeVisible();
    const postNavigationShot = await page.screenshot({
      path: testInfo.outputPath("pinned-and-selected-hidden-dark-390.png"),
      fullPage: true,
    });
    audit.screenshots.push({
      name: "pinned-and-selected-hidden-dark-390.png",
      sha256: createHash("sha256").update(postNavigationShot).digest("hex"),
    });

    await pinnedWorkspaceRow.click();
    await expect(page).toHaveURL(
      new RegExp(`/h/${getServerId()}/workspace/${project.workingWorkspaceId}(?:[?#]|$)`),
    );
    await openMobileAgentSidebar(page);
    await expectMobileAgentSidebarVisible(page);
    await expect(pinnedWorkspaceRow).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
        .getByRole("status", { name: "Needs input" }),
    ).toBeVisible();
    await projectRow.click();
    await expect(page).toHaveURL(
      new RegExp(`/h/${getServerId()}/workspace/${project.needsInputWorkspaceId}(?:[?#]|$)`),
    );
    await openMobileAgentSidebar(page);
    await expectMobileAgentSidebarVisible(page);
    await expect(hiddenWorkspaceRow).toBeVisible();
    await expect(pinnedWorkspaceRow).toBeVisible();
    audit.postNavigation = {
      hiddenWorkspaceRowVisible: true,
      pinnedWorkspaceRowCount: await pinnedWorkspaceRow.count(),
      returnedToPinned: true,
      reopenedHidden: true,
    };
    audit.uiOraclePassed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const name = audit.uiOracleAttempted ? "pinned-hidden-needs-input-red.png" : "diagnostic.png";
    const failure = await captureFailure(page, testInfo, name);
    if (failure) audit.screenshots.push(failure);
    throw error;
  } finally {
    try {
      const removal = await project.seed.client.removeProject(project.seed.projectId);
      audit.cleanup.removalReturnedBothWorkspaces =
        removal.removedWorkspaceIds.includes(project.workingWorkspaceId) &&
        removal.removedWorkspaceIds.includes(project.needsInputWorkspaceId);
      audit.cleanup.projectAbsent = !(await project.seed.client.listProjects()).projects.some(
        (entry) => entry.projectId === project.seed.projectId,
      );
      audit.cleanup.workspacesAbsent =
        (
          await project.seed.client.fetchWorkspaces({
            filter: { projectId: project.seed.projectId },
          })
        ).entries.length === 0;
      audit.cleanup.activeAgentsAbsent =
        (await project.seed.client.fetchAgents({ scope: "active" })).entries.length === 0;
      await project.seed.cleanup();
      audit.cleanup.repoAbsent = !existsSync(project.seed.repoPath);
      expect(Object.values(audit.cleanup)).toEqual([true, true, true, true, true]);
    } catch (error) {
      audit.cleanupError = String(error);
      await project.seed.cleanup();
    }
    await writeFile(
      testInfo.outputPath("pinned-hidden-clone-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
  if (audit.cleanupError) {
    throw new Error(`Pinned hidden-sibling fixture cleanup failed: ${audit.cleanupError}`);
  }
});
