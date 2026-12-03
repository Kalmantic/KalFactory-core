import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { connectSeedClient } from "../support/helpers/seed-client";
import { waitForNoProjectsInSidebar } from "../support/helpers/workspace-ui";

type NewWorkspaceClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type SeedClient = Awaited<ReturnType<typeof connectSeedClient>>;

interface CatalogResult {
  ok: boolean;
  message: string | null;
  templates: Array<{
    runnable: boolean;
    template: { id: string; target: string; origin: { kind: "builtin" | "user" } };
  }>;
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

function observeFactoryLaunchRequests(page: Page): string[] {
  const methods: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: string;
          message?: { type?: string; pluginId?: string; method?: string };
        };
        const message = envelope.type === "session" ? envelope.message : null;
        if (
          message?.type === "plugin.rpc.invoke.request" &&
          message.pluginId === FACTORY_PLUGIN_ID &&
          (message.method === "factory.intake.prepare" ||
            message.method === "factory.intake.build_now" ||
            message.method === "factory.start")
        ) {
          methods.push(message.method);
        }
      } catch {
        // Ignore non-JSON WebSocket frames.
      }
    });
  });
  return methods;
}

async function emptyChooserHitTest(locators: Locator[]): Promise<boolean[]> {
  return Promise.all(
    locators.map((locator) =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const paintedAtCenter = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return paintedAtCenter === element || element.contains(paintedAtCenter);
      }),
    ),
  );
}

async function capture(page: Page, root: string, file: string): Promise<string> {
  const absolute = path.join(root, file);
  await page.screenshot({ path: absolute, fullPage: true });
  return sha256(absolute);
}

async function finishAudit(args: {
  root: string;
  audit: Record<string, unknown>;
  client: NewWorkspaceClient | null;
  observer: SeedClient | null;
  previousPluginsEnabled: boolean;
  pluginInstallAttempted: boolean;
  behaviorCompleted: boolean;
}): Promise<void> {
  const { root, audit, client, observer, previousPluginsEnabled, pluginInstallAttempted } = args;
  const cleanupErrors = audit.cleanupErrors as string[];
  if (client && pluginInstallAttempted) {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => {
      cleanupErrors.push("plugin-remove-failed");
    });
  }
  if (client) {
    await client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled }).catch(() => {
      cleanupErrors.push("config-restore-failed");
    });
    audit.configRestored = await client
      .getDaemonConfig()
      .then((result) => (result.config.pluginsEnabled ?? false) === previousPluginsEnabled)
      .catch(() => false);
  }
  if (observer) {
    audit.publicAfterCleanup = await Promise.all([
      observer.listProjects().then((result) => result.projects.length),
      observer.fetchWorkspaces().then((result) => result.entries.length),
      observer.fetchAgents({ scope: "active" }).then((result) => result.entries.length),
    ]).catch(() => null);
  }
  await observer?.close().catch(() => {
    cleanupErrors.push("observer-close-failed");
  });
  await client?.close().catch(() => {
    cleanupErrors.push("client-close-failed");
  });
  if (process.env.E2E_OPENKALS_HOME) {
    const sourceLog = path.join(process.env.E2E_OPENKALS_HOME, "daemon.log");
    const retainedLog = path.join(root, "daemon.log");
    try {
      await copyFile(sourceLog, retainedLog);
      audit.daemonLogSha256 = await sha256(retainedLog);
    } catch {
      cleanupErrors.push("daemon-log-retention-failed");
    }
  } else {
    cleanupErrors.push("isolated-home-missing");
  }
  audit.behaviorCompleted = args.behaviorCompleted;
  audit.cleanupConfirmed =
    audit.configRestored === true &&
    JSON.stringify(audit.publicAfterCleanup) === JSON.stringify([0, 0, 0]) &&
    typeof audit.daemonLogSha256 === "string" &&
    cleanupErrors.length === 0;
  audit.completed = args.behaviorCompleted && audit.cleanupConfirmed;
  await writeFile(path.join(root, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
}

test("compact saved-workflow chooser remains painted after same-session Back and re-entry", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "saved-workflow-remount",
  );
  await mkdir(root, { recursive: true });
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const launchRequests = observeFactoryLaunchRequests(page);
  const audit: Record<string, unknown> = {
    schemaVersion: 1,
    boundary: "same-session real New Factory surface remount on an isolated clean-home daemon",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: hostRoot,
      encoding: "utf8",
    }).trim(),
    pluginRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: pluginRoot,
      encoding: "utf8",
    }).trim(),
    port: Number(getE2EDaemonPort()),
    home: process.env.E2E_OPENKALS_HOME ?? null,
    step: "setup",
    launchRequests,
    captures: [] as Array<{ file: string; sha256: string }>,
    behaviorCompleted: false,
    cleanupConfirmed: false,
    completed: false,
    cleanupErrors: [] as string[],
  };
  let client: NewWorkspaceClient | null = null;
  let observer: SeedClient | null = null;
  let previousPluginsEnabled = false;
  let pluginInstallAttempted = false;
  let behaviorCompleted = false;

  try {
    expect(audit.port).toBeGreaterThan(0);
    expect(audit.port).not.toBe(6767);
    const isolatedHome = process.env.E2E_OPENKALS_HOME?.trim() ?? "";
    expect(isolatedHome).not.toBe("");
    expect(path.isAbsolute(isolatedHome)).toBe(true);
    const templateHome = path.join(isolatedHome, "plugins", FACTORY_PLUGIN_ID, "templates");
    audit.templateHomeExistedBefore = await exists(templateHome);
    expect(audit.templateHomeExistedBefore).toBe(false);
    audit.sourceSha256 = {
      hostTest: await sha256(
        path.join(
          hostRoot,
          "packages/app/e2e/browser/software-factory-saved-workflow-remount.local.spec.ts",
        ),
      ),
      savedWorkflows: await sha256(path.join(pluginRoot, "src/factory-saved-workflows.client.tsx")),
      emptyCopy: await sha256(path.join(pluginRoot, "src/factory-saved-workflow-empty.shared.ts")),
    };
    client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    observer = await connectSeedClient({ projectOwnership: "host" });
    const originalConfig = await client.getDaemonConfig();
    previousPluginsEnabled = originalConfig.config.pluginsEnabled ?? false;
    audit.before = {
      projects: (await client.listProjects()).projects.length,
      workspaces: (await client.fetchWorkspaces()).entries.length,
      agents: (await observer.fetchAgents({ scope: "active" })).entries.length,
    };
    expect(audit.before).toEqual({ projects: 0, workspaces: 0, agents: 0 });
    await client.patchDaemonConfig({ pluginsEnabled: true });
    pluginInstallAttempted = true;
    await client.installDirectoryPlugin(pluginRoot);
    const catalog = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as CatalogResult;
    expect(catalog.ok, catalog.message ?? "factory.template.list failed").toBe(true);
    audit.catalog = {
      userCount: catalog.templates.filter((entry) => entry.template.origin.kind === "user").length,
      runnableBuiltinCount: catalog.templates.filter(
        (entry) =>
          entry.template.origin.kind === "builtin" &&
          entry.template.target === "new_workspace" &&
          entry.runnable,
      ).length,
    };
    expect(audit.catalog).toEqual({ userCount: 0, runnableBuiltinCount: 2 });

    await page.setViewportSize({ width: 1280, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript((key) => {
      localStorage.setItem(key, JSON.stringify({ theme: "auto", uiBaseFontSize: 21 }));
    }, "@openkals:app-settings");
    await gotoAppShell(page);
    await waitForNoProjectsInSidebar(page);
    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-factory").click();
    const newFactory = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await expect(newFactory).toBeVisible({ timeout: 30_000 });
    await newFactory.getByTestId("factory-template-browse").click();
    await page.getByRole("button", { name: "Advanced workflow editor" }).click();
    const firstEditor = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await expect(firstEditor.getByRole("button", { name: "Show templates" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await firstEditor.getByRole("button", { name: "Show templates" }).click();
    const firstEmpty = [
      firstEditor.getByText("No saved workflows", { exact: true }),
      firstEditor.getByText("Built-in workflows remain available.", { exact: true }),
      firstEditor.getByRole("button", { name: "Browse built-ins" }),
    ];
    for (const locator of firstEmpty) await expect(locator).toBeVisible();
    await expect
      .poll(() => emptyChooserHitTest(firstEmpty), { timeout: 7_000 })
      .toEqual([true, true, true]);
    audit.firstOpenHitTest = await emptyChooserHitTest(firstEmpty);
    const firstScreenshot = "first-open-compact-dark-21.png";
    (audit.captures as Array<{ file: string; sha256: string }>).push({
      file: firstScreenshot,
      sha256: await capture(page, root, firstScreenshot),
    });

    audit.step = "same-session-remount";
    const firstEditorHandle = await firstEditor.elementHandle();
    expect(firstEditorHandle).not.toBeNull();
    await firstEditor.getByRole("button", { name: "Back to New Factory" }).click();
    await expect
      .poll(() => firstEditorHandle!.evaluate((element) => element.isConnected), {
        timeout: 10_000,
      })
      .toBe(false);
    const returnedNewFactory = page.getByTestId("factory-new-default").filter({ visible: true });
    await expect(returnedNewFactory.getByTestId("factory-template-browse")).toBeVisible();
    await returnedNewFactory.getByTestId("factory-template-browse").click();
    await page.getByRole("button", { name: "Advanced workflow editor" }).click();
    const reenteredEditor = page
      .getByTestId("factory-new-default")
      .filter({ visible: true })
      .first();
    await expect(reenteredEditor.getByRole("button", { name: "Show templates" })).toBeVisible();
    const reenteredEmpty = [
      reenteredEditor.getByText("No saved workflows", { exact: true }),
      reenteredEditor.getByText("Built-in workflows remain available.", { exact: true }),
      reenteredEditor.getByRole("button", { name: "Browse built-ins" }),
    ];
    for (const locator of reenteredEmpty) await expect(locator).toBeVisible();
    await expect(reenteredEditor.getByRole("radio", { name: /^Use / })).toHaveCount(0);
    audit.reentryClickedTemplates = false;
    let settled = false;
    try {
      await expect
        .poll(() => emptyChooserHitTest(reenteredEmpty), { timeout: 7_000 })
        .toEqual([true, true, true]);
      settled = true;
    } catch {
      // Retain the final painted screenshot and hit-test before reporting RED.
    }
    const boxes = await Promise.all(reenteredEmpty.map((locator) => locator.boundingBox()));
    const viewport = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
    }));
    audit.reentryGeometry = { viewport, boxes };
    audit.reentryHitTestSettled = settled;
    audit.reentryHitTest = await emptyChooserHitTest(reenteredEmpty);
    const reenteredScreenshot = "reentered-open-compact-dark-21.png";
    (audit.captures as Array<{ file: string; sha256: string }>).push({
      file: reenteredScreenshot,
      sha256: await capture(page, root, reenteredScreenshot),
    });
    expect(viewport).toEqual({
      width: 390,
      height: 844,
      documentWidth: 390,
      documentClientWidth: 390,
    });
    expect(audit.reentryHitTest).toEqual([true, true, true]);
    await reenteredEmpty[2]!.click();
    await expect(
      reenteredEditor.getByRole("radio", { name: "Use Simple app template" }),
    ).toBeVisible();
    await expect(
      reenteredEditor.getByRole("radio", { name: "Use Software application template" }),
    ).toBeVisible();
    audit.after = {
      projects: (await client.listProjects()).projects.length,
      workspaces: (await client.fetchWorkspaces()).entries.length,
      agents: (await observer.fetchAgents({ scope: "active" })).entries.length,
    };
    expect(audit.after).toEqual({ projects: 0, workspaces: 0, agents: 0 });
    expect(launchRequests).toEqual([]);
    behaviorCompleted = true;
  } catch (error) {
    audit.failure = stripVTControlCharacters(
      error instanceof Error ? error.message.slice(0, 500) : String(error),
    );
    throw error;
  } finally {
    await finishAudit({
      root,
      audit,
      client,
      observer,
      previousPluginsEnabled,
      pluginInstallAttempted,
      behaviorCompleted,
    });
  }
});
