import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { gotoWorkspace } from "../support/helpers/launcher";
import {
  expectMobileAgentSidebarVisible,
  openMobileAgentSidebar,
} from "../support/helpers/sidebar";
import {
  expandStatusProject,
  expectCollapsedProjectStatus,
  expectProjectStatusHidden,
  expectWorkspaceStatus,
  openAndCollapseStatusProject,
  seedStatusProject,
  startNeedsInputWorkspace,
  startWorkingWorkspace,
} from "../helpers/project-status-badge";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

test("a collapsed project surfaces its most urgent hidden workspace status", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const project = await seedStatusProject();

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAndCollapseStatusProject(page, project);
    await expectProjectStatusHidden(page, project);

    await startWorkingWorkspace(project);
    await expectCollapsedProjectStatus(page, project, "Working");

    await startNeedsInputWorkspace(project);
    await expectCollapsedProjectStatus(page, project, "Needs input");
    await captureNeedsInputStatusMatrix(page, testInfo, project.seed.projectDisplayName);

    await expandStatusProject(page, project);
    await expectProjectStatusHidden(page, project);
    await expectWorkspaceStatus(page, "Working workspace", "running");
    await expectWorkspaceStatus(page, "Needs input workspace", "needs_input");
  } finally {
    await project.seed.cleanup().catch(() => undefined);
  }
});

test("a collapsed project includes a hidden same-directory workspace needing input", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const project = await seedStatusProject({ sameDirectory: true });
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, project.seed.workspaceId);
    await waitForSidebarHydration(page);
    const projectRow = page
      .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
      .getByRole("button")
      .filter({ hasText: project.seed.projectDisplayName })
      .first();
    await expect(page.getByRole("button", { name: /^Working workspace(?:,|$)/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Needs input workspace(?:,|$)/ })).toHaveCount(
      0,
    );
    await projectRow.click();
    await page.mouse.move(1200, 850);
    await expect(page.getByRole("button", { name: /^Working workspace(?:,|$)/ })).toHaveCount(0);
    await startNeedsInputWorkspace(project);
    await expectCollapsedProjectStatus(page, project, "Needs input");
    await page.screenshot({ path: testInfo.outputPath("same-directory-needs-input.png") });
  } finally {
    await project.seed.cleanup().catch(() => undefined);
  }
});

async function captureNeedsInputStatusMatrix(
  page: Page,
  testInfo: TestInfo,
  projectDisplayName: string,
): Promise<void> {
  const projectRow = page
    .getByRole("group", { name: projectDisplayName, exact: true })
    .getByRole("button")
    .filter({ hasText: projectDisplayName })
    .first();
  const mark = projectRow.getByRole("status", { name: "Needs input" });
  const glyphShapes: string[] = [];
  for (const [index, cell] of (
    [
      { theme: "light", width: 1280, panel: "rgb(241, 244, 235)", amber: "rgb(123, 93, 57)" },
      { theme: "dark", width: 1280, panel: "rgb(42, 37, 25)", amber: "rgb(192, 150, 100)" },
      { theme: "light", width: 390, panel: "rgb(241, 244, 235)", amber: "rgb(123, 93, 57)" },
      { theme: "dark", width: 390, panel: "rgb(42, 37, 25)", amber: "rgb(192, 150, 100)" },
    ] as const
  ).entries()) {
    await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 844 : 800 });
    await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
    if (index === 2) {
      await openMobileAgentSidebar(page);
      await expectMobileAgentSidebarVisible(page);
    }

    await expect(projectRow).toBeInViewport({ ratio: 1 });
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("aria-label", "Needs input");
    await expect(mark).toHaveCSS("background-color", cell.panel);
    const glyph = mark.locator("svg");
    await expect(glyph).toHaveCSS("fill", cell.amber);
    glyphShapes.push(
      await glyph.evaluate((svg) =>
        [...svg.querySelectorAll("circle, path, line")]
          .map(
            (part) =>
              `${part.tagName}:${part.getAttribute("d") ?? part.getAttribute("r") ?? part.getAttribute("y2")}`,
          )
          .join("|"),
      ),
    );
    expect(contrastRatio(cell.amber, cell.panel)).toBeGreaterThanOrEqual(3);
    const budget = await auditQuietFactoryColorBudget(page);
    expect(budget.lemon.length).toBeLessThanOrEqual(1);
    expect(budget.tangerine).toEqual([]);

    const slug = `needs-input-${cell.theme}-${cell.width}`;
    await page.screenshot({ path: testInfo.outputPath(`${slug}.png`) });
    const grayscale = await page.addStyleTag({
      content: "html { filter: grayscale(1) !important; }",
    });
    await expect(mark).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${slug}-grayscale.png`) });
    await grayscale.evaluate((style) => style.parentNode?.removeChild(style));
  }
  expect(glyphShapes[0]).toContain("circle:");
  expect(new Set(glyphShapes).size).toBe(1);
}

test("a collapsed project renders Working as green across themes and sizes", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const project = await seedStatusProject();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAndCollapseStatusProject(page, project);
    await startWorkingWorkspace(project);
    await expectCollapsedProjectStatus(page, project, "Working");
    await captureWorkingStatusMatrix(page, testInfo, project.seed.projectDisplayName);
  } finally {
    await project.seed.cleanup().catch(() => undefined);
  }
});

test("a collapsed project marks a failed workspace as a failure", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const project = await seedStatusProject();

  try {
    const agent = await project.seed.client.createAgent({
      provider: "mock",
      cwd: project.seed.repoPath,
      workspaceId: project.seed.workspaceId,
      title: "Failed agent",
      modeId: "load-test",
      model: "ten-second-stream",
      initialPrompt: "Emit a synthetic turn failure.",
    });
    const result = await project.seed.client.waitForFinish(agent.id, 30_000);
    expect(result.status).toBe("error");
    expect(result.final?.lastError).toContain("Requested mock provider failure");

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAndCollapseStatusProject(page, project);
    const projectRow = page
      .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
      .getByRole("button")
      .filter({ hasText: project.seed.projectDisplayName })
      .first();
    const failed = projectRow.getByRole("status", { name: "Failed" });
    const glyphShapes: string[] = [];
    for (const [index, cell] of (
      [
        { theme: "light", width: 1280, panel: "rgb(241, 244, 235)", danger: "rgb(157, 67, 59)" },
        { theme: "dark", width: 1280, panel: "rgb(42, 37, 25)", danger: "rgb(216, 132, 123)" },
        { theme: "light", width: 390, panel: "rgb(241, 244, 235)", danger: "rgb(157, 67, 59)" },
        { theme: "dark", width: 390, panel: "rgb(42, 37, 25)", danger: "rgb(216, 132, 123)" },
      ] as const
    ).entries()) {
      await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
      if (index === 2) {
        await openMobileAgentSidebar(page);
        await expectMobileAgentSidebarVisible(page);
      }

      await expect(projectRow).toBeInViewport({ ratio: 1 });
      await expect(failed).toBeVisible();
      await expect(failed).toHaveAttribute("aria-label", "Failed");
      await expect(failed).toHaveCSS("background-color", cell.panel);
      const glyph = failed.locator("svg");
      await expect(glyph).toHaveCSS("stroke", cell.danger);
      await expect(glyph).toHaveCSS("fill", "none");
      glyphShapes.push(
        await glyph.evaluate((svg) =>
          [...svg.querySelectorAll("circle, path")]
            .map((part) => `${part.tagName}:${part.getAttribute("d") ?? part.getAttribute("r")}`)
            .join("|"),
        ),
      );
      expect(contrastRatio(cell.danger, cell.panel)).toBeGreaterThanOrEqual(3);
      const budget = await auditQuietFactoryColorBudget(page);
      expect(budget.lemon.length).toBeLessThanOrEqual(1);
      expect(budget.tangerine).toEqual([]);

      await page.screenshot({
        path: testInfo.outputPath(`failed-${cell.theme}-${cell.width}.png`),
      });
      const grayscale = await page.addStyleTag({
        content: "html { filter: grayscale(1) !important; }",
      });
      await expect(failed).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`failed-${cell.theme}-${cell.width}-grayscale.png`),
      });
      await grayscale.evaluate((style) => style.parentNode?.removeChild(style));
    }
    expect(glyphShapes[0]).toContain("circle:");
    expect(glyphShapes[0]).toContain("path:");
    expect(new Set(glyphShapes).size).toBe(1);
  } finally {
    await project.seed.cleanup().catch(() => undefined);
  }
});

test("a collapsed project prioritizes a failed worktree over a running worktree", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const root = path.resolve(process.cwd(), "../..");
  const sourcePaths = [
    "packages/app/e2e/browser/project-status-badge.spec.ts",
    "packages/app/e2e/helpers/project-status-badge.ts",
  ];
  const audit = {
    schemaVersion: 1,
    surface: "collapsed project status: Failed over Working",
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
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    completed: false,
    cleanupAttemptCompleted: false,
    cleanupError: null as string | null,
    daemonLogCopyError: null as string | null,
    failure: null as string | null,
    workspaces: null as null | Record<string, string>,
    agents: null as null | Record<string, unknown>,
    cells: [] as Array<Record<string, unknown>>,
  };
  expect(audit.daemonPort).toBeGreaterThan(0);
  expect(audit.daemonPort).not.toBe(6767);
  const project = await seedStatusProject({
    distinctWorktrees: true,
    secondWorkspaceTitle: "Failed workspace",
  });
  audit.workspaces = {
    workingId: project.workingWorkspaceId,
    workingDirectory: project.workingWorkspaceDirectory,
    failedId: project.needsInputWorkspaceId,
    failedDirectory: project.needsInputWorkspaceDirectory,
  };

  try {
    expect(project.workingWorkspaceDirectory).not.toBe(project.seed.workspaceDirectory);
    expect(project.needsInputWorkspaceDirectory).not.toBe(project.seed.workspaceDirectory);
    expect(project.workingWorkspaceDirectory).not.toBe(project.needsInputWorkspaceDirectory);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAndCollapseStatusProject(page, project);
    await expectProjectStatusHidden(page, project);

    const workingAgent = await startWorkingWorkspace(project);
    await project.seed.client.waitForAgentUpsert(
      workingAgent.id,
      (snapshot) => snapshot.status === "running",
      30_000,
    );
    await expectCollapsedProjectStatus(page, project, "Working");
    const failedAgent = await project.seed.client.createAgent({
      provider: "mock",
      cwd: project.needsInputWorkspaceDirectory,
      workspaceId: project.needsInputWorkspaceId,
      title: "Failed agent",
      modeId: "load-test",
      model: "ten-second-stream",
      initialPrompt: "Emit a synthetic turn failure.",
    });
    const failedResult = await project.seed.client.waitForFinish(failedAgent.id, 30_000);
    expect(failedResult.status).toBe("error");
    expect(failedResult.final?.lastError).toContain("Requested mock provider failure");
    const activeAgents = (await project.seed.client.fetchAgents({ scope: "active" })).entries;
    const workingSnapshot = activeAgents.find(({ agent }) => agent.id === workingAgent.id)?.agent;
    const failedSnapshot = activeAgents.find(({ agent }) => agent.id === failedAgent.id)?.agent;
    expect(workingSnapshot?.status).toBe("running");
    expect(failedSnapshot?.status).toBe("error");
    expect(workingSnapshot?.workspaceId).toBe(project.workingWorkspaceId);
    expect(failedSnapshot?.workspaceId).toBe(project.needsInputWorkspaceId);
    audit.agents = {
      workingId: workingAgent.id,
      workingStatus: workingSnapshot?.status,
      failedId: failedAgent.id,
      failedStatus: failedSnapshot?.status,
      failedFinishStatus: failedResult.status,
      failedLastError: failedResult.final?.lastError,
    };

    await expectCollapsedProjectStatus(page, project, "Failed");
    const projectRow = page
      .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
      .getByRole("button")
      .filter({ hasText: project.seed.projectDisplayName })
      .first();
    await expect(projectRow.getByRole("status", { name: "Working" })).toHaveCount(0);
    await expandStatusProject(page, project);
    await expectProjectStatusHidden(page, project);
    await expectWorkspaceStatus(page, "Working workspace", "running");
    await expectWorkspaceStatus(page, "Failed workspace", "failed");
    await projectRow.click();
    await page.mouse.move(1200, 850);
    await expectCollapsedProjectStatus(page, project, "Failed");

    await captureFailedOverWorkingMatrix(
      page,
      testInfo,
      project.seed.projectDisplayName,
      audit.cells,
    );
    const finalAgents = (await project.seed.client.fetchAgents({ scope: "active" })).entries;
    expect(finalAgents.find(({ agent }) => agent.id === workingAgent.id)?.agent.status).toBe(
      "running",
    );
    expect(finalAgents.find(({ agent }) => agent.id === failedAgent.id)?.agent.status).toBe(
      "error",
    );
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    await retainFailedOverWorkingAudit(project, testInfo, audit);
  }
  if (audit.cleanupError) throw new Error(audit.cleanupError);
  if (audit.daemonLogCopyError) throw new Error(audit.daemonLogCopyError);
});

async function retainFailedOverWorkingAudit(
  project: Awaited<ReturnType<typeof seedStatusProject>>,
  testInfo: TestInfo,
  audit: {
    daemonHome: string | null;
    cleanupAttemptCompleted: boolean;
    cleanupError: string | null;
    daemonLogCopyError: string | null;
    [key: string]: unknown;
  },
): Promise<void> {
  try {
    await project.seed.cleanup();
    audit.cleanupAttemptCompleted = true;
  } catch (error) {
    audit.cleanupError = error instanceof Error ? error.message : String(error);
  }
  if (audit.daemonHome) {
    try {
      await copyFile(path.join(audit.daemonHome, "daemon.log"), testInfo.outputPath("daemon.log"));
    } catch (error) {
      audit.daemonLogCopyError = error instanceof Error ? error.message : String(error);
    }
  }
  await writeFile(
    testInfo.outputPath("failed-over-working-audit.json"),
    `${JSON.stringify(audit, null, 2)}\n`,
  );
}

async function captureFailedOverWorkingMatrix(
  page: Page,
  testInfo: TestInfo,
  projectDisplayName: string,
  cells: Array<Record<string, unknown>>,
): Promise<void> {
  const projectRow = page
    .getByRole("group", { name: projectDisplayName, exact: true })
    .getByRole("button")
    .filter({ hasText: projectDisplayName })
    .first();
  const failed = projectRow.getByRole("status", { name: "Failed" });
  const glyphShapes: string[] = [];
  let compactSidebarOpened = false;
  for (const cell of [
    {
      theme: "light",
      width: 1280,
      highText: false,
      panel: "rgb(241, 244, 235)",
      danger: "rgb(157, 67, 59)",
    },
    {
      theme: "dark",
      width: 1280,
      highText: false,
      panel: "rgb(42, 37, 25)",
      danger: "rgb(216, 132, 123)",
    },
    {
      theme: "light",
      width: 390,
      highText: false,
      panel: "rgb(241, 244, 235)",
      danger: "rgb(157, 67, 59)",
    },
    {
      theme: "dark",
      width: 390,
      highText: false,
      panel: "rgb(42, 37, 25)",
      danger: "rgb(216, 132, 123)",
    },
    {
      theme: "light",
      width: 390,
      highText: true,
      panel: "rgb(241, 244, 235)",
      danger: "rgb(157, 67, 59)",
    },
    {
      theme: "dark",
      width: 390,
      highText: true,
      panel: "rgb(42, 37, 25)",
      danger: "rgb(216, 132, 123)",
    },
  ] as const) {
    await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 844 : 800 });
    await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
    if (cell.highText) {
      await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}");
        localStorage.setItem(
          "@openkals:app-settings",
          JSON.stringify({ ...saved, uiBaseFontSize: 21 }),
        );
      });
      await page.reload();
      await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
    }
    if (cell.width === 390) {
      if (!compactSidebarOpened || cell.highText) {
        await openMobileAgentSidebar(page);
      }
      await expectMobileAgentSidebarVisible(page);
      if (cell.highText) await waitForSidebarHydration(page);
      compactSidebarOpened = true;
    }
    await expect(projectRow).toBeInViewport({ ratio: 1 });
    await expect(failed).toBeVisible();
    await expect(failed).toHaveAttribute("aria-label", "Failed");
    await expect(projectRow.getByRole("status", { name: "Working" })).toHaveCount(0);
    await expect(failed).toHaveCSS("background-color", cell.panel);
    const glyph = failed.locator("svg");
    await expect(glyph).toHaveCSS("stroke", cell.danger);
    await expect(glyph).toHaveCSS("fill", "none");
    const shape = await glyph.evaluate((svg) =>
      [...svg.querySelectorAll("circle, path")]
        .map((part) => `${part.tagName}:${part.getAttribute("d") ?? part.getAttribute("r")}`)
        .join("|"),
    );
    glyphShapes.push(shape);
    expect(shape).toContain("circle:");
    expect(shape).toContain("path:");
    const layout = await projectRow.evaluate((row, titleText) => {
      const bounds = row.getBoundingClientRect();
      const title = [...row.querySelectorAll<HTMLElement>("*")].find(
        (element) =>
          element.textContent?.trim() === titleText &&
          ![...element.children].some((child) => child.textContent?.trim() === titleText),
      );
      const root = document.documentElement;
      return {
        rowBackground: getComputedStyle(row).backgroundColor,
        left: bounds.left,
        right: bounds.right,
        viewportWidth: root.clientWidth,
        documentWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
        titleFontSize: title ? getComputedStyle(title).fontSize : null,
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        storedFontSize:
          JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}").uiBaseFontSize ?? null,
      };
    }, projectDisplayName);
    expect(layout.rowBackground).toBe("rgba(0, 0, 0, 0)");
    expect(layout.left).toBeGreaterThanOrEqual(-1);
    expect(layout.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
    expect(layout.reducedMotion).toBe(true);
    if (cell.highText) {
      expect(layout.storedFontSize).toBe(21);
      expect(Number.parseFloat(layout.titleFontSize ?? "0")).toBeGreaterThanOrEqual(20);
    }
    expect(contrastRatio(cell.danger, cell.panel)).toBeGreaterThanOrEqual(3);
    const colorBudget = await auditQuietFactoryColorBudget(page);
    expect(colorBudget.lemon.length).toBeLessThanOrEqual(1);
    expect(colorBudget.tangerine).toEqual([]);
    const normalName = `failed-over-working-${cell.theme}-${cell.width}${cell.highText ? "-high-text" : ""}.png`;
    const normalBytes = await page.screenshot({ path: testInfo.outputPath(normalName) });
    cells.push({
      theme: cell.theme,
      width: cell.width,
      highText: cell.highText,
      grayscale: false,
      layout,
      glyphShape: shape,
      colorBudget,
      screenshot: {
        name: normalName,
        sha256: createHash("sha256").update(normalBytes).digest("hex"),
      },
    });

    if (!cell.highText) {
      const grayscale = await page.addStyleTag({
        content: "html { filter: grayscale(1) !important; }",
      });
      await expect(failed).toBeVisible();
      await expect(failed).toHaveAttribute("aria-label", "Failed");
      expect(
        await glyph.evaluate((svg) =>
          [...svg.querySelectorAll("circle, path")]
            .map((part) => `${part.tagName}:${part.getAttribute("d") ?? part.getAttribute("r")}`)
            .join("|"),
        ),
      ).toBe(shape);
      const grayscaleName = normalName.replace(".png", "-grayscale.png");
      const grayscaleBytes = await page.screenshot({ path: testInfo.outputPath(grayscaleName) });
      cells.push({
        theme: cell.theme,
        width: cell.width,
        highText: false,
        grayscale: true,
        glyphShape: shape,
        screenshot: {
          name: grayscaleName,
          sha256: createHash("sha256").update(grayscaleBytes).digest("hex"),
        },
      });
      await grayscale.evaluate((style) => style.parentNode?.removeChild(style));
    }
  }
  expect(new Set(glyphShapes).size).toBe(1);
}

async function captureWorkingStatusMatrix(
  page: Page,
  testInfo: TestInfo,
  projectDisplayName: string,
): Promise<void> {
  const projectRow = page
    .getByRole("group", { name: projectDisplayName, exact: true })
    .getByRole("button")
    .filter({ hasText: projectDisplayName })
    .first();
  const mark = projectRow.getByRole("status", { name: "Working" });
  for (const [index, cell] of (
    [
      {
        theme: "light",
        width: 1280,
        panel: "rgb(241, 244, 235)",
        green: "rgb(62, 112, 74)",
      },
      {
        theme: "dark",
        width: 1280,
        panel: "rgb(42, 37, 25)",
        green: "rgb(108, 177, 123)",
      },
      {
        theme: "light",
        width: 390,
        panel: "rgb(241, 244, 235)",
        green: "rgb(62, 112, 74)",
      },
      {
        theme: "dark",
        width: 390,
        panel: "rgb(42, 37, 25)",
        green: "rgb(108, 177, 123)",
      },
    ] as const
  ).entries()) {
    await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 844 : 800 });
    await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
    if (index === 2) {
      await openMobileAgentSidebar(page);
      await expectMobileAgentSidebarVisible(page);
    }

    await expect(projectRow).toBeInViewport({ ratio: 1 });
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("aria-label", "Working");
    const colors = await mark.evaluate((node) =>
      [...node.querySelectorAll("*")].map((part) => {
        const style = getComputedStyle(part);
        return { background: style.backgroundColor, borderTop: style.borderTopColor };
      }),
    );
    expect(colors.some((color) => color.background === cell.panel)).toBe(true);
    expect(colors.filter((color) => color.background === cell.green)).toHaveLength(1);
    expect(colors.some((color) => color.borderTop === cell.green)).toBe(true);
    expect(contrastRatio(cell.green, cell.panel)).toBeGreaterThanOrEqual(3);
    const budget = await auditQuietFactoryColorBudget(page);
    expect(budget.lemon.length).toBeLessThanOrEqual(1);
    expect(budget.tangerine).toEqual([]);

    const slug = `working-${cell.theme}-${cell.width}`;
    await page.screenshot({ path: testInfo.outputPath(`${slug}.png`) });
    const grayscale = await page.addStyleTag({
      content: "html { filter: grayscale(1) !important; }",
    });
    await expect(mark).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${slug}-grayscale.png`) });
    await grayscale.evaluate((style) => style.parentNode?.removeChild(style));
  }
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Invalid color: ${color}`);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const high = Math.max(luminance(foreground), luminance(background));
  const low = Math.min(luminance(foreground), luminance(background));
  return (high + 0.05) / (low + 0.05);
}
