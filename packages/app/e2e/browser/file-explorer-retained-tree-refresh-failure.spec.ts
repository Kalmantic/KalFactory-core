import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { ensureSidePanel } from "../support/helpers/workspace-tabs";
import {
  connectSeedClient,
  seedWorkspace,
  type SeededWorkspace,
} from "../support/helpers/seed-client";

const FILE_NAME = "retained-tree.txt";
const COPY_NAME = "retained-tree copy.txt";
const FILE_BYTES = "A confirmed duplicate must not erase the previously loaded Files tree.\n";
const LIST_ERROR = "Test-gated root listing failure after confirmed Duplicate";

interface DuplicateRequest {
  type: "fs.entry.duplicate.request";
  requestId: string;
  cwd: string;
  path: string;
}

interface DuplicateResponse {
  type: "fs.entry.duplicate.response";
  payload: {
    requestId: string;
    cwd: string;
    path: string;
    success: boolean;
    duplicatedPath: string | null;
    error: string | null;
  };
}

interface ListRequest {
  type: "file_explorer_request";
  requestId: string;
  cwd: string;
  path?: string;
  mode: "list" | "file";
}

interface ListResponse {
  type: "file_explorer_response";
  payload: {
    requestId: string;
    cwd: string;
    path: string;
    mode: "list" | "file";
    directory: { path: string; entries: unknown[] } | null;
    file: unknown | null;
    error: string | null;
  };
}

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function interceptPostDuplicateRootRefresh(page: Page, expectedCwd: string) {
  const duplicateRequests: DuplicateRequest[] = [];
  const duplicateResponses: DuplicateResponse[] = [];
  const rootListRequests: ListRequest[] = [];
  const rootListResponses: Array<{ requestId: string; wasRewritten: boolean }> = [];
  const unexpectedDuplicateTargets: Array<{ cwdMatches: boolean; pathMatches: boolean }> = [];
  let rewrittenResponse: {
    requestId: string;
    realDirectoryEntries: number | null;
    error: string;
  } | null = null;

  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DuplicateRequest | ListRequest };
        if (wire.message?.type === "fs.entry.duplicate.request") {
          if (
            wire.message.cwd !== expectedCwd ||
            wire.message.path !== FILE_NAME ||
            !wire.message.requestId ||
            duplicateRequests.length > 0
          ) {
            unexpectedDuplicateTargets.push({
              cwdMatches: wire.message.cwd === expectedCwd,
              pathMatches: wire.message.path === FILE_NAME,
            });
            // Never dispatch a second or unexpected destructive operation.
            return;
          }
          duplicateRequests.push(wire.message);
        }
        if (
          wire.message?.type === "file_explorer_request" &&
          wire.message.cwd === expectedCwd &&
          wire.message.mode === "list" &&
          (wire.message.path === "." || !wire.message.path)
        ) {
          rootListRequests.push(wire.message);
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DuplicateResponse | ListResponse };
        if (
          wire.message?.type === "fs.entry.duplicate.response" &&
          wire.message.payload.requestId === duplicateRequests[0]?.requestId
        ) {
          duplicateResponses.push(wire.message);
        }
        if (
          wire.message?.type === "file_explorer_response" &&
          wire.message.payload.cwd === expectedCwd &&
          wire.message.payload.mode === "list" &&
          wire.message.payload.path === "." &&
          rootListRequests.some((request) => request.requestId === wire.message?.payload.requestId)
        ) {
          const afterDuplicate = duplicateResponses.some(
            (response) => response.payload.success === true,
          );
          if (afterDuplicate && !rewrittenResponse) {
            rewrittenResponse = {
              requestId: wire.message.payload.requestId,
              realDirectoryEntries: wire.message.payload.directory?.entries.length ?? null,
              error: LIST_ERROR,
            };
            rootListResponses.push({
              requestId: wire.message.payload.requestId,
              wasRewritten: true,
            });
            browser.send(
              JSON.stringify({
                type: "session",
                message: {
                  type: "file_explorer_response",
                  payload: {
                    ...wire.message.payload,
                    directory: null,
                    file: null,
                    error: LIST_ERROR,
                  },
                },
              }),
            );
            return;
          }
          rootListResponses.push({
            requestId: wire.message.payload.requestId,
            wasRewritten: false,
          });
        }
      }
      browser.send(message);
    });
  });
  return {
    duplicateRequests,
    duplicateResponses,
    rootListRequests,
    rootListResponses,
    unexpectedDuplicateTargets,
    getRewrittenResponse: () => rewrittenResponse,
  };
}

async function openDuplicateContext(page: Page) {
  const tree = page.getByTestId("file-explorer-tree-scroll");
  await tree.getByText(FILE_NAME, { exact: true }).click({ button: "right" });
  const action = page.getByTestId(/file-explorer-row-\d+-duplicate$/).filter({ visible: true });
  await expect(action).toBeVisible();
  return action;
}

async function failFirstRootListing(page: Page, expectedCwd: string) {
  const rootRequests: ListRequest[] = [];
  const rootResponses: Array<{ requestId: string; wasRewritten: boolean }> = [];
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: ListRequest };
        if (
          wire.message?.type === "file_explorer_request" &&
          wire.message.cwd === expectedCwd &&
          wire.message.mode === "list" &&
          (wire.message.path === "." || !wire.message.path)
        ) {
          rootRequests.push(wire.message);
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: ListResponse };
        if (
          wire.message?.type === "file_explorer_response" &&
          wire.message.payload.cwd === expectedCwd &&
          wire.message.payload.mode === "list" &&
          wire.message.payload.path === "." &&
          rootRequests.some((request) => request.requestId === wire.message?.payload.requestId)
        ) {
          const wasRewritten = rootResponses.length === 0;
          rootResponses.push({ requestId: wire.message.payload.requestId, wasRewritten });
          if (wasRewritten) {
            browser.send(
              JSON.stringify({
                type: "session",
                message: {
                  type: "file_explorer_response",
                  payload: {
                    ...wire.message.payload,
                    directory: null,
                    file: null,
                    error: LIST_ERROR,
                  },
                },
              }),
            );
            return;
          }
        }
      }
      browser.send(message);
    });
  });
  return { rootRequests, rootResponses };
}

for (const cell of [
  { name: "light-wide", theme: "light", width: 1280, highText: false },
  { name: "dark-compact-high-text", theme: "dark", width: 390, highText: true },
] as const) {
  // eslint-disable-next-line complexity
  test(`Files retains a confirmed root tree across a failed post-Duplicate refresh: ${cell.name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const root = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
      `retained-tree-refresh-${cell.name}`,
    );
    await mkdir(root, { recursive: true });
    const audit: Record<string, unknown> = {
      cell,
      head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      port: Number(getE2EDaemonPort()),
      completed: false,
      screenshots: [] as Array<{ file: string; sha256: string }>,
    };
    let workspace: SeededWorkspace | null = null;
    let wire: Awaited<ReturnType<typeof interceptPostDuplicateRootRefresh>> | null = null;
    let step = "setup";
    let behaviorCompleted = false;
    const capture = async (file: string) => {
      const absolute = path.join(root, file);
      await page.screenshot({ path: absolute });
      (audit.screenshots as Array<{ file: string; sha256: string }>).push({
        file,
        sha256: await sha256(absolute),
      });
    };
    try {
      expect(audit.port).not.toBe(6767);
      audit.paneSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/file-explorer-pane.tsx"),
      );
      audit.alertSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/ui/alert.tsx"),
      );
      audit.themeSha256 = await sha256(path.resolve(__dirname, "../../src/styles/theme.ts"));
      audit.testSha256 = await sha256(__filename);
      workspace = await seedWorkspace({
        repoPrefix: "retained-tree-refresh-",
        repo: { files: [{ path: FILE_NAME, content: FILE_BYTES }] },
      });
      const copyPath = path.join(workspace.repoPath, COPY_NAME);
      wire = await interceptPostDuplicateRootRefresh(page, workspace.workspaceDirectory);
      const routedWire = wire;
      await page.addInitScript(
        ({ theme, highText }) => {
          localStorage.setItem(
            "@openkals:app-settings",
            JSON.stringify({ theme, ...(highText ? { uiBaseFontSize: 21 } : {}) }),
          );
        },
        { theme: cell.theme, highText: cell.highText },
      );
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);
      if (cell.width === 390) await page.setViewportSize({ width: 390, height: 844 });
      const tree = page.getByTestId("file-explorer-tree-scroll");
      const originalRow = tree.getByText(FILE_NAME, { exact: true });
      await expect(originalRow).toBeVisible();
      expect(wire.rootListResponses.some((response) => !response.wasRewritten)).toBe(true);
      audit.initialListingDelivered = true;
      await capture("confirmed-tree-before-duplicate.png");

      step = "real-duplicate-then-correlated-root-list-error";
      await (await openDuplicateContext(page)).click();
      await expect.poll(() => routedWire.duplicateResponses.length).toBe(1);
      expect(wire.duplicateResponses[0]).toMatchObject({
        payload: {
          requestId: wire.duplicateRequests[0]?.requestId,
          cwd: workspace.workspaceDirectory,
          path: FILE_NAME,
          duplicatedPath: COPY_NAME,
          success: true,
          error: null,
        },
      });
      await expect.poll(() => readFile(copyPath, "utf8")).toBe(FILE_BYTES);
      await expect.poll(() => routedWire.getRewrittenResponse()).not.toBeNull();
      const rewrittenResponse = wire.getRewrittenResponse();
      expect(rewrittenResponse?.realDirectoryEntries).toBeGreaterThanOrEqual(2);
      expect(wire.duplicateRequests).toHaveLength(1);
      expect(wire.unexpectedDuplicateTargets).toEqual([]);
      audit.duplicateRequestId = wire.duplicateRequests[0]?.requestId;
      audit.realDuplicateResponseId = wire.duplicateResponses[0]?.payload.requestId;
      audit.rewrittenListing = rewrittenResponse;
      const retainedError = page.getByTestId("file-explorer-retained-tree-error");
      await expect(retainedError).toBeVisible();
      await expect(retainedError).toHaveAttribute("role", "alert");
      await expect(retainedError.getByText(LIST_ERROR, { exact: true })).toBeVisible();
      await expect(retainedError.getByRole("button", { name: "Retry" })).toBeVisible();
      const alertPaint = await retainedError.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          background: getComputedStyle(element).backgroundColor,
          rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
        };
      });
      expect(alertPaint.background).toBe(
        cell.theme === "light" ? "rgb(241, 244, 235)" : "rgb(42, 37, 25)",
      );
      expect(alertPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(alertPaint.rect.right).toBeLessThanOrEqual(cell.width);
      expect(alertPaint.rect.bottom).toBeLessThanOrEqual(cell.width === 390 ? 844 : 800);
      audit.alertPaint = alertPaint;
      await capture("after-failed-background-refresh.png");

      // RED on the unchanged source: the cached directory is in the store but the
      // full-screen error return removes the existing rows from the rendered tree.
      await expect(originalRow).toBeVisible();
      await expect(retainedError.getByRole("button", { name: "Retry" })).toBeVisible();
      expect(wire.duplicateRequests).toHaveLength(1);

      step = "explicit-retry-real-root-list";
      await retainedError.getByRole("button", { name: "Retry" }).click();
      await expect
        .poll(
          () => routedWire.rootListResponses.filter((response) => !response.wasRewritten).length,
        )
        .toBeGreaterThanOrEqual(2);
      await expect(tree.getByText(FILE_NAME, { exact: true })).toBeVisible();
      await expect(tree.getByText(COPY_NAME, { exact: true })).toBeVisible();
      await expect(page.getByText(LIST_ERROR, { exact: true })).toHaveCount(0);
      expect(wire.duplicateRequests).toHaveLength(1);
      audit.rootListRequestIds = wire.rootListRequests.map((request) => request.requestId);
      audit.rootListResponses = wire.rootListResponses;
      await capture("after-explicit-retry.png");
      behaviorCompleted = true;
    } finally {
      audit.step = step;
      audit.behaviorCompleted = behaviorCompleted;
      audit.duplicateRequestCount = wire?.duplicateRequests.length ?? 0;
      audit.duplicateResponses = wire?.duplicateResponses.map((response) => ({
        requestId: response.payload.requestId,
        success: response.payload.success,
        duplicatedPath: response.payload.duplicatedPath,
      }));
      audit.rewrittenListing = wire?.getRewrittenResponse() ?? null;
      audit.unexpectedDuplicateTargets = wire?.unexpectedDuplicateTargets ?? [];
      const cleanupErrors: string[] = [];
      const cleanupWorkspace = workspace;
      if (cleanupWorkspace) {
        try {
          await cleanupWorkspace.cleanup();
          audit.workspaceCleanupReturned = true;
        } catch {
          audit.workspaceCleanupReturned = false;
          cleanupErrors.push("workspace-cleanup-failed");
        }
        audit.repoPathPresent = await exists(cleanupWorkspace.repoPath).catch(() => null);
        try {
          const observer = await connectSeedClient();
          try {
            audit.projectPresent = (await observer.listProjects()).projects.some(
              (project) => project.projectId === cleanupWorkspace.projectId,
            );
            audit.workspacePresent = (await observer.fetchWorkspaces()).entries.some(
              (entry) => entry.id === cleanupWorkspace.workspaceId,
            );
          } finally {
            await observer.close();
          }
        } catch {
          cleanupErrors.push("public-cleanup-check-failed");
        }
      }
      const daemonHome = process.env.E2E_OPENKALS_HOME;
      if (daemonHome && (await exists(path.join(daemonHome, "daemon.log")))) {
        try {
          await copyFile(path.join(daemonHome, "daemon.log"), path.join(root, "daemon.log"));
          audit.daemonLogSha256 = await sha256(path.join(root, "daemon.log"));
        } catch {
          cleanupErrors.push("daemon-log-retention-failed");
        }
      } else {
        cleanupErrors.push("daemon-log-retention-failed");
      }
      audit.cleanupErrors = cleanupErrors;
      audit.completed =
        behaviorCompleted &&
        audit.workspaceCleanupReturned === true &&
        audit.repoPathPresent === false &&
        audit.projectPresent === false &&
        audit.workspacePresent === false &&
        (wire?.duplicateRequests.length ?? 0) === 1 &&
        (wire?.unexpectedDuplicateTargets.length ?? 0) === 0 &&
        typeof audit.daemonLogSha256 === "string" &&
        cleanupErrors.length === 0;
      await writeFile(path.join(root, "audit.json"), JSON.stringify(audit, null, 2));
    }
    if (!audit.completed) throw new Error("Retained-tree refresh test lacks complete evidence");
  });
}

test("Files keeps the initial no-cache root-list error blocking until explicit Retry", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const root = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "retained-tree-initial-no-cache",
  );
  await mkdir(root, { recursive: true });
  const audit: Record<string, unknown> = {
    head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    port: Number(getE2EDaemonPort()),
    paneSha256: await sha256(
      path.resolve(__dirname, "../../src/components/file-explorer-pane.tsx"),
    ),
    testSha256: await sha256(__filename),
    completed: false,
    screenshots: [] as Array<{ file: string; sha256: string }>,
  };
  let workspace: SeededWorkspace | null = null;
  let wire: Awaited<ReturnType<typeof failFirstRootListing>> | null = null;
  let behaviorCompleted = false;
  const capture = async (file: string) => {
    const absolute = path.join(root, file);
    await page.screenshot({ path: absolute });
    (audit.screenshots as Array<{ file: string; sha256: string }>).push({
      file,
      sha256: await sha256(absolute),
    });
  };
  try {
    expect(audit.port).not.toBe(6767);
    workspace = await seedWorkspace({
      repoPrefix: "retained-tree-initial-",
      repo: { files: [{ path: FILE_NAME, content: FILE_BYTES }] },
    });
    wire = await failFirstRootListing(page, workspace.workspaceDirectory);
    const routedWire = wire;
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.workspaceId);
    const panel = await ensureSidePanel(page);
    const filesTab = panel.getByTestId("workspace-tab-files");
    if ((await filesTab.count()) === 0) {
      await panel.getByTestId("workspace-new-tab-menu-trigger").click();
      await page.getByTestId("workspace-new-tab-menu-files").filter({ visible: true }).click();
    } else {
      await filesTab.click({ position: { x: 12, y: 13 } });
    }
    await expect(filesTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(LIST_ERROR, { exact: true })).toBeVisible();
    await expect(page.getByTestId("file-explorer-tree-scroll")).toHaveCount(0);
    await expect(page.getByTestId("file-explorer-retained-tree-error")).toHaveCount(0);
    await expect(page.getByText("Retry", { exact: true })).toBeVisible();
    expect(wire.rootResponses).toHaveLength(1);
    expect(wire.rootResponses[0]).toEqual({
      requestId: wire.rootRequests[0]?.requestId,
      wasRewritten: true,
    });
    await capture("initial-blocking-error.png");

    await page.getByText("Retry", { exact: true }).click();
    await expect
      .poll(() => routedWire.rootResponses.filter((response) => !response.wasRewritten).length)
      .toBe(1);
    await expect(page.getByTestId("file-explorer-tree-scroll").getByText(FILE_NAME)).toBeVisible();
    await expect(page.getByText(LIST_ERROR, { exact: true })).toHaveCount(0);
    audit.rootRequestIds = wire.rootRequests.map((request) => request.requestId);
    audit.rootResponses = wire.rootResponses;
    await capture("initial-retry-loaded-tree.png");
    behaviorCompleted = true;
  } finally {
    audit.behaviorCompleted = behaviorCompleted;
    audit.rootResponses = wire?.rootResponses ?? [];
    const cleanupErrors: string[] = [];
    if (workspace) {
      try {
        await workspace.cleanup();
        audit.workspaceCleanupReturned = true;
      } catch {
        cleanupErrors.push("workspace-cleanup-failed");
      }
      audit.repoPathPresent = await exists(workspace.repoPath).catch(() => null);
      try {
        const observer = await connectSeedClient();
        try {
          audit.projectPresent = (await observer.listProjects()).projects.some(
            (project) => project.projectId === workspace?.projectId,
          );
          audit.workspacePresent = (await observer.fetchWorkspaces()).entries.some(
            (entry) => entry.id === workspace?.workspaceId,
          );
        } finally {
          await observer.close();
        }
      } catch {
        cleanupErrors.push("public-cleanup-check-failed");
      }
    }
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome && (await exists(path.join(daemonHome, "daemon.log")))) {
      try {
        await copyFile(path.join(daemonHome, "daemon.log"), path.join(root, "daemon.log"));
        audit.daemonLogSha256 = await sha256(path.join(root, "daemon.log"));
      } catch {
        cleanupErrors.push("daemon-log-retention-failed");
      }
    } else {
      cleanupErrors.push("daemon-log-retention-failed");
    }
    audit.cleanupErrors = cleanupErrors;
    audit.completed =
      behaviorCompleted &&
      audit.workspaceCleanupReturned === true &&
      audit.repoPathPresent === false &&
      audit.projectPresent === false &&
      audit.workspacePresent === false &&
      typeof audit.daemonLogSha256 === "string" &&
      cleanupErrors.length === 0;
    await writeFile(path.join(root, "audit.json"), JSON.stringify(audit, null, 2));
  }
  if (!audit.completed) throw new Error("Initial no-cache test lacks complete evidence");
});
