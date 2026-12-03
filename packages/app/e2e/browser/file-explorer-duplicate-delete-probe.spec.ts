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

const FILE_NAME = "duplicate-delete-probe.txt";
const FILE_BYTES = "This file should remain while Delete is held.\n";

interface DeleteRequest {
  type: "fs.entry.delete.request";
  requestId: string;
  cwd: string;
  path: string;
}

interface DeleteResponse {
  type: "fs.entry.delete.response";
  payload: { requestId: string; cwd: string; path: string; success: boolean; error: string | null };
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

async function holdFirstDeleteRequest(page: Page, expectedCwd: string) {
  const requests: DeleteRequest[] = [];
  const responses: DeleteResponse[] = [];
  const unexpectedDeletes: Array<{
    requestIdPresent: boolean;
    cwdMatches: boolean;
    pathMatches: boolean;
  }> = [];
  let firstHeld:
    | { server: { send: (message: string) => void }; message: string; request: DeleteRequest }
    | undefined;
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DeleteRequest };
        if (wire.message?.type === "fs.entry.delete.request") {
          if (
            wire.message.cwd !== expectedCwd ||
            wire.message.path !== FILE_NAME ||
            !wire.message.requestId
          ) {
            unexpectedDeletes.push({
              requestIdPresent: Boolean(wire.message.requestId),
              cwdMatches: wire.message.cwd === expectedCwd,
              pathMatches: wire.message.path === FILE_NAME,
            });
            // Never forward an unexpected destructive request from this browser.
            return;
          }
          requests.push(wire.message);
          if (requests.length === 1) {
            firstHeld = { server, message, request: wire.message };
          }
          // Never dispatch a second Delete. This probe observes client behavior only.
          return;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: DeleteResponse };
        if (
          wire.message?.type === "fs.entry.delete.response" &&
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
    unexpectedDeletes,
    firstHeld: () => firstHeld?.request ?? null,
    releaseFirstIfHeld: () => {
      if (firstHeld) {
        firstHeld.server.send(firstHeld.message);
        firstHeld = undefined;
        return true;
      }
      return false;
    },
  };
}

async function openDeleteContext(page: Page) {
  const tree = page.getByTestId("file-explorer-tree-scroll");
  await tree.getByText(FILE_NAME, { exact: true }).click({ button: "right" });
  const action = page.getByTestId(/file-explorer-row-\d+-delete$/).filter({ visible: true });
  await expect(action).toBeVisible();
  return action;
}

async function confirmDeleteFromContext(page: Page, accept = true): Promise<string> {
  const action = await openDeleteContext(page);
  const confirmation = new Promise<string>((resolve) => {
    page.once("dialog", async (dialog) => {
      const message = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      resolve(message);
    });
  });
  await action.click();
  return confirmation;
}

for (const cell of [
  { name: "light-wide", theme: "light", width: 1280, highText: false },
  { name: "dark-compact-high-text", theme: "dark", width: 390, highText: true },
] as const) {
  // One held real RPC, repeated user actions, and public teardown form one browser contract.
  // eslint-disable-next-line complexity
  test(`Files does not dispatch a duplicate Delete while pending: ${cell.name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const root = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
      `duplicate-delete-${cell.name}`,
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
    let wire: Awaited<ReturnType<typeof holdFirstDeleteRequest>> | null = null;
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
      audit.sourceSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/file-explorer-pane.tsx"),
      );
      audit.menuSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/file-actions-menu.tsx"),
      );
      audit.testSha256 = await sha256(__filename);
      workspace = await seedWorkspace({
        repoPrefix: "duplicate-delete-probe-",
        repo: { files: [{ path: FILE_NAME, content: FILE_BYTES }] },
      });
      const filePath = path.join(workspace.repoPath, FILE_NAME);
      wire = await holdFirstDeleteRequest(page, workspace.workspaceDirectory);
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

      step = "cancel-confirmation";
      const cancelledConfirmation = await confirmDeleteFromContext(page, false);
      expect(cancelledConfirmation).toContain(FILE_NAME);
      expect(wire.requests).toHaveLength(0);
      expect(await readFile(filePath, "utf8")).toBe(FILE_BYTES);
      await capture("cancelled-delete-no-request.png");

      step = "first-delete-held-before-daemon";
      const firstConfirmation = await confirmDeleteFromContext(page);
      expect(firstConfirmation).toContain(FILE_NAME);
      await expect.poll(() => routedWire.firstHeld(), { timeout: 15_000 }).not.toBeNull();
      expect(wire.requests).toHaveLength(1);
      expect(wire.requests[0]).toMatchObject({
        cwd: workspace.workspaceDirectory,
        path: FILE_NAME,
      });
      audit.firstRequestId = wire.requests[0]?.requestId;
      expect(await readFile(filePath, "utf8")).toBe(FILE_BYTES);
      await expect(entry).toBeVisible();
      await capture("first-request-held-row-present.png");

      step = "pending-menu-repeat-attempt";
      const pendingDelete = await openDeleteContext(page);
      await expect(pendingDelete).toHaveAttribute("data-menu-disabled", "true");
      await expect(pendingDelete.getByRole("progressbar")).toBeVisible();
      let unexpectedDialogs = 0;
      page.on("dialog", async (dialog) => {
        unexpectedDialogs += 1;
        await dialog.dismiss();
      });
      const pendingRect = await pendingDelete.boundingBox();
      if (!pendingRect) throw new Error("Pending Delete has no painted bounds");
      await page.mouse.click(
        pendingRect.x + pendingRect.width / 2,
        pendingRect.y + pendingRect.height / 2,
      );
      await pendingDelete.press("Enter");
      await page.waitForTimeout(250);
      audit.deleteRequestsBeforeRelease = wire.requests.map((request) => ({
        requestId: request.requestId,
        cwd: request.cwd,
        path: request.path,
      }));
      audit.responseCountBeforeRelease = wire.responses.length;
      audit.fileBytesBeforeRelease = await readFile(filePath, "utf8");
      audit.unexpectedConfirmationCount = unexpectedDialogs;
      await capture("pending-delete-repeat-blocked.png");
      expect(wire.responses).toHaveLength(0);
      expect(wire.requests).toHaveLength(1);
      expect(wire.unexpectedDeletes).toEqual([]);
      expect(unexpectedDialogs).toBe(0);
      expect(await readFile(filePath, "utf8")).toBe(FILE_BYTES);
      step = "original-request-completed";
      expect(wire.releaseFirstIfHeld()).toBe(true);
      await expect
        .poll(
          () =>
            routedWire.responses.find(
              (response) => response.payload.requestId === routedWire.requests[0]?.requestId,
            ),
          {
            timeout: 15_000,
          },
        )
        .toMatchObject({
          payload: {
            requestId: wire.requests[0]?.requestId,
            cwd: workspace.workspaceDirectory,
            path: FILE_NAME,
            success: true,
            error: null,
          },
        });
      await expect.poll(() => exists(filePath)).toBe(false);
      await expect(entry).toHaveCount(0);
      audit.confirmedResponse = {
        requestId: wire.responses[0]?.payload.requestId,
        success: wire.responses[0]?.payload.success,
      };
      await capture("original-delete-completed.png");
      behaviorCompleted = true;
    } finally {
      audit.step = step;
      const cleanupErrors: string[] = [];
      audit.requestCount = wire?.requests.length ?? 0;
      audit.responseCount = wire?.responses.length ?? 0;
      audit.unexpectedDeleteRequests = wire?.unexpectedDeletes ?? [];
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
        (wire?.unexpectedDeletes.length ?? 0) === 0 &&
        typeof audit.daemonLogSha256 === "string" &&
        cleanupErrors.length === 0;
      await writeFile(path.join(root, "audit.json"), JSON.stringify(audit, null, 2));
    }
    if (!audit.completed) throw new Error("Duplicate-delete probe lacks cleanup evidence");
  });
}
