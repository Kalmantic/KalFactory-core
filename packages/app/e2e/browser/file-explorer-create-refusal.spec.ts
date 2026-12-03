import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { openFileExplorer, expectFileTabOpen } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";

const FILE_COLLISION = "collision.txt";
const FOLDER_COLLISION = "collision-dir";
const FILE_RECOVERED = "recovered.txt";
const FOLDER_RECOVERED = "recovered-dir";
const FILE_BYTES = "existing file bytes\n";
const NESTED_BYTES = "existing nested bytes\n";
const REQUEST = "fs.entry.create.request";
const RESPONSE = "fs.entry.create.response";

interface CreateRequest {
  type: string;
  requestId: string;
  cwd: string;
  parentPath: string;
  name: string;
  kind: "file" | "directory";
}

interface CreateResponse {
  type: string;
  payload: {
    requestId: string;
    cwd: string;
    parentPath: string;
    path: string | null;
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

async function observeCreateWire(page: Page) {
  const requests: CreateRequest[] = [];
  const responses: CreateResponse[] = [];
  let holdNext = false;
  let held: {
    browser: { send: (message: string) => void };
    message: string;
    response: CreateResponse;
  } | null = null;
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: CreateRequest };
        if (wire.message?.type === REQUEST) requests.push(wire.message);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: CreateResponse };
        if (wire.message?.type === RESPONSE) {
          responses.push(wire.message);
          if (holdNext) {
            holdNext = false;
            held = { browser, message, response: wire.message };
            return;
          }
        }
      }
      browser.send(message);
    });
  });
  return {
    requests,
    responses,
    holdNext: () => {
      if (held) throw new Error("A create response is already held");
      holdNext = true;
    },
    heldResponse: () => held?.response ?? null,
    release: () => {
      if (!held) throw new Error("No real create response is held");
      held.browser.send(held.message);
      held = null;
    },
    releaseIfHeld: () => {
      if (held) {
        held.browser.send(held.message);
        held = null;
      }
    },
  };
}

for (const cell of [
  {
    name: "file-light-wide",
    theme: "light",
    width: 1280,
    highText: false,
    kind: "file",
    collision: FILE_COLLISION,
    recovered: FILE_RECOVERED,
    outcome: "retry",
  },
  {
    name: "folder-dark-compact-high-text",
    theme: "dark",
    width: 390,
    highText: true,
    kind: "directory",
    collision: FOLDER_COLLISION,
    recovered: FOLDER_RECOVERED,
    outcome: "retry",
  },
  {
    name: "file-light-wide-cancel",
    theme: "light",
    width: 1280,
    highText: false,
    kind: "file",
    collision: FILE_COLLISION,
    recovered: FILE_RECOVERED,
    outcome: "cancel",
  },
] as const) {
  // One real correlated refusal, retained draft, and scoped cleanup form the browser contract.
  // eslint-disable-next-line complexity
  test(`Files create ${cell.kind} confirmed refusal preserves draft and supports ${cell.outcome}: ${cell.name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const root = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
      `create-refusal-${cell.name}`,
    );
    await mkdir(root, { recursive: true });
    const audit: Record<string, unknown> = {
      cell,
      head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      port: getE2EDaemonPort(),
      completed: false,
      screenshots: [] as Array<{ file: string; sha256: string }>,
    };
    const workspace = await seedWorkspace({
      repoPrefix: "file-create-refusal-",
      repo: {
        files: [
          { path: FILE_COLLISION, content: FILE_BYTES },
          { path: `${FOLDER_COLLISION}/keep.txt`, content: NESTED_BYTES },
        ],
      },
    });
    const wire = await observeCreateWire(page);
    const fileCollisionPath = path.join(workspace.repoPath, FILE_COLLISION);
    const folderCollisionPath = path.join(workspace.repoPath, FOLDER_COLLISION);
    const nestedPath = path.join(folderCollisionPath, "keep.txt");
    const recoveredPath = path.join(workspace.repoPath, cell.recovered);
    let step = "setup";
    let behaviorCompleted = false;
    let cleanupReturned = false;
    const capture = async (file: string) => {
      const absolute = path.join(root, file);
      await page.screenshot({ path: absolute });
      (audit.screenshots as Array<{ file: string; sha256: string }>).push({
        file,
        sha256: await sha256(absolute),
      });
    };
    await page.addInitScript(
      ({ theme, highText }) => {
        localStorage.setItem(
          "@openkals:app-settings",
          JSON.stringify({ theme, ...(highText ? { uiBaseFontSize: 21 } : {}) }),
        );
      },
      { theme: cell.theme, highText: cell.highText },
    );
    try {
      expect(Number(getE2EDaemonPort())).not.toBe(6767);
      audit.sourceSha256 = await sha256(
        path.resolve(__dirname, "../../src/components/file-explorer-pane.tsx"),
      );
      audit.testSha256 = await sha256(__filename);
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);
      if (cell.width === 390) await page.setViewportSize({ width: 390, height: 844 });
      const trigger = page.getByTestId(
        cell.kind === "file" ? "files-new-file" : "files-new-folder",
      );
      const input = page.getByTestId("file-explorer-name-input");
      const expectedInputLabel = cell.kind === "file" ? "File name" : "Folder name";
      step = "real-collision-pending";
      await expect(trigger).toBeVisible();
      await trigger.click();
      await expect(input).toBeVisible();
      await expect(input).toHaveAttribute("aria-label", expectedInputLabel);
      wire.holdNext();
      await input.fill(cell.collision);
      await input.press("Enter");
      await expect.poll(() => wire.heldResponse(), { timeout: 15_000 }).not.toBeNull();
      const held = wire.heldResponse();
      expect(held?.payload).toEqual({
        requestId: wire.requests[0]?.requestId,
        cwd: workspace.workspaceDirectory,
        parentPath: ".",
        path: null,
        success: false,
        error: `"${cell.collision}" already exists`,
      });
      expect(wire.requests).toHaveLength(1);
      expect(wire.requests[0]).toMatchObject({
        cwd: workspace.workspaceDirectory,
        parentPath: ".",
        name: cell.collision,
        kind: cell.kind,
        requestId: held?.payload.requestId,
      });
      audit.refusal = {
        requestId: held?.payload.requestId,
        success: held?.payload.success,
        errorPresent: Boolean(held?.payload.error),
      };
      await capture("pending-response.png");
      await expect(input).toBeVisible();
      await expect(input).toHaveValue(cell.collision);
      await expect(input).not.toBeEditable();
      await expect(page.getByTestId("file-explorer-create-pending")).toBeVisible();
      await expect(page.getByTestId("files-new-file")).toHaveCount(0);
      await expect(page.getByTestId("files-new-folder")).toHaveCount(0);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.waitForTimeout(200);
      expect(wire.requests).toHaveLength(1);
      wire.release();

      step = "confirmed-refusal";
      const error = page.getByTestId("file-explorer-create-error");
      await expect(error).toBeVisible();
      await expect(error).toHaveText(held!.payload.error!);
      await expect(input).toHaveValue(cell.collision);
      await expect(input).toHaveAttribute("aria-label", expectedInputLabel);
      const errorId = await error.getAttribute("id");
      expect(errorId).toBeTruthy();
      await expect(input).toHaveAttribute("aria-describedby", errorId!);
      const inputRect = await input.boundingBox();
      const errorRect = await error.boundingBox();
      if (!inputRect || !errorRect) throw new Error("Create field or error has no geometry");
      expect(inputRect.x).toBeGreaterThanOrEqual(0);
      expect(errorRect.x).toBeGreaterThanOrEqual(inputRect.x - 1);
      expect(errorRect.x + errorRect.width).toBeLessThanOrEqual(cell.width + 1);
      expect(errorRect.y).toBeGreaterThanOrEqual(inputRect.y + inputRect.height - 1);
      audit.refusalGeometry = { inputRect, errorRect };
      expect(await readFile(fileCollisionPath, "utf8")).toBe(FILE_BYTES);
      expect(await readFile(nestedPath, "utf8")).toBe(NESTED_BYTES);
      expect(wire.requests).toHaveLength(1);
      await capture("confirmed-refusal.png");
      await input.press("Enter");
      await input.press("Tab");
      await page.waitForTimeout(200);
      expect(wire.requests).toHaveLength(1);

      if (cell.outcome === "cancel") {
        step = "escape-after-refusal";
        await input.press("Escape");
        await expect(input).toHaveCount(0);
        expect(wire.requests).toHaveLength(1);
        await capture("escape-cancelled.png");
        step = "reopen-fresh";
        await trigger.click();
        await expect(input).toBeVisible();
        await expect(input).toHaveValue("");
        await expect(error).toHaveCount(0);
        await capture("reopened-fresh.png");
        await input.press("Escape");
        await expect(input).toHaveCount(0);
      } else {
        step = "corrected-retry";
        await input.fill(cell.recovered);
        await input.press("Tab");
        await page.waitForTimeout(200);
        await expect(input).toBeVisible();
        await expect(input).toHaveValue(cell.recovered);
        expect(wire.requests).toHaveLength(1);
        await input.press("Enter");
        await expect.poll(() => wire.requests.length).toBe(2);
        await expect.poll(() => wire.responses.length).toBe(2);
        expect(wire.requests[1]).toMatchObject({
          parentPath: ".",
          kind: cell.kind,
          name: cell.recovered,
        });
        expect(wire.responses[1]?.payload).toMatchObject({
          requestId: wire.requests[1]?.requestId,
          success: true,
          path: cell.recovered,
        });
        await expect(input).toHaveCount(0);
        expect(await exists(recoveredPath)).toBe(true);
        if (cell.kind === "file") {
          expect(await readFile(recoveredPath, "utf8")).toBe("");
          await expectFileTabOpen(page, cell.recovered);
        } else {
          expect((await stat(recoveredPath)).isDirectory()).toBe(true);
        }
        expect(await readFile(fileCollisionPath, "utf8")).toBe(FILE_BYTES);
        expect(await readFile(nestedPath, "utf8")).toBe(NESTED_BYTES);
        await capture("retry-succeeded.png");
      }
      behaviorCompleted = true;
    } finally {
      audit.step = step;
      audit.requestCount = wire.requests.length;
      audit.responseCount = wire.responses.length;
      wire.releaseIfHeld();
      try {
        await workspace.cleanup();
        cleanupReturned = true;
      } catch {
        cleanupReturned = false;
      }
      audit.workspaceCleanupReturned = cleanupReturned;
      audit.repoPathPresent = await exists(workspace.repoPath).catch(() => null);
      const observer = await connectSeedClient().catch(() => null);
      if (observer) {
        try {
          audit.projectPresent = (await observer.listProjects()).projects.some(
            (project) => project.projectId === workspace.projectId,
          );
          audit.workspacePresent = (await observer.fetchWorkspaces()).entries.some(
            (entry) => entry.id === workspace.workspaceId,
          );
        } catch {
          audit.publicCleanupCheckFailed = true;
        } finally {
          await observer.close().catch(() => undefined);
        }
      }
      const daemonLog = path.join(process.env.E2E_OPENKALS_HOME || "", "daemon.log");
      if (process.env.E2E_OPENKALS_HOME && (await exists(daemonLog))) {
        await copyFile(daemonLog, path.join(root, "daemon.log"));
        audit.daemonLogSha256 = await sha256(path.join(root, "daemon.log"));
      }
      audit.behaviorCompleted = behaviorCompleted;
      audit.completed =
        behaviorCompleted &&
        cleanupReturned &&
        audit.repoPathPresent === false &&
        audit.projectPresent === false &&
        audit.workspacePresent === false &&
        typeof audit.daemonLogSha256 === "string";
      await writeFile(path.join(root, "audit.json"), JSON.stringify(audit, null, 2));
    }
    if (behaviorCompleted && !audit.completed) {
      throw new Error("Create behavior passed but retained cleanup evidence is incomplete");
    }
  });
}
