import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { connectSeedClient } from "../support/helpers/seed-client";
import { waitForNoProjectsInSidebar } from "../support/helpers/workspace-ui";

interface CatalogEntry {
  runnable: boolean;
  template: {
    id: string;
    name: string;
    target: string;
    origin: { kind: "builtin" | "user" };
    revision: number;
    stations: Array<{ name: string }>;
  };
}

interface CatalogResult {
  ok: boolean;
  message: string | null;
  templates: CatalogEntry[];
}

type NewWorkspaceClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type SeedClient = Awaited<ReturnType<typeof connectSeedClient>>;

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

function observeLaunchRequests(page: Page): string[] {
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
        // A non-JSON frame is not a Factory launch RPC.
      }
    });
  });
  return methods;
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

test("New Factory explains a clean saved-workflow catalog before browsing built-ins", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "saved-workflow-clean-home",
  );
  await mkdir(root, { recursive: true });
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const projectParent = path.join(root, "unused-project-parent");
  const launchRequests = observeLaunchRequests(page);
  const audit: Record<string, unknown> = {
    schemaVersion: 1,
    boundary: "real New Factory plugin and public template catalog on an isolated daemon",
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
  const capture = async (file: string) => {
    const absolute = path.join(root, file);
    await page.screenshot({ path: absolute, fullPage: true });
    (audit.captures as Array<{ file: string; sha256: string }>).push({
      file,
      sha256: await sha256(absolute),
    });
  };

  try {
    expect(audit.port).toBeGreaterThan(0);
    expect(audit.port).not.toBe(6767);
    const isolatedHome = process.env.E2E_OPENKALS_HOME?.trim() ?? "";
    expect(isolatedHome).not.toBe("");
    expect(path.isAbsolute(isolatedHome)).toBe(true);
    const sourceFiles = {
      hostTest: path.join(
        hostRoot,
        "packages/app/e2e/browser/software-factory-saved-workflow-empty.local.spec.ts",
      ),
      newFactory: path.join(pluginRoot, "src/factory-template-builder.client.tsx"),
      savedWorkflows: path.join(pluginRoot, "src/factory-saved-workflows.client.tsx"),
      emptyCopy: path.join(pluginRoot, "src/factory-saved-workflow-empty.shared.ts"),
      templateStore: path.join(pluginRoot, "src/templates/store.server.ts"),
    };
    audit.sourceSha256 = Object.fromEntries(
      await Promise.all(
        Object.entries(sourceFiles).map(async ([name, file]) => [name, await sha256(file)]),
      ),
    );
    const templateHome = path.join(isolatedHome, "plugins", FACTORY_PLUGIN_ID, "templates");
    audit.templateHomeExistedBefore = await exists(templateHome);
    expect(audit.templateHomeExistedBefore).toBe(false);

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

    audit.step = "public-catalog";
    const result = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as CatalogResult;
    expect(result.ok, result.message ?? "factory.template.list failed").toBe(true);
    const users = result.templates.filter((entry) => entry.template.origin.kind === "user");
    const runnableBuiltins = result.templates.filter(
      (entry) =>
        entry.template.origin.kind === "builtin" &&
        entry.template.target === "new_workspace" &&
        entry.runnable,
    );
    audit.catalog = {
      userCount: users.length,
      runnableBuiltinIds: runnableBuiltins.map((entry) => entry.template.id),
      totalCount: result.templates.length,
    };
    expect(users).toHaveLength(0);
    expect(runnableBuiltins.length).toBeGreaterThan(0);
    expect(runnableBuiltins.some((entry) => entry.template.name === "Software application")).toBe(
      true,
    );

    await mkdir(projectParent, { recursive: true });
    await gotoAppShell(page);
    await waitForNoProjectsInSidebar(page);
    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-factory").click();
    const newFactory = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await expect(newFactory).toBeVisible({ timeout: 30_000 });
    await newFactory.getByRole("textbox", { name: "Project name" }).fill("CatalogPreview");
    await newFactory.getByRole("textbox", { name: "Save in" }).fill(projectParent);
    await newFactory
      .getByRole("textbox", { name: "Factory goal" })
      .fill("Build a local status board");
    await newFactory.getByTestId("factory-template-browse").click();
    await page.getByRole("button", { name: "Advanced workflow editor" }).click();
    await expect(page.getByText("Saved workflows", { exact: true }).first()).toBeVisible();
    const editor = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await expect(editor.getByRole("button", { name: "Show templates" })).toBeVisible();

    audit.step = "templates-opened";
    await editor.getByRole("button", { name: "Show templates" }).click();
    const templatesHeading = editor.getByText("Templates for this project", { exact: true });
    await expect(templatesHeading).toBeVisible();
    await templatesHeading.scrollIntoViewIfNeeded();
    await capture("templates-before-browse.png");
    // On the old plugin, built-ins are already rendered as saved choices: this must fail RED.
    await expect(editor.getByText("No saved workflows", { exact: true })).toBeVisible();
    await expect(
      editor.getByText("Built-in workflows remain available.", { exact: true }),
    ).toBeVisible();
    await expect(editor.getByRole("button", { name: "Browse built-ins" })).toBeVisible();
    await expect(editor.getByRole("radio", { name: /^Use / })).toHaveCount(0);

    audit.step = "builtins-browsed";
    await editor.getByRole("button", { name: "Browse built-ins" }).click();
    const softwareApplication = editor.getByRole("radio", {
      name: "Use Software application template",
    });
    await expect(softwareApplication).toBeVisible();
    await expect(softwareApplication).toBeEnabled();
    await capture("builtins-after-browse.png");
    await softwareApplication.click();
    await expect(editor.getByText(/Product discovery.*Handoff/).first()).toBeVisible();
    await expect(editor.getByTestId("factory-continue")).toBeEnabled();
    await capture("selected-builtin-before-continue.png");

    audit.step = "no-launch-before-continue";
    audit.after = {
      projects: (await client.listProjects()).projects.length,
      workspaces: (await client.fetchWorkspaces()).entries.length,
      agents: (await observer.fetchAgents({ scope: "active" })).entries.length,
      projectParentEntries: await readdir(projectParent),
    };
    expect(audit.after).toEqual({
      projects: 0,
      workspaces: 0,
      agents: 0,
      projectParentEntries: [],
    });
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

test("compact New Factory keeps the saved-workflow empty action reachable at high text scale", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "saved-workflow-compact-clean-home",
  );
  await mkdir(root, { recursive: true });
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const launchRequests = observeLaunchRequests(page);
  const audit: Record<string, unknown> = {
    schemaVersion: 1,
    boundary: "compact real New Factory plugin on an isolated clean-home daemon",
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
          "packages/app/e2e/browser/software-factory-saved-workflow-empty.local.spec.ts",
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
    const editor = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await expect(editor.getByRole("button", { name: "Show templates" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    audit.step = "compact-templates";
    await editor.getByRole("button", { name: "Show templates" }).click();
    const title = editor.getByText("No saved workflows", { exact: true });
    const detail = editor.getByText("Built-in workflows remain available.", { exact: true });
    const browse = editor.getByRole("button", { name: "Browse built-ins" });
    await expect(title).toBeVisible();
    await expect(detail).toBeVisible();
    await expect(browse).toBeVisible();
    await expect(editor.getByRole("radio", { name: /^Use / })).toHaveCount(0);
    const hitTest = () =>
      Promise.all(
        [title, detail, browse].map((locator) =>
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
    let hitTestSettled = false;
    try {
      await expect.poll(hitTest, { timeout: 7_000 }).toEqual([true, true, true]);
      hitTestSettled = true;
    } catch {
      // Keep the final painted screenshot and geometry before reporting the failed oracle.
    }
    const [titleRect, detailRect, browseRect] = await Promise.all([
      title.boundingBox(),
      detail.boundingBox(),
      browse.boundingBox(),
    ]);
    expect(titleRect).not.toBeNull();
    expect(detailRect).not.toBeNull();
    expect(browseRect).not.toBeNull();
    const geometry = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
    }));
    audit.geometry = { ...geometry, titleRect, detailRect, browseRect };
    expect(geometry.viewportWidth).toBe(390);
    expect(geometry.viewportHeight).toBe(844);
    expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.documentClientWidth + 1);
    for (const rect of [titleRect, detailRect, browseRect]) {
      expect(rect!.x).toBeGreaterThanOrEqual(0);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(geometry.viewportWidth + 1);
      expect(rect!.y).toBeGreaterThanOrEqual(0);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(geometry.viewportHeight);
    }
    const screenshot = path.join(root, "compact-dark-21-empty.png");
    await page.screenshot({ path: screenshot, fullPage: true });
    (audit.captures as Array<{ file: string; sha256: string }>).push({
      file: "compact-dark-21-empty.png",
      sha256: await sha256(screenshot),
    });
    const unobscured = await hitTest();
    audit.hitTestSettled = hitTestSettled;
    audit.unobscured = unobscured;
    expect(unobscured).toEqual([true, true, true]);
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

test("Customize and Save reflect a user workflow in the real chooser without launching Factory", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const root = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "saved-workflow-clone-save",
  );
  await mkdir(root, { recursive: true });
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const launchRequests = observeLaunchRequests(page);
  const audit: Record<string, unknown> = {
    schemaVersion: 1,
    boundary: "real Customize/Save UI and public Factory template catalog on an isolated daemon",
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
  const capture = async (file: string) => {
    const absolute = path.join(root, file);
    await page.screenshot({ path: absolute, fullPage: true });
    (audit.captures as Array<{ file: string; sha256: string }>).push({
      file,
      sha256: await sha256(absolute),
    });
  };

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
          "packages/app/e2e/browser/software-factory-saved-workflow-empty.local.spec.ts",
        ),
      ),
      savedWorkflows: await sha256(path.join(pluginRoot, "src/factory-saved-workflows.client.tsx")),
      templateStore: await sha256(path.join(pluginRoot, "src/templates/store.server.ts")),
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
    const initialCatalog = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as CatalogResult;
    expect(initialCatalog.ok, initialCatalog.message ?? "initial catalog failed").toBe(true);
    expect(
      initialCatalog.templates.filter((entry) => entry.template.origin.kind === "user"),
    ).toHaveLength(0);

    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await waitForNoProjectsInSidebar(page);
    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-factory").click();
    const launcher = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await expect(launcher).toBeVisible({ timeout: 30_000 });
    await launcher.getByTestId("factory-template-browse").click();
    await page.getByRole("button", { name: "Advanced workflow editor" }).click();
    await expect(page.getByText("Saved workflows", { exact: true }).first()).toBeVisible();
    const editor = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    await editor.getByRole("button", { name: "Show templates" }).click();
    await expect(editor.getByText("No saved workflows", { exact: true })).toBeVisible();
    await editor.getByRole("button", { name: "Show templates" }).click();

    audit.step = "clone";
    await editor.getByRole("button", { name: "Customize workflow" }).click();
    const workflowEditor = page.getByTestId("factory-workflow-editor").filter({ visible: true });
    await expect(workflowEditor).toBeVisible();
    const afterCloneCatalog = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as CatalogResult;
    expect(afterCloneCatalog.ok, afterCloneCatalog.message ?? "clone catalog failed").toBe(true);
    const clonedUsers = afterCloneCatalog.templates.filter(
      (entry) => entry.template.origin.kind === "user",
    );
    expect(clonedUsers).toHaveLength(1);
    const cloned = clonedUsers[0]!;
    expect(cloned.template.name).toBe("Simple app copy");
    audit.cloned = {
      id: cloned.template.id,
      name: cloned.template.name,
      revision: cloned.template.revision,
    };
    await workflowEditor.getByRole("button", { name: "Back to saved workflows" }).click();
    await editor.getByRole("button", { name: "Show templates" }).click();
    await expect(editor.getByText("No saved workflows", { exact: true })).toHaveCount(0);
    await expect(editor.getByRole("radio", { name: "Use Simple app copy template" })).toBeVisible();
    await expect(editor.getByRole("radio", { name: "Use Simple app template" })).toBeVisible();
    await editor
      .getByRole("radio", { name: "Use Simple app copy template" })
      .evaluate((element) => element.scrollIntoView({ block: "center" }));
    await capture("cloned-user-and-builtin.png");

    audit.step = "save";
    await editor.getByRole("button", { name: "Show templates" }).click();
    await editor.getByRole("button", { name: "Customize workflow" }).click();
    await expect(workflowEditor).toBeVisible();
    await workflowEditor.getByRole("button", { name: "Expand Maker" }).click();
    await workflowEditor.getByRole("textbox", { name: "Maker name" }).fill("Maker QA");
    await workflowEditor.getByRole("button", { name: "Apply station details" }).click();
    await expect(workflowEditor.getByRole("button", { name: "Collapse Maker QA" })).toBeVisible();
    await workflowEditor.getByRole("button", { name: "Save workflow and return" }).click();
    await expect(editor.getByText(/Maker QA → Checker/).first()).toBeVisible();
    await editor.getByRole("button", { name: "Show templates" }).click();
    await expect(editor.getByRole("radio", { name: "Use Simple app copy template" })).toBeVisible();
    await expect(editor.getByRole("radio", { name: "Use Simple app template" })).toBeVisible();
    await expect(editor.getByText("No saved workflows", { exact: true })).toHaveCount(0);
    await editor
      .getByRole("radio", { name: "Use Simple app copy template" })
      .evaluate((element) => element.scrollIntoView({ block: "center" }));
    await capture("saved-revision-and-builtin.png");
    const afterSaveCatalog = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as CatalogResult;
    expect(afterSaveCatalog.ok, afterSaveCatalog.message ?? "save catalog failed").toBe(true);
    const savedUsers = afterSaveCatalog.templates.filter(
      (entry) => entry.template.origin.kind === "user",
    );
    expect(savedUsers).toHaveLength(1);
    const saved = savedUsers[0]!;
    expect(saved.template.id).toBe(cloned.template.id);
    expect(saved.template.revision).toBeGreaterThan(cloned.template.revision);
    expect(saved.template.stations.some((station) => station.name === "Maker QA")).toBe(true);
    audit.saved = {
      id: saved.template.id,
      name: saved.template.name,
      revision: saved.template.revision,
      stationNames: saved.template.stations.map((station) => station.name),
    };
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
