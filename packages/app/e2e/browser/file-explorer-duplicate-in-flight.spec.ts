import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  connectSeedClient,
  seedWorkspace,
  type SeededWorkspace,
} from "../support/helpers/seed-client";

const FILE_NAME = "duplicate-intent.txt";
const COPY_NAME = "duplicate-intent copy.txt";
const FILE_BYTES = "The first Duplicate request is held before daemon dispatch.\n";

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
    duplicatedPath: string | null;
    success: boolean;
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

async function holdFirstDuplicateRequest(page: Page, expectedCwd: string) {
  const requests: DuplicateRequest[] = [];
  const responses: DuplicateResponse[] = [];
  const unexpectedRequests: Array<{
    requestIdPresent: boolean;
    cwdMatches: boolean;
    pathMatches: boolean;
  }> = [];
  let firstHeld:
    | { server: { send: (message: string) => void }; message: string; request: DuplicateRequest }
    | undefined;
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DuplicateRequest };
        if (wire.message?.type === "fs.entry.duplicate.request") {
          if (
            wire.message.cwd !== expectedCwd ||
            wire.message.path !== FILE_NAME ||
            !wire.message.requestId
          ) {
            unexpectedRequests.push({
              requestIdPresent: Boolean(wire.message.requestId),
              cwdMatches: wire.message.cwd === expectedCwd,
              pathMatches: wire.message.path === FILE_NAME,
            });
            // Never dispatch an unexpected file mutation from this browser.
            return;
          }
          requests.push(wire.message);
          if (requests.length === 1) {
            firstHeld = { server, message, request: wire.message };
          }
          // The second request is observation only; never forward it to the daemon.
          return;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DuplicateResponse };
        if (
          wire.message?.type === "fs.entry.duplicate.response" &&
          requests.some((request) => request.requestId === wire.message?.payload.requestId)
        ) {
          responses.push(wire.message);
        }
      }
      browser.send(message);
    });
  });
  return {
    requests,
    responses,
    unexpectedRequests,
    firstHeld: () => firstHeld?.request ?? null,
    releaseFirstIfHeld: () => {
      if (!firstHeld) return false;
      firstHeld.server.send(firstHeld.message);
      firstHeld = undefined;
      return true;
    },
  };
}

async function refuseFirstDuplicateThenForwardRetry(page: Page, expectedCwd: string) {
  const requests: DuplicateRequest[] = [];
  const realResponses: DuplicateResponse[] = [];
  let unexpectedRequestCount = 0;
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DuplicateRequest };
        if (wire.message?.type === "fs.entry.duplicate.request") {
          if (
            wire.message.cwd !== expectedCwd ||
            wire.message.path !== FILE_NAME ||
            !wire.message.requestId ||
            requests.length >= 2
          ) {
            unexpectedRequestCount += 1;
            return;
          }
          requests.push(wire.message);
          if (requests.length === 1) {
            // A correlated, definite refusal before daemon dispatch; no copy can be created.
            browser.send(
              JSON.stringify({
                type: "session",
                message: {
                  type: "fs.entry.duplicate.response",
                  payload: {
                    requestId: wire.message.requestId,
                    cwd: wire.message.cwd,
                    path: wire.message.path,
                    duplicatedPath: null,
                    success: false,
                    error: "Test-gated Duplicate refusal",
                  },
                },
              }),
            );
          } else {
            server.send(message);
          }
          return;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DuplicateResponse };
        if (
          wire.message?.type === "fs.entry.duplicate.response" &&
          wire.message.payload.requestId === requests[1]?.requestId
        ) {
          realResponses.push(wire.message);
        }
      }
      browser.send(message);
    });
  });
  return {
    requests,
    realResponses,
    unexpectedRequestCount: () => unexpectedRequestCount,
  };
}

async function openDuplicateContext(page: Page) {
  const tree = page.getByTestId("file-explorer-tree-scroll");
  await tree.getByText(FILE_NAME, { exact: true }).click({ button: "right" });
  const action = page.getByTestId(/file-explorer-row-\d+-duplicate$/).filter({ visible: true });
  await expect(action).toBeVisible();
  return action;
}

for (const cell of [
  { name: "light-wide", theme: "light", width: 1280, highText: false },
  { name: "dark-compact-high-text", theme: "dark", width: 390, highText: true },
] as const) {
  // eslint-disable-next-line complexity
  test(`Files dispatches one Duplicate for a pending source: ${cell.name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const root = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
      `duplicate-in-flight-${cell.name}`,
    );
    await mkdir(root, { recursive: true });
    const audit: Record<string, unknown> = {
      cell,
      head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      port: getE2EDaemonPort(),
      completed: false,
      screenshots: [] as Array<{ file: string; sha256: string }>,
    };
    let workspace: SeededWorkspace | null = null;
    let wire: Awaited<ReturnType<typeof holdFirstDuplicateRequest>> | null = null;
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
      expect(Number(getE2EDaemonPort())).not.toBe(6767);
      audit.paneSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/file-explorer-pane.tsx"),
      );
      audit.menuSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/file-actions-menu.tsx"),
      );
      audit.testSha256 = await sha256(__filename);
      workspace = await seedWorkspace({
        repoPrefix: "duplicate-in-flight-",
        repo: { files: [{ path: FILE_NAME, content: FILE_BYTES }] },
      });
      const filePath = path.join(workspace.repoPath, FILE_NAME);
      const copyPath = path.join(workspace.repoPath, COPY_NAME);
      wire = await holdFirstDuplicateRequest(page, workspace.workspaceDirectory);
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
      const entry = tree.getByText(FILE_NAME, { exact: true });
      await expect(entry).toBeVisible();

      step = "first-duplicate-held-before-daemon";
      await (await openDuplicateContext(page)).click();
      await expect.poll(() => routedWire.firstHeld(), { timeout: 15_000 }).not.toBeNull();
      expect(wire.requests).toHaveLength(1);
      expect(wire.requests[0]).toMatchObject({
        cwd: workspace.workspaceDirectory,
        path: FILE_NAME,
      });
      audit.firstRequestId = wire.requests[0]?.requestId;
      expect(await readFile(filePath, "utf8")).toBe(FILE_BYTES);
      expect(await exists(copyPath)).toBe(false);
      await capture("first-request-held.png");

      step = "pending-repeat-attempt";
      const pendingDuplicate = await openDuplicateContext(page);
      await expect(pendingDuplicate).toHaveAttribute("data-menu-disabled", "true");
      await expect(pendingDuplicate.getByRole("progressbar")).toBeVisible();
      audit.pendingActionDisabled = true;
      audit.pendingProgressVisible = true;
      const pendingRect = await pendingDuplicate.boundingBox();
      if (!pendingRect) throw new Error("Pending Duplicate has no painted bounds");
      await page.mouse.click(
        pendingRect.x + pendingRect.width / 2,
        pendingRect.y + pendingRect.height / 2,
      );
      await pendingDuplicate.press("Enter");
      await page.waitForTimeout(250);
      audit.requestIdsBeforeRelease = wire.requests.map((request) => request.requestId);
      audit.responsesBeforeRelease = wire.responses.length;
      await capture("repeat-attempt-before-release.png");
      expect(wire.requests).toHaveLength(1);
      expect(wire.responses).toHaveLength(0);
      expect(wire.unexpectedRequests).toEqual([]);
      await expect(pendingDuplicate).toHaveAttribute("data-menu-disabled", "true");
      await expect(pendingDuplicate.getByRole("progressbar")).toBeVisible();
      expect(await exists(copyPath)).toBe(false);

      step = "original-request-completed";
      expect(wire.releaseFirstIfHeld()).toBe(true);
      await expect
        .poll(
          () =>
            routedWire.responses.find(
              (response) => response.payload.requestId === routedWire.requests[0]?.requestId,
            ),
          { timeout: 15_000 },
        )
        .toMatchObject({
          payload: {
            requestId: wire.requests[0]?.requestId,
            cwd: workspace.workspaceDirectory,
            path: FILE_NAME,
            duplicatedPath: COPY_NAME,
            success: true,
            error: null,
          },
        });
      await expect.poll(() => readFile(copyPath, "utf8")).toBe(FILE_BYTES);
      await expect(tree.getByText(COPY_NAME, { exact: true })).toBeVisible();
      audit.confirmedResponse = {
        requestId: wire.responses[0]?.payload.requestId,
        duplicatedPath: wire.responses[0]?.payload.duplicatedPath,
        success: wire.responses[0]?.payload.success,
      };
      await capture("original-duplicate-completed.png");
      behaviorCompleted = true;
    } finally {
      audit.step = step;
      const cleanupErrors: string[] = [];
      audit.requestCount = wire?.requests.length ?? 0;
      audit.responseCount = wire?.responses.length ?? 0;
      audit.unexpectedRequests = wire?.unexpectedRequests ?? [];
      audit.firstRequestReleasedForCleanup = wire?.releaseFirstIfHeld() ?? false;
      if (audit.firstRequestReleasedForCleanup === true && wire) {
        try {
          await expect
            .poll(
              () =>
                wire?.responses.some(
                  (response) => response.payload.requestId === wire?.requests[0]?.requestId,
                ),
              { timeout: 5_000 },
            )
            .toBe(true);
          audit.firstCleanupResponseConfirmed = true;
        } catch {
          cleanupErrors.push("first-cleanup-response-unconfirmed");
        }
      }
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
      const daemonLog = path.join(process.env.E2E_OPENKALS_HOME || "", "daemon.log");
      try {
        if (process.env.E2E_OPENKALS_HOME && (await exists(daemonLog))) {
          await copyFile(daemonLog, path.join(root, "daemon.log"));
          audit.daemonLogSha256 = await sha256(path.join(root, "daemon.log"));
        } else {
          cleanupErrors.push("daemon-log-retention-failed");
        }
      } catch {
        cleanupErrors.push("daemon-log-retention-failed");
      }
      audit.cleanupErrors = cleanupErrors;
      audit.behaviorCompleted = behaviorCompleted;
      audit.completed =
        behaviorCompleted &&
        audit.workspaceCleanupReturned === true &&
        audit.repoPathPresent === false &&
        audit.projectPresent === false &&
        audit.workspacePresent === false &&
        (wire?.unexpectedRequests.length ?? 0) === 0 &&
        typeof audit.daemonLogSha256 === "string" &&
        cleanupErrors.length === 0;
      await writeFile(path.join(root, "audit.json"), JSON.stringify(audit, null, 2));
    }
    if (!audit.completed) throw new Error("Duplicate in-flight test lacks cleanup evidence");
  });
}

// A test-gated correlated refusal is distinct from an ambiguous disconnect or timeout.
// eslint-disable-next-line complexity
test("Files permits an explicit Duplicate retry after a confirmed refusal", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const root = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "duplicate-confirmed-refusal-retry",
  );
  await mkdir(root, { recursive: true });
  const audit: Record<string, unknown> = {
    head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    port: getE2EDaemonPort(),
    completed: false,
    failureKind: "test-gated-correlated-pre-dispatch-refusal",
    screenshots: [] as Array<{ file: string; sha256: string }>,
  };
  let workspace: SeededWorkspace | null = null;
  let wire: Awaited<ReturnType<typeof refuseFirstDuplicateThenForwardRetry>> | null = null;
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
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    audit.paneSha256 = await sha256(
      path.resolve(__dirname, "../../src/components/file-explorer-pane.tsx"),
    );
    audit.menuSha256 = await sha256(
      path.resolve(__dirname, "../../src/components/file-actions-menu.tsx"),
    );
    audit.testSha256 = await sha256(__filename);
    workspace = await seedWorkspace({
      repoPrefix: "duplicate-refusal-retry-",
      repo: { files: [{ path: FILE_NAME, content: FILE_BYTES }] },
    });
    const copyPath = path.join(workspace.repoPath, COPY_NAME);
    wire = await refuseFirstDuplicateThenForwardRetry(page, workspace.workspaceDirectory);
    const routedWire = wire;
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.workspaceId);
    await openFileExplorer(page);

    step = "definite-refusal";
    await (await openDuplicateContext(page)).click();
    await expect(page.getByTestId("app-toast-message")).toHaveText("Test-gated Duplicate refusal");
    expect(wire.requests).toHaveLength(1);
    expect(await exists(copyPath)).toBe(false);
    const retryAction = await openDuplicateContext(page);
    await expect(retryAction).not.toHaveAttribute("data-menu-disabled", "true");
    await expect(retryAction.getByRole("progressbar")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(wire.requests).toHaveLength(1);
    audit.firstRequestId = wire.requests[0]?.requestId;
    await capture("refusal-action-reenabled.png");

    step = "explicit-retry";
    await retryAction.click();
    await expect.poll(() => routedWire.requests.length).toBe(2);
    expect(wire.requests[1]?.requestId).not.toBe(wire.requests[0]?.requestId);
    await expect
      .poll(
        () =>
          routedWire.realResponses.find(
            (response) => response.payload.requestId === routedWire.requests[1]?.requestId,
          ),
        { timeout: 15_000 },
      )
      .toMatchObject({
        payload: {
          requestId: wire.requests[1]?.requestId,
          cwd: workspace.workspaceDirectory,
          path: FILE_NAME,
          duplicatedPath: COPY_NAME,
          success: true,
          error: null,
        },
      });
    await expect.poll(() => readFile(copyPath, "utf8")).toBe(FILE_BYTES);
    await expect(page.getByTestId("file-explorer-tree-scroll").getByText(COPY_NAME)).toBeVisible();
    expect(wire.unexpectedRequestCount()).toBe(0);
    audit.requestIds = wire.requests.map((request) => request.requestId);
    audit.realResponseId = wire.realResponses[0]?.payload.requestId;
    await capture("retry-created-one-copy.png");
    behaviorCompleted = true;
  } finally {
    audit.step = step;
    const cleanupErrors: string[] = [];
    audit.requestCount = wire?.requests.length ?? 0;
    audit.realResponseCount = wire?.realResponses.length ?? 0;
    audit.unexpectedRequestCount = wire?.unexpectedRequestCount() ?? 0;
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
    const daemonLog = path.join(process.env.E2E_OPENKALS_HOME || "", "daemon.log");
    try {
      if (process.env.E2E_OPENKALS_HOME && (await exists(daemonLog))) {
        await copyFile(daemonLog, path.join(root, "daemon.log"));
        audit.daemonLogSha256 = await sha256(path.join(root, "daemon.log"));
      } else {
        cleanupErrors.push("daemon-log-retention-failed");
      }
    } catch {
      cleanupErrors.push("daemon-log-retention-failed");
    }
    audit.cleanupErrors = cleanupErrors;
    audit.behaviorCompleted = behaviorCompleted;
    audit.completed =
      behaviorCompleted &&
      audit.workspaceCleanupReturned === true &&
      audit.repoPathPresent === false &&
      audit.projectPresent === false &&
      audit.workspacePresent === false &&
      (wire?.unexpectedRequestCount() ?? 0) === 0 &&
      typeof audit.daemonLogSha256 === "string" &&
      cleanupErrors.length === 0;
    await writeFile(path.join(root, "audit.json"), JSON.stringify(audit, null, 2));
  }
  if (!audit.completed) throw new Error("Duplicate refusal/retry test lacks cleanup evidence");
});
