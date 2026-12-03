import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { connectSeedClient, type SeedDaemonClient } from "../support/helpers/seed-client";
import { createTempGitRepo, resolveTempRoot } from "../support/helpers/workspace";

const SECONDARY_HOST_ID = "status-online-empty-project-secondary";
const VIEW_STORAGE_KEY = "sidebar-view";

async function openSidebar(page: Page): Promise<void> {
  const toggle = page.getByTestId("menu-button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Open menu") await toggle.click();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  return { name, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function observeHostAndView(page: Page, hostId: string) {
  return page.evaluate(
    ({ serverId, storageKey }) => {
      const raw = localStorage.getItem(storageKey);
      const view = raw
        ? (
            JSON.parse(raw) as {
              state?: { groupMode?: string; hostFilters?: string[]; projectFilters?: string[] };
            }
          ).state
        : null;
      const runtime = (
        window as typeof window & {
          __openkalsHostRuntimeStore?: {
            getSnapshot: (id: string) => {
              connectionStatus: string;
              connectionEpoch: number;
            } | null;
          };
        }
      ).__openkalsHostRuntimeStore;
      const snapshot = runtime?.getSnapshot(serverId);
      return {
        groupMode: view?.groupMode ?? null,
        hostFilters: view?.hostFilters ?? null,
        projectFilters: view?.projectFilters ?? null,
        connectionStatus: snapshot?.connectionStatus ?? null,
        connectionEpoch: snapshot?.connectionEpoch ?? null,
      };
    },
    { serverId: hostId, storageKey: VIEW_STORAGE_KEY },
  );
}

test("status-grouped online empty project offers View projects without changing filters", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.resolve(process.cwd(), "../..");
  const sourcePaths = [
    "packages/app/e2e/browser/sidebar-status-online-empty-project.spec.ts",
    "packages/app/src/components/sidebar/sidebar-status-list.tsx",
    "packages/app/src/components/sidebar/empty-states.tsx",
  ];
  const audit = {
    schemaVersion: 1,
    boundary:
      "real project with zero workspaces → selected online host → status empty state → project grouping",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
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
    primaryPort: Number(getE2EDaemonPort()),
    secondaryPort: null as number | null,
    primaryHome: process.env.E2E_OPENKALS_HOME ?? null,
    secondaryHome: null as string | null,
    projectId: null as string | null,
    projectViewKey: null as string | null,
    onlineObservation: null as Awaited<ReturnType<typeof observeHostAndView>> | null,
    finalObservation: null as Awaited<ReturnType<typeof observeHostAndView>> | null,
    screenshots: {} as Record<string, Awaited<ReturnType<typeof capture>>>,
    completed: false,
    failure: null as string | null,
    cleanupErrors: [] as string[],
    logCopyErrors: [] as string[],
  };
  expect(audit.primaryPort).not.toBe(6767);
  let repo: Awaited<ReturnType<typeof createTempGitRepo>> | null = null;
  let secondary: IsolatedHostDaemon | null = null;
  let client: SeedDaemonClient | null = null;

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    repo = await createTempGitRepo("status-online-empty-project-");
    const secondaryHome = await mkdtemp(path.join(await resolveTempRoot(), "status-online-host-"));
    secondary = await startIsolatedHostDaemon(SECONDARY_HOST_ID, {
      openkalsHome: secondaryHome,
      preserveHome: Boolean(process.env.OPENKALS_E2E_TEMP_ROOT?.trim()),
    });
    audit.secondaryPort = secondary.port;
    audit.secondaryHome = secondary.openkalsHome;
    expect(secondary.port).not.toBe(6767);
    client = await connectSeedClient({ port: secondary.port });
    const created = await client.addProject(repo.path);
    expect(created.error).toBeNull();
    expect(created.project).not.toBeNull();
    const project = created.project!;
    audit.projectId = project.projectId;
    expect(
      (await client.listProjects()).projects.some((entry) => entry.projectId === project.projectId),
    ).toBe(true);
    expect(
      (await client.fetchWorkspaces({ filter: { projectId: project.projectId } })).entries,
    ).toEqual([]);

    await page.goto("/");
    const gate = await installDaemonWebSocketGate(page, { port: secondary.port });
    await addConnectedHostAndReload(page, {
      serverId: secondary.serverId,
      label: "Build Mac",
      port: secondary.port,
      primaryLabel: "Studio",
    });
    await gate.waitForServerMessage("project.list.response");
    await gate.waitForServerMessage("fetch_workspaces_response");
    await expect
      .poll(async () => (await observeHostAndView(page, secondary!.serverId)).connectionStatus)
      .toBe("online");
    await openSidebar(page);
    const projectRow = page
      .locator('[data-testid^="sidebar-project-row-"]')
      .filter({ hasText: project.projectDisplayName });
    await expect(projectRow).toBeVisible({ timeout: 30_000 });
    const rowTestId = await projectRow.getAttribute("data-testid");
    expect(rowTestId).not.toBeNull();
    const viewKey = rowTestId!.replace("sidebar-project-row-", "");
    audit.projectViewKey = viewKey;
    const newWorkspaceRow = page.getByTestId(`sidebar-project-new-workspace-row-${viewKey}`);
    await expect(newWorkspaceRow).toBeVisible();
    await expect(newWorkspaceRow).toContainText("New workspace");
    audit.screenshots.project = await capture(page, testInfo, "online-empty-project-before.png");

    await page.addInitScript(
      ({ hostId, projectViewKey }) => {
        localStorage.setItem(
          "sidebar-view",
          JSON.stringify({
            state: {
              groupMode: "status",
              hostFilters: [hostId],
              projectFilters: [projectViewKey],
              labelFilter: { labels: [] },
            },
            version: 6,
          }),
        );
      },
      { hostId: secondary.serverId, projectViewKey: viewKey },
    );
    await page.evaluate(() => {
      const nonce = localStorage.getItem("@openkals:e2e-seed-nonce");
      if (!nonce) throw new Error("Expected e2e seed nonce before status reload");
      localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
    });
    await page.reload();
    await openSidebar(page);
    await expect(page.getByTestId("sidebar-status-list-scroll")).toBeVisible();
    await gate.waitForServerMessage("project.list.response", 2);
    await gate.waitForServerMessage("fetch_workspaces_response", 2);
    await expect
      .poll(async () => observeHostAndView(page, secondary!.serverId))
      .toMatchObject({
        groupMode: "status",
        hostFilters: [secondary.serverId],
        projectFilters: [viewKey],
        connectionStatus: "online",
      });
    audit.onlineObservation = await observeHostAndView(page, secondary.serverId);
    await expect(page.locator('[data-testid^="sidebar-workspace-row-"]')).toHaveCount(0);
    await expect(page.getByTestId("sidebar-host-offline")).toHaveCount(0);
    await expect(page.getByText("No Factories yet", { exact: true })).toHaveCount(0);
    const empty = page.getByTestId("sidebar-status-no-workspaces");
    try {
      await expect(empty).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      audit.screenshots.red = await capture(page, testInfo, "online-empty-project-red.png");
      throw error;
    }
    await expect(empty).toContainText("No workspaces yet");
    const action = empty.getByRole("button", { name: "View projects" });
    await expect(action).toHaveCount(1);
    await expect(action).toBeInViewport({ ratio: 1 });
    audit.screenshots.empty = await capture(page, testInfo, "online-empty-project-status.png");
    const search = page.getByPlaceholder("Search projects...");
    await search.fill(project.projectDisplayName);
    await expect(page.getByTestId("sidebar-filter-empty-state")).toBeVisible();
    await expect(empty).toHaveCount(0);
    audit.screenshots.filtered = await capture(page, testInfo, "online-empty-project-filtered.png");
    await search.fill("");
    await expect(empty).toBeVisible();
    const createCountsBefore = {
      workspace: gate.getClientRequestCount("workspace.create.request"),
      agent: gate.getClientRequestCount("create_agent_request"),
    };
    await action.focus();
    await expect(action).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(projectRow).toBeVisible({ timeout: 30_000 });
    await expect(newWorkspaceRow).toBeVisible();
    await expect(newWorkspaceRow).toContainText("New workspace");
    await expect
      .poll(async () => observeHostAndView(page, secondary!.serverId))
      .toMatchObject({
        groupMode: "project",
        hostFilters: [secondary.serverId],
        projectFilters: [viewKey],
      });
    audit.finalObservation = await observeHostAndView(page, secondary.serverId);
    expect(gate.getClientRequestCount("workspace.create.request")).toBe(
      createCountsBefore.workspace,
    );
    expect(gate.getClientRequestCount("create_agent_request")).toBe(createCountsBefore.agent);
    expect(
      (await client.fetchWorkspaces({ filter: { projectId: project.projectId } })).entries,
    ).toEqual([]);
    audit.screenshots.returned = await capture(page, testInfo, "online-empty-project-returned.png");
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (!audit.screenshots.red) {
      try {
        audit.screenshots.diagnostic = await capture(
          page,
          testInfo,
          "online-empty-project-diagnostic.png",
        );
      } catch {
        // Preserve the original failure when the page is no longer capturable.
      }
    }
    throw error;
  } finally {
    if (client) {
      if (audit.projectId) {
        await client.removeProject(audit.projectId).catch((error) => {
          audit.cleanupErrors.push(`removeProject: ${String(error)}`);
        });
      }
      await client.close().catch((error) => {
        audit.cleanupErrors.push(`client.close: ${String(error)}`);
      });
    }
    if (secondary) {
      await secondary.close().catch((error) => {
        audit.cleanupErrors.push(`secondary.close: ${String(error)}`);
      });
    }
    if (repo) {
      await repo.cleanup().catch((error) => {
        audit.cleanupErrors.push(`repo.cleanup: ${String(error)}`);
      });
    }
    for (const [home, name] of [
      [audit.primaryHome, "primary-daemon.log"],
      [audit.secondaryHome, "secondary-daemon.log"],
    ] as const) {
      if (!home) continue;
      try {
        await copyFile(path.join(home, "daemon.log"), testInfo.outputPath(name));
      } catch (error) {
        audit.logCopyErrors.push(`${name}: ${String(error)}`);
      }
    }
    await writeFile(
      testInfo.outputPath("status-online-empty-project-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
  expect(audit.cleanupErrors).toEqual([]);
});
