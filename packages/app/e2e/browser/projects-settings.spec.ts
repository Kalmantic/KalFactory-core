import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test as base, type Page } from "../support/fixtures";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import {
  blockopenKalsConfigWrites,
  bumpopenKalsConfigOnDisk,
  chooseProjectIconImage,
  clickReloadProjectSettings,
  clickRetryProjectSettingsSave,
  clickSaveProjectSettings,
  commitopenKalsConfig,
  corruptopenKalsConfig,
  editWorktreeSetup,
  expectEmptyScriptList,
  expectProjectHostContextHidden,
  expectNoEditableTarget,
  expectNoProjectSettingsError,
  expectNoUncommittedSetupWarning,
  expectProjectEditFailed,
  expectProjectEditName,
  expectProjectEditSaved,
  expectProjectEditsSaveDisabled,
  expectProjectSettingsError,
  expectProjectSettingsFormHidden,
  expectProjectSettingsFormVisible,
  expectProjectTitle,
  expectProjectSettingsHistoryRoundTrip,
  expectSaveButtonDisabled,
  expectScriptRowCount,
  expectWriteFailedCalloutActions,
  expectUncommittedSetupWarning,
  fillProjectIconUrl,
  fillProjectName,
  installDaemonConnectionGate,
  installReadTransportFailure,
  navigateToProjectSettings,
  openProjectEditSheet,
  openProjectSettings,
  openProjects,
  removeProjectScript,
  restoreopenKalsConfig,
  returnToProjectsList,
  saveProjectEdits,
  unblockopenKalsConfigWrites,
} from "../support/helpers/project-settings";
import { gotoAppShell } from "../support/helpers/app";
import { openCompactSettings } from "../support/helpers/settings";
import {
  addProjectFlowInput,
  chooseAddProjectMethod,
  openAddProjectFlow,
} from "../support/helpers/add-project-flow";
import { createTempGitRepo } from "../support/helpers/workspace";
import {
  buildNewWorkspaceRoute,
  buildProjectsSettingsRoute,
  buildSettingsRoute,
} from "@/utils/host-routes";
import { getServerId } from "../support/helpers/server-id";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";

const updatedSetup = ["npm install", "npm run build"];

type ScriptTooltipLocator = ReturnType<Page["getByTestId"]>;

async function scriptTooltipPaint(tooltip: ScriptTooltipLocator) {
  return tooltip.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const text = element.querySelector("span") ?? element;
    const range = document.createRange();
    range.selectNodeContents(text);
    const glyph = range.getBoundingClientRect();
    return {
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      glyph: { x: glyph.x, y: glyph.y, width: glyph.width, height: glyph.height },
      background: getComputedStyle(element).backgroundColor,
      foreground: getComputedStyle(text).color,
      opacity: Number(getComputedStyle(element).opacity),
      textFontSize: Number.parseFloat(getComputedStyle(text).fontSize),
      surfaceOverflowX: element.scrollWidth - element.clientWidth,
      surfaceOverflowY: element.scrollHeight - element.clientHeight,
    };
  });
}

async function scriptRowFocusState(edit: Locator, title: Locator) {
  const outline = await edit.evaluate((element) => ({
    color: getComputedStyle(element).outlineColor,
    style: getComputedStyle(element).outlineStyle,
    width: getComputedStyle(element).outlineWidth,
    offset: getComputedStyle(element).outlineOffset,
  }));
  const neutralText = await title.evaluate((element) => getComputedStyle(element).color);
  return { outline, neutralText };
}

function expectNeutralScriptRowFocus({
  outline,
  neutralText,
}: Awaited<ReturnType<typeof scriptRowFocusState>>) {
  expect(outline).toEqual({
    color: neutralText,
    style: "solid",
    width: "2px",
    offset: "2px",
  });
}

async function tabToScriptRow(page: Page, edit: Locator): Promise<number> {
  for (let step = 0; step < 50; step += 1) {
    if (await edit.evaluate((element) => document.activeElement === element)) return step;
    await page.keyboard.press("Tab");
  }
  if (await edit.evaluate((element) => document.activeElement === element)) return 50;
  throw new Error("Script Edit row was not reachable by natural Tab order");
}

function contrastRatio(first: string, second: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Unmeasurable tooltip color: ${color}`);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  };
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// Smallest valid square PNG the daemon will accept as a custom project icon.
const PNG_1X1 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
]);

interface ProjectsSettingsProject {
  name: string;
  path: string;
}

interface ProjectsSettingsFixtures {
  editableProject: ProjectsSettingsProject;
  gitlabRemoteProject: ProjectsSettingsProject;
}

const initialopenKalsConfig = {
  worktree: {
    setup: ["echo initial setup"],
    teardown: "echo cleanup",
    customWorktreeField: "preserved",
  },
  scripts: {
    dev: {
      command: "npm run dev",
      type: "server",
      port: 3000,
      customScriptField: "preserved",
    },
  },
  customTopLevelField: "preserved",
};

const test = base.extend<ProjectsSettingsFixtures>({
  editableProject: async ({ page: _page }, provide) => {
    const workspace = await seedWorkspace({
      repoPrefix: "projects-settings-",
      repo: { openkalsConfig: initialopenKalsConfig },
    });

    await provide({
      name: workspace.projectDisplayName,
      path: workspace.repoPath,
    });

    // Defensive: restore directory write permission in case the test left it blocked
    // (write_failed test), so that cleanup can remove files inside.
    await chmod(workspace.repoPath, 0o755).catch(() => undefined);
    await workspace.cleanup();
  },
  gitlabRemoteProject: async ({ page: _page }, provide) => {
    const workspace = await seedWorkspace({
      repoPrefix: "projects-settings-gitlab-",
      repo: {
        openkalsConfig: initialopenKalsConfig,
        originUrl: "https://gitlab.com/acme/app.git",
      },
    });

    await provide({
      name: workspace.projectDisplayName,
      path: workspace.repoPath,
    });

    await workspace.cleanup();
  },
});

async function expectProjectConfigSaved(project: ProjectsSettingsProject): Promise<void> {
  await expect
    .poll(
      async () => {
        const contents = await readProjectConfigFile(project);
        return JSON.parse(contents) as unknown;
      },
      {
        timeout: 30_000,
      },
    )
    .toMatchObject({
      worktree: {
        setup: updatedSetup,
        teardown: initialopenKalsConfig.worktree.teardown,
        customWorktreeField: initialopenKalsConfig.worktree.customWorktreeField,
      },
      scripts: {
        dev: {
          command: initialopenKalsConfig.scripts.dev.command,
          type: initialopenKalsConfig.scripts.dev.type,
          port: initialopenKalsConfig.scripts.dev.port,
          customScriptField: initialopenKalsConfig.scripts.dev.customScriptField,
        },
      },
      customTopLevelField: initialopenKalsConfig.customTopLevelField,
    });

  const savedConfig = await readProjectConfigFile(project);
  expect(savedConfig).toBe(`${JSON.stringify(JSON.parse(savedConfig), null, 2)}\n`);
}

async function readProjectConfigFile(project: ProjectsSettingsProject): Promise<string> {
  return readFile(path.join(project.path, "openkals.json"), "utf8");
}

async function addProjectFromSidebar(page: Page, projectPath: string): Promise<string> {
  await openAddProjectFlow(page);
  await chooseAddProjectMethod(page, "directory-search");

  const input = addProjectFlowInput(page);
  await input.fill(projectPath);
  await page.keyboard.press("Enter");

  const projectRow = page
    .locator('[data-testid^="sidebar-project-row-"]')
    .filter({ hasText: path.basename(projectPath) })
    .first();
  await expect(projectRow).toBeVisible({ timeout: 30_000 });

  const testId = await projectRow.getAttribute("data-testid");
  expect(testId).not.toBeNull();
  return testId!.replace("sidebar-project-row-", "");
}

async function openProjectSettingsFromSidebar(page: Page, projectId: string): Promise<void> {
  const projectRow = page.getByTestId(`sidebar-project-row-${projectId}`);
  await expect(projectRow).toBeVisible({ timeout: 30_000 });
  await projectRow.hover();

  const kebab = page.getByTestId(`sidebar-project-kebab-${projectId}`);
  await expect(kebab).toBeVisible({ timeout: 10_000 });
  await kebab.click();

  const openSettingsItem = page.getByTestId(`sidebar-project-menu-open-settings-${projectId}`);
  await expect(openSettingsItem).toBeVisible({ timeout: 10_000 });
  await openSettingsItem.click();
}

test.describe("Projects settings", () => {
  test("generated project icons stay square in the list and edit sheet", async ({
    page,
    editableProject,
  }, testInfo) => {
    const evidenceDir = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
      "br04-project-icon",
    );
    await mkdir(evidenceDir, { recursive: true });
    const cells: Array<{
      colorScheme: "light" | "dark";
      width: number;
      surface: "list" | "edit";
      icon: { width: string; height: string; borderRadius: string };
      screenshot: string;
      screenshotSha256: string;
    }> = [];
    const capture = async (
      icon: Locator,
      colorScheme: "light" | "dark",
      width: number,
      surface: "list" | "edit",
      expectedSize: number,
    ) => {
      const measured = await icon.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          width: style.width,
          height: style.height,
          borderRadius: style.borderRadius,
        };
      });
      expect(measured).toEqual({
        width: `${expectedSize}px`,
        height: `${expectedSize}px`,
        borderRadius: "0px",
      });
      const screenshot = path.join(evidenceDir, `${colorScheme}-${width}-${surface}.png`);
      const png = await page.screenshot({ path: screenshot });
      cells.push({
        colorScheme,
        width,
        surface,
        icon: measured,
        screenshot,
        screenshotSha256: createHash("sha256").update(png).digest("hex"),
      });
    };
    expect(getE2EDaemonPort()).not.toBe("6767");

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        if (width === 390) {
          await gotoAppShell(page);
          await openCompactSettings(page, buildNewWorkspaceRoute());
          await page.getByRole("button", { name: "Projects", exact: true }).click();
        } else {
          await openProjects(page);
        }

        const row = page.getByRole("button", { name: `Edit ${editableProject.name}` });
        await expect(row).toBeVisible();
        const listIcon = row.getByTestId("project-icon-generated");
        await expect(listIcon).toBeVisible();
        await capture(listIcon, colorScheme, width, "list", 16);

        await openProjectSettings(page, editableProject.name);
        await openProjectEditSheet(page);
        const sheet = page.getByTestId("project-edit-sheet");
        // AdaptiveModalSheet portals its content outside the root testID on compact.
        const previewIcon = page
          .getByTestId("project-icon-generated")
          .filter({ visible: true })
          .last();
        await expect(previewIcon).toBeVisible();
        await expect(previewIcon).toBeInViewport({ ratio: 1 });
        await capture(previewIcon, colorScheme, width, "edit", 40);
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(sheet).not.toBeVisible();
      }
    }
    const sourcePath = path.resolve(__dirname, "../../src/components/project-icon-view.tsx");
    const sourceSha256 = createHash("sha256")
      .update(await readFile(sourcePath))
      .digest("hex");
    const testPath = path.resolve(__dirname, "projects-settings.spec.ts");
    const testSha256 = createHash("sha256")
      .update(await readFile(testPath))
      .digest("hex");
    await writeFile(
      path.join(evidenceDir, "manifest.json"),
      `${JSON.stringify(
        {
          requirement: "BR-04",
          completed: true,
          hostBaseRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
          sourcePath,
          sourceSha256,
          testPath,
          testSha256,
          isolatedDaemonPort: getE2EDaemonPort(),
          isolatedDaemonHome: process.env.E2E_OPENKALS_HOME ?? null,
          cells,
        },
        null,
        2,
      )}\n`,
    );
  });

  test("freshly-added project with no workspace is editable from the sidebar without a reload", async ({
    page,
  }) => {
    const repo = await createTempGitRepo("projects-settings-empty-");
    const client = await connectSeedClient();
    let projectId: string | null = null;

    try {
      await gotoAppShell(page);

      projectId = await addProjectFromSidebar(page, repo.path);
      await openProjectSettingsFromSidebar(page, projectId);

      await expectProjectSettingsFormVisible(page);
      await expect(page.getByTestId("project-settings-back-button")).not.toBeVisible();
    } finally {
      if (projectId) {
        await client.removeProject(projectId).catch(() => undefined);
      }
      await client.close().catch(() => undefined);
      await repo.cleanup().catch(() => undefined);
    }
  });

  test("user edits worktree setup from the projects page", async ({ page, editableProject }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await expectNoUncommittedSetupWarning(page);
    await editWorktreeSetup(page, updatedSetup);
    await clickSaveProjectSettings(page);
    await expectProjectConfigSaved(editableProject);
    await expectUncommittedSetupWarning(page);

    commitopenKalsConfig(editableProject.path);
    await returnToProjectsList(page);
    await openProjectSettings(page, editableProject.name);
    await expectNoUncommittedSetupWarning(page);
  });

  test("project navigation stays inside the selected host", async ({ page, editableProject }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await expectProjectHostContextHidden(page);
    await returnToProjectsList(page);
    await openProjectSettings(page, editableProject.name);
    await expectProjectSettingsHistoryRoundTrip(page, editableProject.name);
  });

  test("user edits worktree setup on a non-GitHub remote project", async ({
    page,
    gitlabRemoteProject,
  }) => {
    expect(gitlabRemoteProject.name).toBe(path.basename(gitlabRemoteProject.path));
    await openProjects(page);
    await openProjectSettings(page, gitlabRemoteProject.name);
    await editWorktreeSetup(page, updatedSetup);
    await clickSaveProjectSettings(page);
    await expectProjectConfigSaved(gitlabRemoteProject);
  });

  test("user renames a project from the edit sheet", async ({ page, editableProject }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await openProjectEditSheet(page);
    await fillProjectName(page, "Renamed project");
    await saveProjectEdits(page);

    await expectProjectEditSaved(page);
    await expectProjectTitle(page, "Renamed project");
  });

  test("reopening the edit sheet seeds from the saved project", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await openProjectEditSheet(page);
    await fillProjectName(page, "Renamed project");
    await saveProjectEdits(page);
    await expectProjectEditSaved(page);

    await openProjectEditSheet(page);

    await expectProjectEditName(page, "Renamed project");
    await expectProjectEditsSaveDisabled(page);
  });

  test("user picks a custom project icon from a file", async ({ page, editableProject }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await openProjectEditSheet(page);
    await chooseProjectIconImage(page, {
      name: "logo.png",
      mimeType: "image/png",
      buffer: PNG_1X1,
    });
    await saveProjectEdits(page);

    await expectProjectEditSaved(page);
  });

  test("user sets a project name and icon in one save", async ({ page, editableProject }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await openProjectEditSheet(page);
    await fillProjectName(page, "Both at once");
    await chooseProjectIconImage(page, {
      name: "logo.png",
      mimeType: "image/png",
      buffer: PNG_1X1,
    });
    await saveProjectEdits(page);

    await expectProjectEditSaved(page);
    await expectProjectTitle(page, "Both at once");
  });

  test("project edit keeps a rejected icon URL actionable", async ({ page, editableProject }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);
    await openProjectEditSheet(page);
    await fillProjectIconUrl(page, "file:///etc/passwd");
    await saveProjectEdits(page);

    await expectProjectEditFailed(page, "URL must use HTTP or HTTPS without credentials");
  });
});

test.describe("Projects settings — compact navigation", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("project Back returns through Projects and Settings without reopening the project", async ({
    page,
    editableProject,
  }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());
    await page.getByRole("button", { name: "Projects", exact: true }).click();
    await expect(page).toHaveURL(buildProjectsSettingsRoute(getServerId()));

    await openProjectSettings(page, editableProject.name);
    await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Back to projects", exact: true })).toHaveCount(
      0,
    );

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(buildProjectsSettingsRoute(getServerId()));

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(buildSettingsRoute());
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  });
});

test.describe("Projects settings — error UX", () => {
  test("stale-write callout appears on save, disables save, and reload clears it", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    // Bump the file on disk so the daemon detects a revision mismatch on save.
    await bumpopenKalsConfigOnDisk(editableProject.path);

    await clickSaveProjectSettings(page);

    await expectProjectSettingsError(page, "stale");
    await expectSaveButtonDisabled(page);

    await clickReloadProjectSettings(page);

    await expectNoProjectSettingsError(page, "stale");
    await expectProjectSettingsFormVisible(page);
  });

  test("invalid openkals.json shows read-error callout, reload after fix shows form", async ({
    page,
    editableProject,
  }) => {
    await corruptopenKalsConfig(editableProject.path);

    await openProjects(page);
    await navigateToProjectSettings(page, editableProject.name);

    await expectProjectSettingsError(page, "invalid");
    await expectProjectSettingsFormHidden(page);

    // Restore a valid config so the reload succeeds.
    await restoreopenKalsConfig(editableProject.path, initialopenKalsConfig);

    await clickReloadProjectSettings(page);

    await expectNoProjectSettingsError(page, "invalid");
    await expectProjectSettingsFormVisible(page);
  });

  test("write_failed callout appears on save with blocked directory, retry re-attempts, reload clears it", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    await blockopenKalsConfigWrites(editableProject.path);

    await clickSaveProjectSettings(page);

    await expectProjectSettingsError(page, "write_failed");
    await expectWriteFailedCalloutActions(page);

    await clickRetryProjectSettingsSave(page);
    await expectProjectSettingsError(page, "write_failed");

    await unblockopenKalsConfigWrites(editableProject.path);
    await clickReloadProjectSettings(page);
    await expectNoProjectSettingsError(page, "write_failed");
    await expectProjectSettingsFormVisible(page);
  });

  test("read-transport failure shows callout, reload recovers", async ({
    page,
    editableProject,
  }) => {
    // Reject read_project_config_request calls until the user clicks Reload.
    // This keeps automatic reconnect refetches from racing past the callout.
    const transportFailure = await installReadTransportFailure(page);

    await openProjects(page);
    await navigateToProjectSettings(page, editableProject.name);

    await expectProjectSettingsError(page, "transport");
    await expectProjectSettingsFormHidden(page);

    // Retry Reload until the refetch wins any in-flight error-state rendering.
    transportFailure.allowRecovery();
    await expect(async () => {
      await clickReloadProjectSettings(page);
      await expectNoProjectSettingsError(page, "transport", 3_000);
    }).toPass({ timeout: 15_000 });
    await expectProjectSettingsFormVisible(page);
  });

  test("project settings shows no-target state when daemon connection drops", async ({
    page,
    editableProject,
  }) => {
    const gate = await installDaemonConnectionGate(page);

    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    // Closing with code 1001 (Going Away) transitions DaemonClient to "error" state.
    // The NoEditableTarget UI renders via isHostGone check regardless of state.
    await gate.drop();

    await expectNoEditableTarget(page);
  });

  test("project detail does not render a second host selector", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    await expectProjectHostContextHidden(page);
  });

  test("script removal via kebab menu removes the row from the form", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    await expectScriptRowCount(page, 1);

    await removeProjectScript(page, "dev");

    await expectScriptRowCount(page, 0);
    await expectEmptyScriptList(page);
    await clickSaveProjectSettings(page);
    await expectNoUncommittedSetupWarning(page);
  });

  test("SI-06 script row reveals a clipped full name to keyboard and pointer", async ({
    page,
    editableProject,
  }) => {
    test.setTimeout(240_000);
    const evidenceRoot = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
    if (!evidenceRoot) throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for SI-06 evidence");
    const evidenceDir = path.join(evidenceRoot, "si06-script-name");
    await mkdir(evidenceDir, { recursive: true });
    const longName =
      "Very long deployment readiness inspection with authentication migration and careful recovery checks";
    const sourcePath = path.resolve(__dirname, "../../src/screens/project-settings-screen.tsx");
    const specPath = path.resolve(__filename);
    const hashFile = async (file: string) =>
      createHash("sha256")
        .update(await readFile(file))
        .digest("hex");
    const audit: Record<string, unknown> = {
      scope: "SI-06 Project Settings script-row full-name disclosure",
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      sourceSha256: await hashFile(sourcePath),
      specSha256: await hashFile(specPath),
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      evidenceDir,
      cells: [],
    };
    expect(audit.daemonPort).not.toBe(6767);
    try {
      await page.addInitScript(() => {
        if (!localStorage.getItem("@openkals:app-settings")) {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
        }
      });
      await page.setViewportSize({ width: 751, height: 800 });
      await openProjects(page);
      await openProjectSettings(page, editableProject.name);
      const configBefore = await readProjectConfigFile(editableProject);
      await page.getByTestId("scripts-add-button").click();
      await page.getByTestId("script-edit-name").fill(longName);
      await page.getByTestId("script-edit-command").fill("npm run inspect-deployment");
      await page.getByTestId("script-edit-save").click();
      await expectScriptRowCount(page, 2);
      expect(await readProjectConfigFile(editableProject)).toBe(configBefore);

      const row = page
        .getByTestId("scripts-list")
        .locator('[data-testid^="script-row-"]')
        .filter({ hasText: longName });
      const title = row.getByText(longName, { exact: true });
      const edit = title.locator("..");
      const menu = row.locator('[data-testid^="script-row-menu-"]');
      const geometry = await title.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const glyph = range.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return {
          glyphWidth: glyph.width,
          boxWidth: box.width,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          textOverflow: getComputedStyle(element).textOverflow,
          viewportScrollWidth: document.documentElement.scrollWidth,
          viewportClientWidth: document.documentElement.clientWidth,
        };
      });
      audit.geometry = geometry;
      expect(geometry.glyphWidth).toBeGreaterThan(geometry.boxWidth + 8);
      await expect(menu).toBeVisible();
      const rowBefore = await row.boundingBox();
      const editBefore = await edit.boundingBox();
      const menuBefore = await menu.boundingBox();
      if (!rowBefore || !editBefore || !menuBefore) throw new Error("Script row rails missing");

      // Traverse with real Tab keys: a programmatic focus alone does not establish the tooltip's keyboard contract.
      await tabToScriptRow(page, edit);
      await expect(edit).toBeFocused();
      audit.keyboardReached = true;
      const tooltip = page.getByTestId("script-name-tooltip");
      await expect(tooltip).toBeVisible({ timeout: 5_000 });
      await expect(tooltip).toHaveText(longName);
      await expect(edit).toHaveAttribute("aria-label", `Edit ${longName}`);
      await expect
        .poll(async () => (await scriptTooltipPaint(tooltip)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const focusPaint = await scriptTooltipPaint(tooltip);
      audit.focusPaint = focusPaint;
      const focusState = await scriptRowFocusState(edit, title);
      audit.focusOutline = focusState;
      const keyboardScreenshot = path.join(evidenceDir, "light-14-focus.png");
      await page.screenshot({ path: keyboardScreenshot });
      audit.keyboardScreenshotSha256 = await hashFile(keyboardScreenshot);
      expectNeutralScriptRowFocus(focusState);
      expect(contrastRatio(focusPaint.foreground, focusPaint.background)).toBeGreaterThanOrEqual(7);
      expect(focusPaint.surfaceOverflowX).toBeLessThanOrEqual(1);
      expect(focusPaint.surfaceOverflowY).toBeLessThanOrEqual(1);
      expect(focusPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.x + focusPaint.rect.width).toBeLessThanOrEqual(751);
      expect(focusPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.y + focusPaint.rect.height).toBeLessThanOrEqual(800);
      expect(focusPaint.glyph.x).toBeGreaterThanOrEqual(focusPaint.rect.x);
      expect(focusPaint.glyph.y).toBeGreaterThanOrEqual(focusPaint.rect.y);
      expect(focusPaint.glyph.x + focusPaint.glyph.width).toBeLessThanOrEqual(
        focusPaint.rect.x + focusPaint.rect.width + 1,
      );
      expect(focusPaint.glyph.y + focusPaint.glyph.height).toBeLessThanOrEqual(
        focusPaint.rect.y + focusPaint.rect.height + 1,
      );
      const rowDuring = await row.boundingBox();
      const editDuring = await edit.boundingBox();
      const menuDuring = await menu.boundingBox();
      if (!rowDuring || !editDuring || !menuDuring) throw new Error("Script row rails moved away");
      expect(Math.abs(rowBefore.width - rowDuring.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(editBefore.width - editDuring.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(menuBefore.x - menuDuring.x)).toBeLessThanOrEqual(1);
      expect(editDuring.x + editDuring.width).toBeLessThanOrEqual(menuDuring.x + 1);
      audit.rails = { rowBefore, editBefore, menuBefore, rowDuring, editDuring, menuDuring };
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      await expect(edit).toBeFocused();
      await page.mouse.move(700, 700);
      await edit.hover();
      await expect(tooltip).toBeVisible();
      await expect
        .poll(async () => (await scriptTooltipPaint(tooltip)).opacity)
        .toBeGreaterThanOrEqual(0.99);
      const hoverScreenshot = path.join(evidenceDir, "light-14-hover.png");
      await page.screenshot({ path: hoverScreenshot });
      audit.hoverScreenshotSha256 = await hashFile(hoverScreenshot);
      await page.mouse.move(700, 700);
      await expect(tooltip).toHaveCount(0);
      await page
        .getByTestId("scripts-list")
        .getByText("dev", { exact: true })
        .locator("..")
        .hover();
      await expect(tooltip).toHaveCount(0);
      await page.mouse.move(700, 700);
      await edit.press("Enter");
      await expect(page.getByTestId("script-edit-name")).toHaveValue(longName);
      await page.getByTestId("script-edit-cancel").click();
      expect(await readProjectConfigFile(editableProject)).toBe(configBefore);
      (audit.cells as unknown[]).push({
        theme: "light",
        fontSize: 14,
        geometry,
        focusPaint,
        keyboardScreenshotSha256: audit.keyboardScreenshotSha256,
        hoverScreenshotSha256: audit.hoverScreenshotSha256,
      });

      for (const cell of [
        { theme: "dark", fontSize: 14 },
        { theme: "light", fontSize: 21 },
        { theme: "dark", fontSize: 21 },
      ] as const) {
        await page.evaluate(({ theme, fontSize }) => {
          const key = "@openkals:app-settings";
          const current = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, unknown>;
          localStorage.setItem(
            key,
            JSON.stringify({ ...current, theme, uiBaseFontSize: fontSize }),
          );
        }, cell);
        await openProjects(page);
        await openProjectSettings(page, editableProject.name);
        await page.getByTestId("scripts-add-button").click();
        await page.getByTestId("script-edit-name").fill(longName);
        await page.getByTestId("script-edit-command").fill("npm run inspect-deployment");
        await page.getByTestId("script-edit-save").click();
        await expectScriptRowCount(page, 2);
        const cellRow = page
          .getByTestId("scripts-list")
          .locator('[data-testid^="script-row-"]')
          .filter({ hasText: longName });
        const cellTitle = cellRow.getByText(longName, { exact: true });
        const cellEdit = cellTitle.locator("..");
        const cellTooltip = page.getByTestId("script-name-tooltip");
        await tabToScriptRow(page, cellEdit);
        await expect(cellEdit).toBeFocused();
        const cellFocusState = await scriptRowFocusState(cellEdit, cellTitle);
        expectNeutralScriptRowFocus(cellFocusState);
        await expect(cellTooltip).toHaveText(longName);
        await expect
          .poll(async () => (await scriptTooltipPaint(cellTooltip)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const cellPaint = await scriptTooltipPaint(cellTooltip);
        expect(contrastRatio(cellPaint.foreground, cellPaint.background)).toBeGreaterThanOrEqual(7);
        expect(cellPaint.surfaceOverflowX).toBeLessThanOrEqual(1);
        expect(cellPaint.surfaceOverflowY).toBeLessThanOrEqual(1);
        expect(cellPaint.textFontSize).toBeGreaterThanOrEqual(14);
        expect(cellPaint.glyph.x).toBeGreaterThanOrEqual(cellPaint.rect.x);
        expect(cellPaint.glyph.y).toBeGreaterThanOrEqual(cellPaint.rect.y);
        expect(cellPaint.glyph.x + cellPaint.glyph.width).toBeLessThanOrEqual(
          cellPaint.rect.x + cellPaint.rect.width + 1,
        );
        expect(cellPaint.glyph.y + cellPaint.glyph.height).toBeLessThanOrEqual(
          cellPaint.rect.y + cellPaint.rect.height + 1,
        );
        const screenshotPath = path.join(evidenceDir, `${cell.theme}-${cell.fontSize}-focus.png`);
        await page.screenshot({ path: screenshotPath });
        const fontSize = await cellTitle.evaluate((element) =>
          Number.parseFloat(getComputedStyle(element).fontSize),
        );
        if (cell.fontSize === 21) expect(fontSize).toBeGreaterThanOrEqual(20);
        const cellBounds = await cellTooltip.boundingBox();
        expect(cellBounds).not.toBeNull();
        expect(cellBounds!.x).toBeGreaterThanOrEqual(0);
        expect(cellBounds!.x + cellBounds!.width).toBeLessThanOrEqual(751);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(1);
        await page.keyboard.press("Escape");
        await expect(cellTooltip).toHaveCount(0);
        await page.mouse.move(700, 700);
        await cellEdit.hover();
        await expect(cellTooltip).toHaveText(longName);
        await expect
          .poll(async () => (await scriptTooltipPaint(cellTooltip)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const hoverPath = path.join(evidenceDir, `${cell.theme}-${cell.fontSize}-hover.png`);
        await page.screenshot({ path: hoverPath });
        await page.mouse.move(700, 700);
        await expect(cellTooltip).toHaveCount(0);
        await cellRow.getByText(longName, { exact: true }).locator("..").press("Enter");
        await expect(page.getByTestId("script-edit-name")).toHaveValue(longName);
        await page.getByTestId("script-edit-cancel").click();
        expect(await readProjectConfigFile(editableProject)).toBe(configBefore);
        (audit.cells as unknown[]).push({
          ...cell,
          actualFontSize: fontSize,
          focusScreenshotSha256: await hashFile(screenshotPath),
          hoverScreenshotSha256: await hashFile(hoverPath),
          tooltipPaint: cellPaint,
          focusState: cellFocusState,
        });
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        const key = "@openkals:app-settings";
        const current = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, unknown>;
        localStorage.setItem(
          key,
          JSON.stringify({ ...current, theme: "light", uiBaseFontSize: 21 }),
        );
      });
      await gotoAppShell(page);
      await openCompactSettings(page, buildNewWorkspaceRoute());
      await page.getByRole("button", { name: "Projects", exact: true }).click();
      await openProjectSettings(page, editableProject.name);
      await page.getByTestId("scripts-add-button").click();
      await page.getByTestId("script-edit-name").fill(longName);
      await page.getByTestId("script-edit-command").fill("npm run inspect-deployment");
      await page.getByTestId("script-edit-save").click();
      const compactEdit = page.getByRole("button", { name: `Edit ${longName}` });
      await expect(compactEdit).toBeVisible();
      await expect(page.getByTestId("script-name-tooltip")).toHaveCount(0);
      await compactEdit.hover();
      await expect(page.getByTestId("script-name-tooltip")).toHaveCount(0);
      await compactEdit.click();
      await expect(page.getByTestId("script-edit-name")).toHaveValue(longName);
      await page.getByTestId("script-edit-cancel").click();
      await expect(page.getByTestId("script-edit-modal")).toHaveCount(0);
      await compactEdit.scrollIntoViewIfNeeded();
      await expect(compactEdit).toBeVisible();
      const compactBounds = await compactEdit.boundingBox();
      expect(compactBounds).not.toBeNull();
      expect(compactBounds!.x).toBeGreaterThanOrEqual(0);
      expect(compactBounds!.x + compactBounds!.width).toBeLessThanOrEqual(390);
      await page.mouse.move(0, 0);
      await page.getByTestId("scripts-group-info").focus();
      await page.keyboard.press("Shift+Tab");
      const compactTabSteps = await tabToScriptRow(page, compactEdit);
      await expect(compactEdit).toBeFocused();
      const compactFocusState = await scriptRowFocusState(
        compactEdit,
        compactEdit.getByText(longName, { exact: true }),
      );
      expectNeutralScriptRowFocus(compactFocusState);
      await expect(page.getByTestId("script-name-tooltip")).toHaveCount(0);
      const compactFocusedBounds = await compactEdit.boundingBox();
      expect(compactFocusedBounds).not.toBeNull();
      expect(Math.abs(compactFocusedBounds!.width - compactBounds!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(compactFocusedBounds!.height - compactBounds!.height)).toBeLessThanOrEqual(1);
      expect(compactFocusedBounds!.x).toBeGreaterThanOrEqual(2);
      expect(compactFocusedBounds!.x + compactFocusedBounds!.width).toBeLessThanOrEqual(388);
      expect(compactFocusedBounds!.y).toBeGreaterThanOrEqual(2);
      expect(compactFocusedBounds!.y + compactFocusedBounds!.height).toBeLessThanOrEqual(842);
      await page.keyboard.press("Escape");
      await expect(
        page.getByText(
          "Long-running services and one-off commands you can launch from any agent in this project",
          { exact: true },
        ),
      ).toHaveCount(0);
      await expect(compactEdit).toBeFocused();
      const compactPath = path.join(evidenceDir, "compact-21.png");
      await page.screenshot({ path: compactPath });
      (audit.cells as unknown[]).push({
        theme: "light",
        fontSize: 21,
        width: 390,
        editBounds: compactBounds,
        focusedBounds: compactFocusedBounds,
        compactTabSteps,
        focusState: compactFocusState,
        screenshotSha256: await hashFile(compactPath),
      });
      expect(await readProjectConfigFile(editableProject)).toBe(configBefore);
      audit.behaviorCompleted = true;
    } finally {
      const daemonHome = process.env.E2E_OPENKALS_HOME;
      if (daemonHome) {
        const daemonLog = path.join(evidenceDir, "isolated-daemon.log");
        try {
          await copyFile(path.join(daemonHome, "daemon.log"), daemonLog);
          audit.daemonLogSha256 = await hashFile(daemonLog);
        } catch {
          audit.daemonLogMissing = true;
        }
      } else {
        audit.daemonLogMissing = true;
      }
      audit.completed = audit.behaviorCompleted === true && audit.daemonLogMissing !== true;
      await writeFile(path.join(evidenceDir, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
    }
    expect(audit.completed).toBe(true);
  });

  test("canceling script edits discards new and existing changes before project Save", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    await page.getByTestId("scripts-add-button").click();
    await page.getByTestId("script-edit-name").fill("unfinished");
    await page.getByTestId("script-edit-cancel").click();
    await expect(page.getByTestId("script-edit-modal")).toHaveCount(0);
    await expectScriptRowCount(page, 1);
    await expect(page.getByTestId("project-save-disabled-reason")).toHaveCount(0);
    await expect(page.getByTestId("save-button")).toBeEnabled();

    const devRow = page
      .getByTestId("scripts-list")
      .locator('[data-testid^="script-row-"]:not([data-testid*="-menu-"])')
      .filter({ hasText: "dev" });
    await devRow.getByText("dev", { exact: true }).click();
    await page.getByTestId("script-edit-name").fill("renamed");
    await page.getByTestId("script-edit-command").fill("npm run canceled");
    await page.getByTestId("script-edit-service-toggle").click();
    await page.getByTestId("script-edit-cancel").click();
    await expect(page.getByTestId("script-edit-modal")).toHaveCount(0);
    await expect(devRow.getByText("dev", { exact: true })).toBeVisible();
    await expect(devRow).toContainText("npm run dev");

    await editWorktreeSetup(page, ["echo changed setup"]);
    await clickSaveProjectSettings(page);
    await expect(page.getByTestId("app-toast-message")).toHaveText("Project saved");
    await expect
      .poll(async () => JSON.parse(await readProjectConfigFile(editableProject)))
      .toMatchObject({
        worktree: { setup: ["echo changed setup"] },
        scripts: { dev: initialopenKalsConfig.scripts.dev },
      });
    expect(
      Object.keys(
        (JSON.parse(await readProjectConfigFile(editableProject)) as { scripts: object }).scripts,
      ),
    ).toEqual(["dev"]);
  });

  test("Escape discards script edits while modal Save stages a new script until project Save", async ({
    page,
    editableProject,
  }) => {
    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    const devRow = page
      .getByTestId("scripts-list")
      .locator('[data-testid^="script-row-"]:not([data-testid*="-menu-"])')
      .filter({ hasText: "dev" });
    await devRow.getByText("dev", { exact: true }).click();
    await page.getByTestId("script-edit-command").fill("npm run discarded");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("script-edit-modal")).toHaveCount(0);
    await devRow.getByText("dev", { exact: true }).click();
    await expect(page.getByTestId("script-edit-command")).toHaveValue("npm run dev");
    await page.getByTestId("script-edit-cancel").click();

    await page.getByTestId("scripts-add-button").click();
    await page.getByTestId("script-edit-name").fill("preview");
    await page.getByTestId("script-edit-save").click();
    await expect(page.getByTestId("script-edit-modal")).toBeVisible();
    await expect(page.getByTestId("script-edit-command-error")).toBeVisible();
    await expectScriptRowCount(page, 1);
    await page.getByTestId("script-edit-command").fill("npm run preview");
    await page.getByTestId("script-edit-save").click();
    await expectScriptRowCount(page, 2);
    await expect(
      page.getByTestId("scripts-list").getByText("npm run preview", { exact: true }),
    ).toBeVisible();
    expect(
      (JSON.parse(await readProjectConfigFile(editableProject)) as { scripts: object }).scripts,
    ).toEqual(initialopenKalsConfig.scripts);

    await clickSaveProjectSettings(page);
    await expect(page.getByTestId("app-toast-message")).toHaveText("Project saved");
    await expect
      .poll(async () => JSON.parse(await readProjectConfigFile(editableProject)))
      .toMatchObject({
        scripts: {
          dev: initialopenKalsConfig.scripts.dev,
          preview: { command: "npm run preview" },
        },
      });
  });

  test("a loaded script without a command explains disabled Save and offers a direct repair", async ({
    page,
    editableProject,
  }, testInfo) => {
    const config = {
      ...initialopenKalsConfig,
      scripts: {
        ...initialopenKalsConfig.scripts,
        broken: { type: "service", customScriptField: "preserved-invalid" },
      },
    };
    await writeFile(
      path.join(editableProject.path, "openkals.json"),
      `${JSON.stringify(config, null, 2)}\n`,
    );

    await openProjects(page);
    await openProjectSettings(page, editableProject.name);

    const save = page.getByTestId("save-button");
    const reason = page.getByTestId("project-save-disabled-reason");
    const edit = page.getByTestId("project-save-edit-script");
    const reasonText = "To save, add a command to broken";
    await expect(save).toBeDisabled();
    await expect(reason).toHaveText(reasonText);
    await expect(save).toHaveAccessibleDescription(reasonText);
    await expect(edit).toBeVisible();
    expect(
      await save.evaluate((button) => {
        const reasonId = button.getAttribute("aria-describedby");
        return reasonId ? document.getElementById(reasonId)?.textContent : null;
      }),
    ).toBe(reasonText);

    await reason.scrollIntoViewIfNeeded();
    const wideScreenshot = testInfo.outputPath("project-save-disabled-wide.png");
    await page.screenshot({ path: wideScreenshot });
    await testInfo.attach("project-save-disabled-wide", {
      path: wideScreenshot,
      contentType: "image/png",
    });

    await page.setViewportSize({ width: 430, height: 900 });
    await expect(reason).toBeVisible();
    await expect(edit).toBeVisible();
    await reason.scrollIntoViewIfNeeded();
    const compactScreenshot = testInfo.outputPath("project-save-disabled-compact.png");
    await page.screenshot({ path: compactScreenshot });
    await testInfo.attach("project-save-disabled-compact", {
      path: compactScreenshot,
      contentType: "image/png",
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const key = "@openkals:app-settings";
      const saved = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...saved, uiBaseFontSize: 21 }));
    });
    await page.reload();
    await expect(reason).toHaveText(reasonText);
    await expect(save).toHaveAccessibleDescription(reasonText);
    await expect(edit).toBeVisible();
    await reason.scrollIntoViewIfNeeded();
    expect(
      await reason.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
    ).toBeGreaterThan(14);
    expect(
      await edit.evaluate((element) => element.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(390);
    expect(
      await edit.evaluate((element) => element.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44);
    const highTextScreenshot = testInfo.outputPath("project-save-disabled-compact-high-text.png");
    await page.screenshot({ path: highTextScreenshot });
    await testInfo.attach("project-save-disabled-compact-high-text", {
      path: highTextScreenshot,
      contentType: "image/png",
    });

    await edit.click();
    await expect(page.getByTestId("script-edit-modal")).toBeVisible();
    await expect(page.getByTestId("script-edit-name")).toHaveValue("broken");
    await page.getByTestId("script-edit-command").fill("npm run broken");
    await page.getByTestId("script-edit-save").click();

    await expect(reason).toHaveCount(0);
    await expect(save).toBeEnabled();
    await expect(save).not.toHaveAttribute("aria-describedby");
    await save.click();
    await expect(page.getByTestId("app-toast-message")).toHaveText("Project saved");
    await expect
      .poll(async () => JSON.parse(await readProjectConfigFile(editableProject)))
      .toMatchObject({
        scripts: {
          dev: initialopenKalsConfig.scripts.dev,
          broken: {
            type: "service",
            command: "npm run broken",
            customScriptField: "preserved-invalid",
          },
        },
      });
  });
});
