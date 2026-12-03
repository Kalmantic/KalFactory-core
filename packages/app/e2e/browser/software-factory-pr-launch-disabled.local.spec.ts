import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { addProjectFlowInput } from "../support/helpers/add-project-flow";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const BLANK_REASON = "Enter a change requirement to start.";
const INK_RGB = "rgb(20, 18, 13)";
const MODES = [
  { theme: "light", width: 1280, height: 800 },
  { theme: "dark", width: 1280, height: 800 },
  { theme: "light", width: 390, height: 844 },
  { theme: "dark", width: 390, height: 844 },
] as const;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function sourceBinding(hostRoot: string, pluginRoot: string) {
  const sources = [
    [
      "host-test",
      path.join(
        hostRoot,
        "packages/app/e2e/browser/software-factory-pr-launch-disabled.local.spec.ts",
      ),
    ],
    ["plugin-pr-launcher", path.join(pluginRoot, "src/factory-pr-launcher.client.tsx")],
    ["plugin-floor-kit", path.join(pluginRoot, "src/factory-floor-kit.client.tsx")],
  ] as const;
  return {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: hostRoot,
      encoding: "utf8",
    }).trim(),
    pluginRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: pluginRoot,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(sources.map(async ([name, file]) => [name, sha256(await readFile(file))])),
    ),
  };
}

function observeFactoryLaunchRequests(page: Page): () => number {
  let requests = 0;
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown; pluginId?: unknown; method?: unknown };
          pluginId?: unknown;
          method?: unknown;
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        if (
          message?.type === "plugin.rpc.invoke.request" &&
          message.pluginId === FACTORY_PLUGIN_ID &&
          message.method === "factory.launch"
        ) {
          requests += 1;
        }
      } catch {
        return;
      }
    });
  });
  return () => requests;
}

async function setAppearance(page: Page, mode: (typeof MODES)[number]) {
  await page.setViewportSize({ width: mode.width, height: mode.height });
  await page.emulateMedia({ colorScheme: mode.theme });
  await page.evaluate((key) => {
    const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    localStorage.setItem(key, JSON.stringify({ ...current, theme: "auto" }));
  }, APP_SETTINGS_KEY);
  await page.reload();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return { name, bytes: bytes.byteLength, sha256: sha256(bytes) };
}

test("New PR explains a blank requirement without launching Factory", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const seeded = await seedWorkspace({ repoPrefix: "factory-pr-disabled-start-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const plainFolder = testInfo.outputPath("plain-non-git-folder");
  await mkdir(plainFolder, { recursive: true });
  const launchRequests = observeFactoryLaunchRequests(page);
  const audit = {
    schemaVersion: 1,
    boundary: "real New PR plugin surface on isolated daemon, non-Git folder",
    ...(await sourceBinding(hostRoot, pluginRoot)),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    plainFolder,
    openedProject: null as null | { projectId: string; projectKind: string },
    workspacesBefore: null as number | null,
    workspacesAfter: null as number | null,
    factoryLaunchRequests: 0,
    captures: [] as Array<{
      mode: (typeof MODES)[number];
      state: "blank" | "ready";
      screenshot: Awaited<ReturnType<typeof capture>>;
      lemon: string[];
      tangerine: string[];
    }>,
    completed: false,
    failure: null as string | null,
    cleanupAttemptCompleted: false,
    cleanupErrors: [] as string[],
    daemonLogCopyError: null as string | null,
  };

  try {
    expect(audit.daemonPort).toBeGreaterThan(0);
    expect(audit.daemonPort).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.getByTestId("sidebar-new").click();
    await expect(page.getByTestId("plugin-sidebar-software-factory-pr")).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId("plugin-sidebar-software-factory-pr").click();
    await expect(page.getByTestId("factory-pr-launcher")).toBeVisible({ timeout: 30_000 });
    audit.workspacesBefore = (await client.fetchWorkspaces()).entries.length;

    for (const mode of MODES) {
      await setAppearance(page, mode);
      const launcher = page.getByTestId("factory-pr-launcher").filter({ visible: true });
      await expect(launcher).toBeVisible({ timeout: 30_000 });
      await launcher.getByTestId("pr-open-folder").click();
      const picker = addProjectFlowInput(page);
      await expect(picker).toBeVisible({ timeout: 30_000 });
      await picker.fill(plainFolder);
      await page.keyboard.press("Enter");

      const requirement = launcher.getByRole("textbox", { name: "Change requirement" });
      await expect(requirement).toBeVisible({ timeout: 60_000 });
      const projects = (await client.listProjects()).projects;
      const opened = projects.find((project) => project.projectRootPath === plainFolder);
      expect(opened).toBeDefined();
      expect(opened?.projectKind).not.toBe("git");
      audit.openedProject = { projectId: opened!.projectId, projectKind: opened!.projectKind };

      const start = launcher.getByTestId("pr-start-runs");
      await expect(start).toBeDisabled();
      const blankColors = await auditQuietFactoryColorBudget(page);
      const blankScreenshot = await capture(
        page,
        testInfo,
        `pr-start-blank-${mode.theme}-${mode.width}.png`,
      );
      audit.captures.push({
        mode,
        state: "blank",
        screenshot: blankScreenshot,
        lemon: blankColors.lemon.map((region) => region.label),
        tangerine: blankColors.tangerine.map((region) => region.label),
      });
      expect(blankColors.lemon).toHaveLength(0);
      expect(blankColors.tangerine).toHaveLength(0);
      const reason = launcher.getByTestId("pr-start-instructions-reason");
      await expect(reason).toHaveText(BLANK_REASON);
      await expect(start).toHaveAccessibleName(`Start Maker and Checker — ${BLANK_REASON}`);
      const startBox = await start.boundingBox();
      const reasonBox = await reason.boundingBox();
      expect(startBox).not.toBeNull();
      expect(reasonBox).not.toBeNull();
      expect(reasonBox!.y).toBeGreaterThanOrEqual(startBox!.y + startBox!.height - 1);

      await requirement.fill("   ");
      await expect(start).toBeDisabled();
      await expect(reason).toHaveText(BLANK_REASON);
      await start.click({ force: true });
      expect(launchRequests()).toBe(0);

      await requirement.fill("Add GET /health");
      await expect(start).toBeEnabled();
      await expect(reason).toHaveCount(0);
      await expect(start).toHaveAccessibleName("Start Maker and Checker");
      const readyColors = await auditQuietFactoryColorBudget(page);
      const readyScreenshot = await capture(
        page,
        testInfo,
        `pr-start-ready-${mode.theme}-${mode.width}.png`,
      );
      audit.captures.push({
        mode,
        state: "ready",
        screenshot: readyScreenshot,
        lemon: readyColors.lemon.map((region) => region.label),
        tangerine: readyColors.tangerine.map((region) => region.label),
      });
      expect(readyColors.lemon).toHaveLength(1);
      expect(readyColors.lemon[0]?.label).toContain("Start Maker and Checker");
      expect(readyColors.lemon[0]?.text).toBe(INK_RGB);
      expect(readyColors.tangerine).toHaveLength(0);

      await requirement.fill("");
      await expect(start).toBeDisabled();
      await expect(reason).toHaveText(BLANK_REASON);
      await expect(start).toHaveAccessibleName(`Start Maker and Checker — ${BLANK_REASON}`);
      expect(launchRequests()).toBe(0);
    }

    audit.workspacesAfter = (await client.fetchWorkspaces()).entries.length;
    expect(audit.workspacesAfter).toBe(audit.workspacesBefore);
    audit.factoryLaunchRequests = launchRequests();
    expect(audit.factoryLaunchRequests).toBe(0);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await capture(page, testInfo, "pr-start-diagnostic.png");
    } catch {
      // Preserve the actual test failure when the page cannot be captured.
    }
    throw error;
  } finally {
    audit.factoryLaunchRequests = launchRequests();
    if (audit.openedProject) {
      await client.removeProject(audit.openedProject.projectId).catch((error) => {
        audit.cleanupErrors.push(`remove project: ${String(error)}`);
      });
    }
    await client.removePlugin(FACTORY_PLUGIN_ID).catch((error) => {
      audit.cleanupErrors.push(`remove plugin: ${String(error)}`);
    });
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch((error) => {
        audit.cleanupErrors.push(`restore config: ${String(error)}`);
      });
    await client.close().catch((error) => {
      audit.cleanupErrors.push(`close client: ${String(error)}`);
    });
    await seeded.cleanup().catch((error) => {
      audit.cleanupErrors.push(`seed cleanup: ${String(error)}`);
    });
    audit.cleanupAttemptCompleted = true;
    if (audit.daemonHome) {
      try {
        await copyFile(
          path.join(audit.daemonHome, "daemon.log"),
          testInfo.outputPath("isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    await writeFile(
      testInfo.outputPath("pr-start-disabled-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
