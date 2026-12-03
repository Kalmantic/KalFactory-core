import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";

const SOURCE = "source.txt";
const COLLISION = "collision.txt";
const RECOVERED = "recovered.txt";
const SOURCE_BYTES = "source fixture bytes\n";
const COLLISION_BYTES = "collision fixture bytes\n";
const RESPONSE = "fs.entry.rename.response";
const REQUEST = "fs.entry.rename.request";

interface RenameRequest {
  type: string;
  requestId: string;
  cwd: string;
  path: string;
  name: string;
}
interface RenameResponse {
  type: string;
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

async function observeRenameWire(page: Page) {
  const requests: RenameRequest[] = [];
  const responses: RenameResponse[] = [];
  let holdNext = false;
  let held: {
    browser: { send: (message: string) => void };
    message: string;
    response: RenameResponse;
  } | null = null;
  let createRequestCount = 0;
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: RenameRequest };
        if (wire.message?.type === REQUEST) requests.push(wire.message);
        if (wire.message?.type === "fs.entry.create.request") createRequestCount++;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const wire = JSON.parse(message) as { message?: RenameResponse };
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
    createRequestCount: () => createRequestCount,
    holdNext: () => {
      if (held) throw new Error("A rename response is already held");
      holdNext = true;
    },
    heldResponse: () => held?.response ?? null,
    release: () => {
      if (!held) throw new Error("No real rename response is held");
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
  { name: "light-wide", theme: "light", width: 1280, highText: false, outcome: "retry" },
  { name: "dark-compact-high-text", theme: "dark", width: 390, highText: true, outcome: "retry" },
  { name: "light-wide-cancel", theme: "light", width: 1280, highText: false, outcome: "cancel" },
] as const) {
  // The live RPC, rendered editor, on-disk bytes, and cleanup form one correlated scenario.
  // eslint-disable-next-line complexity
  test(`Files rename confirmed refusal retains same draft and supports ${cell.outcome}: ${cell.name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const root = path.join(
      process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
      `rename-refusal-${cell.name}`,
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
      repoPrefix: "file-rename-refusal-",
      repo: {
        files: [
          { path: SOURCE, content: SOURCE_BYTES },
          { path: COLLISION, content: COLLISION_BYTES },
        ],
      },
    });
    const wire = await observeRenameWire(page);
    const sourcePath = path.join(workspace.repoPath, SOURCE);
    const collisionPath = path.join(workspace.repoPath, COLLISION);
    const recoveredPath = path.join(workspace.repoPath, RECOVERED);
    let step = "setup";
    let cleanupReturned = false;
    let behaviorCompleted = false;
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
      const tree = page.getByTestId("file-explorer-tree-scroll");
      step = "create-cancel-regression";
      const createBefore = wire.createRequestCount();
      const input = page.getByTestId("file-explorer-name-input");
      await page.getByTestId("files-new-file").click();
      await expect(input).toBeVisible();
      await input.fill("cancelled.txt");
      await input.press("Escape");
      await expect(input).toHaveCount(0);
      expect(wire.createRequestCount()).toBe(createBefore);
      expect(await exists(path.join(workspace.repoPath, "cancelled.txt"))).toBe(false);

      await tree.getByText(SOURCE, { exact: true }).first().click({ button: "right" });
      await page.getByText("Rename", { exact: true }).filter({ visible: true }).last().click();
      await expect(input).toBeVisible();
      wire.holdNext();
      step = "first-collision-pending";
      await input.fill(COLLISION);
      await input.press("Enter");
      await expect.poll(() => wire.heldResponse(), { timeout: 15_000 }).not.toBeNull();
      const held = wire.heldResponse();
      expect(held?.payload).toMatchObject({
        cwd: workspace.workspaceDirectory,
        path: SOURCE,
        success: false,
        error: '"collision.txt" already exists',
      });
      expect(wire.requests).toHaveLength(1);
      expect(wire.requests[0]).toMatchObject({
        cwd: workspace.workspaceDirectory,
        path: SOURCE,
        name: COLLISION,
        requestId: held?.payload.requestId,
      });
      audit.refusal = {
        requestId: held?.payload.requestId,
        success: held?.payload.success,
        errorPresent: Boolean(held?.payload.error),
      };
      await capture("pending-response.png");
      await expect(input).toBeVisible();
      await expect(input).toHaveValue(COLLISION);
      await expect(page.getByTestId("file-explorer-rename-pending")).toBeVisible();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.waitForTimeout(200);
      expect(wire.requests).toHaveLength(1);
      wire.release();

      step = "confirmed-refusal";
      await expect(page.getByTestId("file-explorer-rename-error")).toBeVisible();
      await expect(page.getByTestId("file-explorer-rename-error")).toHaveText(held!.payload.error!);
      await expect(input).toHaveValue(COLLISION);
      await expect(input).toHaveAttribute("aria-label", "File name");
      const errorId = await page.getByTestId("file-explorer-rename-error").getAttribute("id");
      expect(errorId).toBeTruthy();
      await expect(input).toHaveAttribute("aria-describedby", errorId!);
      const inputRect = await input.boundingBox();
      const errorRect = await page.getByTestId("file-explorer-rename-error").boundingBox();
      if (!inputRect || !errorRect)
        throw new Error("Rename field or error has no browser geometry");
      const viewportWidth = cell.width;
      expect(inputRect.x).toBeGreaterThanOrEqual(0);
      expect(errorRect.x).toBeGreaterThanOrEqual(inputRect.x - 1);
      expect(errorRect.x + errorRect.width).toBeLessThanOrEqual(viewportWidth + 1);
      expect(errorRect.y).toBeGreaterThanOrEqual(inputRect.y + inputRect.height - 1);
      audit.refusalGeometry = { inputRect, errorRect };
      expect(wire.requests).toHaveLength(1);
      expect(await readFile(sourcePath, "utf8")).toBe(SOURCE_BYTES);
      expect(await readFile(collisionPath, "utf8")).toBe(COLLISION_BYTES);
      await capture("confirmed-refusal.png");
      await input.press("Tab");
      await page.waitForTimeout(200);
      expect(wire.requests).toHaveLength(1);

      if (cell.outcome === "cancel") {
        step = "escape-after-refusal";
        await input.press("Escape");
        await expect(input).toHaveCount(0);
        await expect(tree.getByText(SOURCE, { exact: true }).first()).toBeVisible();
        expect(wire.requests).toHaveLength(1);
        expect(await readFile(sourcePath, "utf8")).toBe(SOURCE_BYTES);
        expect(await readFile(collisionPath, "utf8")).toBe(COLLISION_BYTES);
        await capture("escape-cancelled.png");
        step = "same-path-reopen";
        await tree.getByText(SOURCE, { exact: true }).first().click({ button: "right" });
        await page.getByText("Rename", { exact: true }).filter({ visible: true }).last().click();
        await expect(input).toBeVisible();
        await expect(input).toHaveValue(SOURCE);
        await expect(page.getByTestId("file-explorer-rename-error")).toHaveCount(0);
        expect(wire.requests).toHaveLength(1);
        await capture("reopened-same-path.png");
        await input.press("Escape");
        await expect(input).toHaveCount(0);
      } else {
        step = "corrected-retry";
        await input.fill(RECOVERED);
        await input.press("Enter");
        await expect.poll(() => wire.requests.length).toBe(2);
        await expect.poll(() => wire.responses.length).toBe(2);
        expect(wire.requests[1]).toMatchObject({ path: SOURCE, name: RECOVERED });
        expect(wire.responses[1]?.payload).toMatchObject({
          requestId: wire.requests[1]?.requestId,
          success: true,
        });
        await expect(input).toHaveCount(0);
        expect(await exists(sourcePath)).toBe(false);
        expect(await readFile(recoveredPath, "utf8")).toBe(SOURCE_BYTES);
        expect(await readFile(collisionPath, "utf8")).toBe(COLLISION_BYTES);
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
      throw new Error("Rename behavior passed but retained cleanup evidence is incomplete");
    }
  });
}
