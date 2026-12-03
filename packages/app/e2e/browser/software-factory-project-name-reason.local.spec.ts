import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const NAME_REASON = "Name the project to continue.";
const GOAL_REASON = "Add a short goal so the Factory knows what to build.";
const INK_RGB = "rgb(20, 18, 13)";
const CELLS = [
  { theme: "light", width: 1280, height: 800, baseSize: 14 },
  { theme: "dark", width: 1280, height: 800, baseSize: 14 },
  { theme: "light", width: 390, height: 844, baseSize: 14 },
  { theme: "dark", width: 390, height: 844, baseSize: 14 },
  { theme: "light", width: 390, height: 844, baseSize: 21 },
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
        "packages/app/e2e/browser/software-factory-project-name-reason.local.spec.ts",
      ),
    ],
    ["plugin-template-builder", path.join(pluginRoot, "src/factory-template-builder.client.tsx")],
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

function observeIntakeRequests(page: Page): string[] {
  const requests: string[] = [];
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
          (message.method === "factory.intake.build_now" ||
            message.method === "factory.intake.prepare")
        ) {
          requests.push(String(message.method));
        }
      } catch {
        // Non-JSON WebSocket frames do not carry plugin RPC requests.
      }
    });
  });
  return requests;
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  return { name, bytes: bytes.byteLength, sha256: sha256(bytes) };
}

async function setAppearance(page: Page, cell: (typeof CELLS)[number]) {
  await page.setViewportSize({ width: cell.width, height: cell.height });
  await page.emulateMedia({ colorScheme: cell.theme });
  await page.evaluate(
    ({ key, baseSize }) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme: "auto", uiBaseFontSize: baseSize }),
      );
    },
    { key: APP_SETTINGS_KEY, baseSize: cell.baseSize },
  );
  await page.reload();
}

test("New Factory explains a blank project name without creating a Factory", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const seeded = await seedWorkspace({ repoPrefix: "factory-project-name-reason-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const originalConfig = await client.getDaemonConfig();
  const parentDirectory = testInfo.outputPath("disposable-project-parent");
  await mkdir(parentDirectory, { recursive: true });
  const intakeRequests = observeIntakeRequests(page);
  const audit = {
    schemaVersion: 1,
    boundary: "real New Factory plugin surface on isolated daemon",
    ...(await sourceBinding(hostRoot, pluginRoot)),
    isolatedDaemon: {
      port: Number(getE2EDaemonPort()),
      home: process.env.E2E_OPENKALS_HOME ?? null,
    },
    parentDirectory,
    workspacesBefore: null as number | null,
    workspacesAfter: null as number | null,
    projectsBefore: null as number | null,
    projectsAfter: null as number | null,
    directoryEntries: null as string[] | null,
    intakeRequests,
    captures: [] as Array<{
      cell: (typeof CELLS)[number];
      state: "initial" | "blank" | "goal-missing" | "ready";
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
    expect(audit.isolatedDaemon.port).toBeGreaterThan(0);
    expect(audit.isolatedDaemon.port).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    audit.workspacesBefore = (await client.fetchWorkspaces()).entries.length;
    audit.projectsBefore = (await client.listProjects()).projects.length;

    await gotoAppShell(page);
    await expect(page.getByTestId("sidebar-new")).toBeVisible();
    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-factory").click();
    await expect(page.getByTestId("factory-new-default")).toBeVisible({ timeout: 30_000 });

    for (const cell of CELLS) {
      await setAppearance(page, cell);
      const root = page.getByTestId("factory-new-default").filter({ visible: true }).first();
      await expect(root).toBeVisible({ timeout: 30_000 });
      await expect(root.getByText("What should we build?")).toBeVisible();
      const initialColors = await auditQuietFactoryColorBudget(page);
      audit.captures.push({
        cell,
        state: "initial",
        screenshot: await capture(
          page,
          testInfo,
          `project-name-initial-${cell.theme}-${cell.width}-${cell.baseSize}.png`,
        ),
        lemon: initialColors.lemon.map((region) => region.label),
        tangerine: initialColors.tangerine.map((region) => region.label),
      });
      expect(initialColors.lemon).toHaveLength(0);
      expect(initialColors.tangerine).toHaveLength(0);
      const projectName = root.getByRole("textbox", { name: "Project name" });
      const goal = root.getByRole("textbox", { name: "Factory goal" });
      const plan = root.getByTestId("factory-plan");
      const build = root.getByTestId("factory-just-build");
      const nameReason = root.getByTestId("factory-project-name-reason");
      const goalReason = root.getByTestId("factory-just-build-reason");
      const saveIn = root.getByRole("textbox", { name: "Save in" });
      if (!(await saveIn.isVisible())) {
        await root.getByRole("button", { name: "Change save location" }).click();
      }
      await saveIn.fill(parentDirectory);
      await goal.fill("Build a local status board");
      await projectName.fill("   ");
      await expect(plan).toBeDisabled();
      await expect(build).toBeDisabled();
      const blankColors = await auditQuietFactoryColorBudget(page);
      audit.captures.push({
        cell,
        state: "blank",
        screenshot: await capture(
          page,
          testInfo,
          `project-name-blank-${cell.theme}-${cell.width}-${cell.baseSize}.png`,
        ),
        lemon: blankColors.lemon.map((region) => region.label),
        tangerine: blankColors.tangerine.map((region) => region.label),
      });
      expect(blankColors.lemon).toHaveLength(0);
      expect(blankColors.tangerine).toHaveLength(0);
      expect(intakeRequests).toEqual([]);
      await expect(nameReason).toHaveText(NAME_REASON);
      await expect(nameReason).toBeVisible();
      await expect(goalReason).toHaveCount(0);
      const reasonId = await nameReason.getAttribute("id");
      expect(reasonId).toBeTruthy();
      await expect(plan).toHaveAttribute("aria-describedby", reasonId!);
      await expect(build).toHaveAttribute("aria-describedby", reasonId!);
      await expect(plan).toHaveAccessibleDescription(NAME_REASON);
      await expect(build).toHaveAccessibleDescription(NAME_REASON);
      await nameReason.scrollIntoViewIfNeeded();
      await expect(nameReason).toBeInViewport();
      const reasonBox = await nameReason.boundingBox();
      expect(reasonBox).not.toBeNull();
      expect(reasonBox!.x).toBeGreaterThanOrEqual(0);
      expect(reasonBox!.x + reasonBox!.width).toBeLessThanOrEqual(cell.width + 1);
      await plan.click({ force: true });
      await build.click({ force: true });
      expect(intakeRequests).toEqual([]);

      await projectName.fill("StatusBoard");
      await goal.fill("   ");
      await expect(plan).toBeEnabled();
      await expect(build).toBeDisabled();
      await expect(nameReason).toHaveCount(0);
      await expect(goalReason).toHaveText(GOAL_REASON);
      await expect(build).toHaveAccessibleDescription(GOAL_REASON);
      await plan.scrollIntoViewIfNeeded();
      const goalColors = await auditQuietFactoryColorBudget(page);
      audit.captures.push({
        cell,
        state: "goal-missing",
        screenshot: await capture(
          page,
          testInfo,
          `project-name-goal-missing-${cell.theme}-${cell.width}-${cell.baseSize}.png`,
        ),
        lemon: goalColors.lemon.map((region) => region.label),
        tangerine: goalColors.tangerine.map((region) => region.label),
      });
      expect(goalColors.lemon).toHaveLength(1);
      expect(goalColors.lemon[0]?.testId).toBe("factory-plan-accent");
      expect(goalColors.lemon[0]?.text).toBe(INK_RGB);
      expect(goalColors.tangerine).toHaveLength(0);

      await goal.fill("Build a local status board");
      await expect(plan).toBeEnabled();
      await expect(build).toBeEnabled();
      await expect(nameReason).toHaveCount(0);
      await expect(goalReason).toHaveCount(0);
      await plan.scrollIntoViewIfNeeded();
      const readyColors = await auditQuietFactoryColorBudget(page);
      audit.captures.push({
        cell,
        state: "ready",
        screenshot: await capture(
          page,
          testInfo,
          `project-name-ready-${cell.theme}-${cell.width}-${cell.baseSize}.png`,
        ),
        lemon: readyColors.lemon.map((region) => region.label),
        tangerine: readyColors.tangerine.map((region) => region.label),
      });
      expect(readyColors.lemon).toHaveLength(1);
      expect(readyColors.lemon[0]?.testId).toBe("factory-plan-accent");
      expect(readyColors.lemon[0]?.text).toBe(INK_RGB);
      expect(readyColors.tangerine).toHaveLength(0);
      if (cell.baseSize === 21) {
        await build.scrollIntoViewIfNeeded();
        await expect(build).toBeInViewport();
        await capture(page, testInfo, "project-name-actions-light-390-21.png");
      }

      await projectName.fill("");
      await expect(plan).toBeDisabled();
      await expect(build).toBeDisabled();
      await expect(nameReason).toHaveText(NAME_REASON);
      await expect(goalReason).toHaveCount(0);
      await expect(plan).toHaveAccessibleDescription(NAME_REASON);
      await expect(build).toHaveAccessibleDescription(NAME_REASON);
      expect(intakeRequests).toEqual([]);
      await expect(
        root.getByText("Local work only. No purchases, deployment, or publishing."),
      ).toBeVisible();
      await goal.fill("");
    }

    audit.workspacesAfter = (await client.fetchWorkspaces()).entries.length;
    audit.projectsAfter = (await client.listProjects()).projects.length;
    audit.directoryEntries = await readdir(parentDirectory);
    expect(audit.workspacesAfter).toBe(audit.workspacesBefore);
    expect(audit.projectsAfter).toBe(audit.projectsBefore);
    expect(audit.directoryEntries).toEqual([]);
    expect(intakeRequests).toEqual([]);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await capture(page, testInfo, "project-name-diagnostic.png");
    } catch {
      // Keep the original test failure if the page is no longer capturable.
    }
    throw error;
  } finally {
    audit.workspacesAfter = await client
      .fetchWorkspaces()
      .then((result) => result.entries.length)
      .catch(() => null);
    audit.projectsAfter = await client
      .listProjects()
      .then((result) => result.projects.length)
      .catch(() => null);
    audit.directoryEntries = await readdir(parentDirectory).catch(() => null);
    await client.removePlugin(FACTORY_PLUGIN_ID).catch((error) => {
      audit.cleanupErrors.push(`remove plugin: ${String(error)}`);
    });
    await client
      .patchDaemonConfig({ pluginsEnabled: originalConfig.config.pluginsEnabled ?? false })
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
    if (audit.isolatedDaemon.home) {
      try {
        await copyFile(
          path.join(audit.isolatedDaemon.home, "daemon.log"),
          testInfo.outputPath("isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    await writeFile(
      testInfo.outputPath("project-name-reason-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
