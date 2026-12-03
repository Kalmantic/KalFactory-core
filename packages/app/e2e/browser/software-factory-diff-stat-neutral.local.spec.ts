import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { connectSeedClient, type SeedDaemonClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  closeMobileAgentSidebar,
  expectMobileAgentSidebarVisible,
  openMobileAgentSidebar,
} from "../support/helpers/sidebar";
import { createTempGitRepo } from "../support/helpers/workspace";
import { openChangesPanel, waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";

const execFileAsync = promisify(execFile);
const SETTINGS_KEY = "@openkals:app-settings";
const SPEC_PATH = "packages/app/e2e/browser/software-factory-diff-stat-neutral.local.spec.ts";
const PRODUCT_PATHS = [
  "packages/app/src/components/diff-stat.tsx",
  "packages/app/src/styles/quiet-factory-color-budget.test.ts",
] as const;
const EXPECTED_PRECOMMIT_HOST_STATUS = [
  " M packages/app/src/components/diff-stat.tsx",
  " M packages/app/src/styles/quiet-factory-color-budget.test.ts",
  `?? ${SPEC_PATH}`,
] as const;
const CELLS = [
  { name: "wide-light", theme: "light", width: 1280, height: 900, presentation: "wide" },
  { name: "wide-dark", theme: "dark", width: 1280, height: 900, presentation: "wide" },
  {
    name: "compact-light",
    theme: "light",
    width: 390,
    height: 844,
    presentation: "compact",
  },
  {
    name: "compact-dark",
    theme: "dark",
    width: 390,
    height: 844,
    presentation: "compact",
  },
] as const;
const FOREGROUND_MUTED = {
  light: "rgb(65, 68, 59)",
  dark: "rgb(210, 205, 189)",
} as const;
const FIXTURES = [
  {
    path: "src/diff-stat-fixture.ts",
    before: 'export const state = "before";\nexport const stable = true;\n',
    after:
      'export const state = "after";\nexport const stable = true;\nexport const added = true;\n',
  },
  {
    path: "src/nested/second-fixture.ts",
    before: 'export const nested = "before";\nexport const stable = true;\n',
    after:
      'export const nested = "after";\nexport const stable = true;\nexport const added = true;\n',
  },
] as const;

type Theme = (typeof CELLS)[number]["theme"];
interface DiffCounts {
  additions: number;
  deletions: number;
}

type WorkspaceProjection = Awaited<
  ReturnType<SeedDaemonClient["fetchWorkspaces"]>
>["entries"][number] & {
  diffStat?: DiffCounts | null;
};

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fileSha256(root: string, relativePath: string): Promise<string> {
  return sha256(await readFile(path.join(root, relativePath)));
}

async function sourceState(root: string) {
  const run = async (...args: string[]) =>
    (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  return {
    root,
    branch: await run("branch", "--show-current"),
    revision: await run("rev-parse", "HEAD"),
    originMain: await run("rev-parse", "origin/main"),
    status: (await execFileAsync("git", ["status", "--short"], { cwd: root })).stdout.trimEnd(),
  };
}

async function sourceFiles(root: string) {
  return Promise.all(
    [...PRODUCT_PATHS, SPEC_PATH].map(async (relativePath) => ({
      path: relativePath,
      sha256: await fileSha256(root, relativePath),
    })),
  );
}

function parseRgb(value: string): [number, number, number] {
  const match = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) throw new Error(`Expected computed RGB color, got ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (value: string) => {
    const channels = parseRgb(value).map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function auditDiffStat(
  root: Locator,
  input: { id: string; theme: Theme; expected: DiffCounts },
) {
  await expect(root).toBeVisible({ timeout: 30_000 });
  const additionsText = `+${input.expected.additions}`;
  const deletionsText = `-${input.expected.deletions}`;
  const additions = root.getByText(additionsText, { exact: true });
  const deletions = root.getByText(deletionsText, { exact: true });
  await expect(additions).toHaveCount(1);
  await expect(deletions).toHaveCount(1);
  await expect(additions).toBeVisible();
  await expect(deletions).toBeVisible();

  const readColor = (locator: Locator) =>
    locator.evaluate((element) => getComputedStyle(element).color);
  const readBackground = (locator: Locator) =>
    locator.evaluate((element) => {
      let current: Element | null = element;
      while (current) {
        const background = getComputedStyle(current).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") {
          return background;
        }
        current = current.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    });
  const [additionColor, deletionColor, background] = await Promise.all([
    readColor(additions),
    readColor(deletions),
    readBackground(additions),
  ]);
  const expectedColor = FOREGROUND_MUTED[input.theme];
  expect(additionColor).toBe(expectedColor);
  expect(deletionColor).toBe(expectedColor);
  const additionContrast = contrastRatio(additionColor, background);
  const deletionContrast = contrastRatio(deletionColor, background);
  expect(additionContrast).toBeGreaterThanOrEqual(4.5);
  expect(deletionContrast).toBeGreaterThanOrEqual(4.5);
  return {
    id: input.id,
    additions: { text: additionsText, color: additionColor, contrast: additionContrast },
    deletions: { text: deletionsText, color: deletionColor, contrast: deletionContrast },
    background,
  };
}

async function auditMatchingDiffStats(
  root: Page | Locator,
  input: {
    selector: string;
    idPrefix: string;
    theme: Theme;
    expected: DiffCounts;
    count: number;
  },
) {
  const roots = root.locator(input.selector).filter({ visible: true });
  await expect(roots).toHaveCount(input.count, { timeout: 30_000 });
  const results = [];
  for (let index = 0; index < input.count; index += 1) {
    const statRoot = roots.nth(index);
    const testId = await statRoot.getAttribute("data-testid");
    results.push(
      await auditDiffStat(statRoot, {
        id: testId ?? `${input.idPrefix}-${index}`,
        theme: input.theme,
        expected: input.expected,
      }),
    );
  }
  return results;
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
  return { name, bytes: bytes.length, sha256: sha256(bytes) };
}

async function setCell(page: Page, route: string, cell: (typeof CELLS)[number]) {
  await page.setViewportSize({ width: cell.width, height: cell.height });
  await page.emulateMedia({ colorScheme: cell.theme });
  await page.goto(route);
  await page.evaluate(
    ({ key, theme }) => {
      localStorage.setItem(key, JSON.stringify({ theme, sidebarWorkspaceTrailing: "diff" }));
    },
    { key: SETTINGS_KEY, theme: cell.theme },
  );
  await page.reload();
  await expect(page).toHaveURL(route, { timeout: 30_000 });
  expect(
    await page.evaluate((key) => {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as { theme?: string }).theme : null;
    }, SETTINGS_KEY),
  ).toBe(cell.theme);
  expect(await page.evaluate(() => window.innerWidth)).toBe(cell.width);
}

async function canvasEvidence(root: Page | Locator) {
  const canvas = root.getByTestId("git-diff-canvas").filter({ visible: true }).first();
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  const canvasRoot = root.getByTestId("git-diff-canvas-root").filter({ visible: true }).first();
  await expect(canvasRoot).toBeVisible({ timeout: 30_000 });
  return {
    bounds: await canvas.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
    functionalColorBoundary: await canvasRoot.getAttribute("data-functional-color-boundary"),
    functionalColorSurface: await canvasRoot.getAttribute("data-functional-color-surface"),
  };
}

async function auditWideCell(
  page: Page,
  testInfo: TestInfo,
  input: {
    cell: Extract<(typeof CELLS)[number], { presentation: "wide" }>;
    route: string;
    workspaceKey: string;
    totals: DiffCounts;
    perFile: DiffCounts;
  },
) {
  await setCell(page, input.route, input.cell);
  await waitForWorkspaceTabsVisible(page);
  await openChangesPanel(page);
  const placements = [];
  const sidebarRow = page.getByTestId(`sidebar-workspace-row-${input.workspaceKey}`);
  placements.push(
    await auditDiffStat(sidebarRow, {
      id: "sidebar-workspace-row",
      theme: input.cell.theme,
      expected: input.totals,
    }),
  );
  placements.push(
    await auditDiffStat(page.getByTestId("changes-selected-diff-stat"), {
      id: "changes-selected-diff-stat",
      theme: input.cell.theme,
      expected: input.totals,
    }),
  );
  placements.push(
    ...(await auditMatchingDiffStats(page, {
      selector: '[data-testid^="diff-file-"][data-testid$="-stat"]',
      idPrefix: "diff-file",
      theme: input.cell.theme,
      expected: input.perFile,
      count: FIXTURES.length,
    })),
  );
  const beforeTreeCanvas = await canvasEvidence(page);

  await sidebarRow.hover();
  const hoverCard = page.getByTestId("workspace-hover-card");
  await expect(hoverCard).toBeVisible({ timeout: 10_000 });
  placements.push(
    await auditDiffStat(hoverCard, {
      id: "workspace-hover-card",
      theme: input.cell.theme,
      expected: input.totals,
    }),
  );
  const hoverScreenshot = await capture(page, testInfo, `${input.cell.name}-hover.png`);
  await page.mouse.move(input.cell.width / 2, input.cell.height - 24);
  await expect(hoverCard).toHaveCount(0, { timeout: 10_000 });

  const treeToggle = page.getByTestId("changes-toggle-tree");
  if ((await treeToggle.getAttribute("aria-selected")) !== "true") {
    await treeToggle.click();
  }
  await expect(treeToggle).toHaveAttribute("aria-selected", "true");
  placements.push(
    ...(await auditMatchingDiffStats(page, {
      selector: '[data-testid^="diff-tree-file-"][data-testid$="-stat"]',
      idPrefix: "diff-tree-file",
      theme: input.cell.theme,
      expected: input.perFile,
      count: FIXTURES.length,
    })),
  );
  placements.push(
    await auditDiffStat(page.getByTestId("diff-folder-src-stat"), {
      id: "diff-folder-src-stat",
      theme: input.cell.theme,
      expected: input.totals,
    }),
  );
  placements.push(
    await auditDiffStat(page.getByTestId("diff-folder-src/nested-stat"), {
      id: "diff-folder-src/nested-stat",
      theme: input.cell.theme,
      expected: input.perFile,
    }),
  );
  const afterTreeCanvas = await canvasEvidence(page);
  const treeScreenshot = await capture(page, testInfo, `${input.cell.name}-tree.png`);
  return {
    cell: input.cell,
    placements,
    absentByDesign: [],
    canvas: { beforeTree: beforeTreeCanvas, afterTree: afterTreeCanvas },
    screenshots: [hoverScreenshot, treeScreenshot],
  };
}

async function auditCompactCell(
  page: Page,
  testInfo: TestInfo,
  input: {
    cell: Extract<(typeof CELLS)[number], { presentation: "compact" }>;
    route: string;
    workspaceKey: string;
    totals: DiffCounts;
    perFile: DiffCounts;
  },
) {
  await setCell(page, input.route, input.cell);
  const placements = [];
  await openMobileAgentSidebar(page);
  await expectMobileAgentSidebarVisible(page);
  const sidebarRow = page.getByTestId(`sidebar-workspace-row-${input.workspaceKey}`);
  await sidebarRow.hover();
  placements.push(
    await auditDiffStat(sidebarRow, {
      id: "sidebar-workspace-row",
      theme: input.cell.theme,
      expected: input.totals,
    }),
  );
  await expect(page.getByTestId("workspace-hover-card")).toHaveCount(0);
  const sidebarScreenshot = await capture(page, testInfo, `${input.cell.name}-sidebar.png`);
  await closeMobileAgentSidebar(page);

  const explorerContent = page.getByTestId("explorer-content-area").filter({ visible: true });
  if ((await explorerContent.count()) === 0) {
    await page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first().click();
  }
  const changesTab = page.getByTestId("explorer-tab-changes").filter({ visible: true }).first();
  await expect(changesTab).toBeVisible({ timeout: 30_000 });
  await changesTab.click();
  await expect(explorerContent).toBeVisible({ timeout: 30_000 });
  await expect(explorerContent.getByTestId("changes-header")).toBeVisible({ timeout: 30_000 });
  placements.push(
    ...(await auditMatchingDiffStats(explorerContent, {
      selector: '[data-testid^="diff-file-"][data-testid$="-stat"]',
      idPrefix: "diff-file",
      theme: input.cell.theme,
      expected: input.perFile,
      count: FIXTURES.length,
    })),
  );
  await expect(page.getByTestId("changes-selected-diff-stat")).toHaveCount(0);
  await expect(page.getByTestId("changes-toggle-tree")).toHaveCount(0);
  await expect(page.locator('[data-testid^="diff-tree-file-"][data-testid$="-stat"]')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-testid^="diff-folder-"][data-testid$="-stat"]')).toHaveCount(0);
  await expect(page.getByTestId("workspace-hover-card")).toHaveCount(0);
  const canvas = await canvasEvidence(explorerContent);
  const diffScreenshot = await capture(page, testInfo, `${input.cell.name}-diff.png`);
  return {
    cell: input.cell,
    placements,
    absentByDesign: [
      "workspace-hover-card",
      "changes-selected-diff-stat",
      "changes-toggle-tree",
      "diff-tree-file-*-stat",
      "diff-folder-*-stat",
    ],
    canvas,
    screenshots: [sidebarScreenshot, diffScreenshot],
  };
}

async function readDiffCounts(repoPath: string) {
  const output = (
    await execFileAsync("git", ["diff", "--numstat", "--", ...FIXTURES.map((item) => item.path)], {
      cwd: repoPath,
    })
  ).stdout.trim();
  const files = output.split("\n").map((line) => {
    const [additions, deletions, file] = line.split("\t");
    return { file, additions: Number(additions), deletions: Number(deletions) };
  });
  expect(files).toEqual(
    FIXTURES.map((fixture) => ({ file: fixture.path, additions: 2, deletions: 1 })),
  );
  return {
    files,
    totals: files.reduce(
      (total, file) => ({
        additions: total.additions + file.additions,
        deletions: total.deletions + file.deletions,
      }),
      { additions: 0, deletions: 0 },
    ),
  };
}

async function waitForWorkspaceDiffStat(
  client: SeedDaemonClient,
  input: { workspaceId: string; projectId: string; expected: DiffCounts },
) {
  let projection: WorkspaceProjection | null = null;
  await expect
    .poll(
      async () => {
        const response = await client.fetchWorkspaces({
          filter: { projectId: input.projectId },
        });
        projection =
          (response.entries as WorkspaceProjection[]).find(
            (workspace) => workspace.id === input.workspaceId,
          ) ?? null;
        return projection?.diffStat ?? null;
      },
      {
        message: "public workspace projection exposes the refreshed aggregate diff stat",
        timeout: 30_000,
      },
    )
    .toEqual(input.expected);
  const resolvedProjection = projection as unknown as WorkspaceProjection | null;
  if (!resolvedProjection) {
    throw new Error(`Workspace ${input.workspaceId} disappeared after refresh`);
  }
  return {
    id: resolvedProjection.id,
    projectId: resolvedProjection.projectId,
    diffStat: resolvedProjection.diffStat ?? null,
  };
}

async function createEvidence(hostRoot: string) {
  const initialSourceFiles = await sourceFiles(hostRoot);
  return {
    initialSourceFiles,
    record: {
      schemaVersion: 1,
      requirement: "TC-123 bounded DiffStat chrome classification",
      scope:
        "Shared DiffStat metadata in sidebar, hover card, Changes toolbar, and diff file/folder headers; diff canvas remains a functional-color boundary",
      source: {
        host: await sourceState(hostRoot),
        files: initialSourceFiles,
      },
      runtime: {
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        daemonPort: Number(process.env.E2E_DAEMON_PORT),
        metroPort: Number(process.env.E2E_METRO_PORT),
        defaultPortAccesses: [] as string[],
      },
      fixture: null as null | {
        branch: string;
        files: Array<{ file: string; additions: number; deletions: number }>;
        totals: DiffCounts;
      },
      workspaceProjection: null as null | {
        id: string;
        projectId: string;
        diffStat: DiffCounts | null;
      },
      cells: [] as Array<Record<string, unknown>>,
      cleanup: {
        removedWorkspaceIds: [] as string[],
        projectRecordRemoved: false,
        clientClosed: false,
        repositoryRemoved: false,
        errors: [] as string[],
      },
      failure: null as string | null,
      diagnosticFailure: null as string | null,
    },
  };
}

type Evidence = Awaited<ReturnType<typeof createEvidence>>;

interface TestResources {
  repo: Awaited<ReturnType<typeof createTempGitRepo>> | null;
  client: SeedDaemonClient | null;
  projectId: string | null;
}

async function executeBoundary(
  page: Page,
  testInfo: TestInfo,
  hostRoot: string,
  evidence: Evidence,
  resources: TestResources,
) {
  const { record } = evidence;
  expect(record.source.host.branch).toBe("main");
  expect(record.source.host.revision).toBe(record.source.host.originMain);
  const hostChanges = record.source.host.status ? record.source.host.status.split("\n") : [];
  if (hostChanges.length > 0) expect(hostChanges).toEqual(EXPECTED_PRECOMMIT_HOST_STATUS);
  expect(record.runtime.daemonPort).toBeGreaterThan(0);
  expect(record.runtime.daemonPort).not.toBe(6767);
  expect(record.runtime.daemonHome).not.toBeNull();

  resources.repo = await createTempGitRepo("diff-stat-neutral-", {
    files: FIXTURES.map((fixture) => ({ path: fixture.path, content: fixture.before })),
  });
  const fixtureBranch = "tc-123-diff-stat";
  await execFileAsync("git", ["checkout", "-b", fixtureBranch], { cwd: resources.repo.path });
  for (const fixture of FIXTURES) {
    await writeFile(path.join(resources.repo.path, fixture.path), fixture.after);
  }
  const counts = await readDiffCounts(resources.repo.path);
  record.fixture = { branch: fixtureBranch, ...counts };
  expect(counts.totals).toEqual({ additions: 4, deletions: 2 });

  resources.client = await connectSeedClient();
  const created = await resources.client.createWorkspace({
    source: { kind: "directory", path: resources.repo.path },
    title: "DiffStat neutral evidence",
  });
  if (!created.workspace) throw new Error(created.error ?? "Unable to create DiffStat workspace");
  resources.projectId = created.workspace.projectId;
  const refresh = await resources.client.checkoutRefresh(resources.repo.path);
  expect(refresh).toMatchObject({ success: true, error: null });
  record.workspaceProjection = await waitForWorkspaceDiffStat(resources.client, {
    workspaceId: created.workspace.id,
    projectId: created.workspace.projectId,
    expected: counts.totals,
  });
  const route = buildHostWorkspaceRoute(getServerId(), created.workspace.id);
  const workspaceKey = `${getServerId()}:${created.workspace.id}`;

  for (const cell of CELLS) {
    if (cell.presentation === "wide") {
      record.cells.push(
        await auditWideCell(page, testInfo, {
          cell,
          route,
          workspaceKey,
          totals: counts.totals,
          perFile: { additions: 2, deletions: 1 },
        }),
      );
    } else {
      record.cells.push(
        await auditCompactCell(page, testInfo, {
          cell,
          route,
          workspaceKey,
          totals: counts.totals,
          perFile: { additions: 2, deletions: 1 },
        }),
      );
    }
  }
  expect(record.runtime.defaultPortAccesses).toEqual([]);
  expect(await sourceFiles(hostRoot)).toEqual(evidence.initialSourceFiles);
}

async function cleanupResources(
  resources: TestResources,
  evidence: Evidence["record"],
): Promise<void> {
  const { client, projectId, repo } = resources;
  if (client && projectId) {
    try {
      const removed = await client.removeProject(projectId);
      evidence.cleanup.removedWorkspaceIds = removed.removedWorkspaceIds;
      const remaining = (await client.fetchWorkspaces()).entries.filter(
        (workspace) => workspace.projectId === projectId,
      );
      if (remaining.length > 0) {
        evidence.cleanup.errors.push(
          `project cleanup: project ${projectId} still has workspace records`,
        );
      } else {
        evidence.cleanup.projectRecordRemoved = true;
      }
    } catch (error) {
      evidence.cleanup.errors.push(`project cleanup: ${String(error)}`);
    }
  }
  if (client) {
    try {
      await client.close();
      evidence.cleanup.clientClosed = true;
    } catch (error) {
      evidence.cleanup.errors.push(`client cleanup: ${String(error)}`);
    }
  }
  if (repo) {
    const repoPath = repo.path;
    try {
      await repo.cleanup();
      await expect(access(repoPath)).rejects.toThrow();
      evidence.cleanup.repositoryRemoved = true;
    } catch (error) {
      evidence.cleanup.errors.push(`repository cleanup: ${String(error)}`);
    }
  }
}

async function retainEvidence(evidence: Evidence["record"], testInfo: TestInfo): Promise<unknown> {
  let diagnosticFailure: unknown = null;
  const daemonHome = evidence.runtime.daemonHome;
  if (daemonHome) {
    try {
      await copyFile(path.join(daemonHome, "daemon.log"), testInfo.outputPath("daemon.log"));
    } catch (error) {
      diagnosticFailure = error;
      evidence.diagnosticFailure = `Unable to retain daemon log: ${String(error)}`;
    }
  }
  try {
    await writeFile(
      testInfo.outputPath("diff-stat-neutral-audit.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
  } catch (error) {
    diagnosticFailure ??= error;
    console.error(`Unable to retain DiffStat audit: ${String(error)}`);
  }
  return diagnosticFailure;
}

test("DiffStat metadata stays neutral while the real diff remains visible", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const hostRoot = path.resolve(process.cwd(), "../..");
  const evidence = await createEvidence(hostRoot);
  const recordDefaultPort = (url: string) => {
    try {
      if (new URL(url).port === "6767") evidence.record.runtime.defaultPortAccesses.push(url);
    } catch {
      // Non-URL browser events cannot address the daemon.
    }
  };
  page.on("request", (request) => recordDefaultPort(request.url()));
  page.on("websocket", (socket) => recordDefaultPort(socket.url()));

  const resources: TestResources = { repo: null, client: null, projectId: null };
  let primaryFailure: unknown = null;
  try {
    await executeBoundary(page, testInfo, hostRoot, evidence, resources);
  } catch (error) {
    primaryFailure = error;
    evidence.record.failure =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
  await cleanupResources(resources, evidence.record);
  const diagnosticFailure = await retainEvidence(evidence.record, testInfo);
  if (primaryFailure) throw primaryFailure;
  expect(evidence.record.cleanup.errors).toEqual([]);
  expect(evidence.record.cleanup.projectRecordRemoved).toBe(true);
  expect(evidence.record.cleanup.clientClosed).toBe(true);
  expect(evidence.record.cleanup.repositoryRemoved).toBe(true);
  if (diagnosticFailure) throw diagnosticFailure;
});
