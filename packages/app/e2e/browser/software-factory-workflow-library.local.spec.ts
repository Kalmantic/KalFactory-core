import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { connectSeedClient } from "../support/helpers/seed-client";

const PLUGIN_ID = "software-factory";
const SETTINGS_KEY = "@openkals:app-settings";
const GOAL = "Build a complete filtered-ledger export, with safe CSV values and clear errors.";
const PROJECT_NAME = "ledger-workflow-proof";
const WORKFLOW_NAME = "Ledger export review";
const MAKER_NAME = "Ledger Maker";
const MAKER_INSTRUCTIONS =
  "Implement the recorded export boundaries and preserve active ledger filters.";

interface Template {
  id: string;
  name: string;
  description: string;
  target: string;
  revision: number;
  origin: { kind: "builtin" | "user" };
  stations: Array<{ id: string; name: string; role: string; instructions: string }>;
}
interface Catalog {
  ok: boolean;
  message: string | null;
  templates: Array<{ runnable: boolean; template: Template }>;
}

function requiredTemplate(catalog: Catalog, id: string) {
  const entry = catalog.templates.find((candidate) => candidate.template.id === id);
  if (!entry) throw new Error(`Missing real workflow ${id}`);
  return entry;
}

function observeLaunches(page: Page): string[] {
  const calls: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      let envelope: {
        type?: string;
        message?: { type?: string; pluginId?: string; method?: string };
      };
      try {
        envelope = JSON.parse(payload);
      } catch {
        return;
      }
      const message = envelope.type === "session" ? envelope.message : null;
      if (
        message?.type === "plugin.rpc.invoke.request" &&
        message.pluginId === PLUGIN_ID &&
        [
          "factory.intake.prepare",
          "factory.intake.build_now",
          "factory.start",
          "factory.command",
        ].includes(message.method ?? "")
      )
        calls.push(message.method!);
    });
  });
  return calls;
}

async function capture(page: Page, info: TestInfo, name: string) {
  const file = info.outputPath(name);
  const bytes = await page.screenshot({ path: file });
  await info.attach(name, { body: bytes, contentType: "image/png" });
  return { file, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function sourceHashes(pluginRoot: string) {
  const result: Record<string, string> = {};
  for (const name of [
    "factory-template-builder.client.tsx",
    "factory-saved-workflows.client.tsx",
    "factory-radio-keyboard.client.ts",
    "factory-workflow-presentation.shared.ts",
    "templates/store.server.ts",
  ])
    result[name] = createHash("sha256")
      .update(await readFile(path.join(pluginRoot, "src", name)))
      .digest("hex");
  return result;
}

test("New Build clones, edits, validates and selects real persisted workflows without launching work", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const port = Number(getE2EDaemonPort());
  expect(port).toBeGreaterThan(1024);
  expect(port).not.toBe(6767);
  const outputRoot = process.env.OPENKALS_E2E_TEMP_ROOT;
  if (!outputRoot) throw new Error("A disposable Factory E2E root is required");
  const saveDirectory = path.join(outputRoot, "new-project-parent");
  await mkdir(saveDirectory, { recursive: true });
  const pluginRoot = pairedFactoryPluginRoot();
  const sourceBinding = await sourceHashes(pluginRoot);
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const observer = await connectSeedClient({ projectOwnership: "host" });
  const previous = await client.getDaemonConfig();
  const launchCalls = observeLaunches(page);
  const pageErrors: string[] = [];
  const productionAttempts: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (/:6767\b/.test(request.url())) productionAttempts.push(request.url());
  });
  page.on("websocket", (socket) => {
    if (/:6767\b/.test(socket.url())) productionAttempts.push(socket.url());
  });
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const catalogs: Catalog[] = [];
  const publicCounts: Array<{ projects: number; workspaces: number; agents: number }> = [];
  let failure: string | null = null;
  let priorSettings: string | null = null;
  let behaviorCompleted = false;
  const cleanupErrors: string[] = [];
  const catalog = async () => {
    const response = (await client.invokePluginRpc(
      PLUGIN_ID,
      "factory.template.list",
      {},
    )) as Catalog;
    expect(response.ok, response.message ?? "Real catalog read failed").toBe(true);
    catalogs.push(response);
    return response;
  };
  const emptyHost = async () => {
    const counts = {
      projects: (await client.listProjects()).projects.length,
      workspaces: (await client.fetchWorkspaces()).entries.length,
      agents: (await observer.fetchAgents({ scope: "active" })).entries.length,
    };
    publicCounts.push(counts);
    expect(counts).toEqual({ projects: 0, workspaces: 0, agents: 0 });
  };
  try {
    await emptyHost();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const initial = await catalog();
    expect(initial.templates.filter((entry) => entry.template.origin.kind === "user")).toHaveLength(
      0,
    );
    const builtin = requiredTemplate(initial, "app-maker-checker.v1");
    expect(builtin.runnable).toBe(true);
    expect(builtin.template.target).toBe("new_workspace");
    const incompatible = initial.templates.filter(
      (entry) => entry.template.target !== "new_workspace",
    );
    expect(incompatible.length).toBeGreaterThan(0);
    await page.setViewportSize({ width: 1280, height: 1000 });
    await gotoAppShell(page);
    priorSettings = await page.evaluate((key) => localStorage.getItem(key), SETTINGS_KEY);
    const launcher = page.getByTestId("factory-new-default").filter({ visible: true }).first();
    const library = page.getByTestId("factory-workflow-library");
    const editor = page.getByTestId("factory-workflow-editor");
    let saved: Template | null = null;
    for (const cell of [
      { width: 1280, theme: "light", family: "Arial, sans-serif" },
      { width: 390, theme: "dark", family: "Verdana, sans-serif" },
    ] as const) {
      // Each cell loads real persisted app settings before entering the form. Preservation is
      // checked across library/editor navigation, not across an unrelated browser reload.
      await page.setViewportSize({ width: 1280, height: 1000 });
      await page.evaluate(
        ({ key, appearance }) =>
          localStorage.setItem(
            key,
            JSON.stringify({
              ...JSON.parse(localStorage.getItem(key) ?? "{}"),
              theme: appearance.theme,
              uiFontFamily: appearance.family,
              uiBaseFontSize: appearance.width === 390 ? 18 : 14,
            }),
          ),
        { key: SETTINGS_KEY, appearance: cell },
      );
      await page.reload();
      await gotoAppShell(page);
      // The Factory sidebar renders its own zero-run state, not the generic project
      // empty-state test ID. Wait for the real creation entry used by users.
      await expect(page.getByTestId("sidebar-new")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("sidebar-new").click();
      await page.getByTestId("plugin-sidebar-software-factory-factory").click();
      await expect(launcher.getByText("Build something new", { exact: true })).toBeVisible();
      await launcher.getByRole("textbox", { name: "Factory goal" }).fill(GOAL);
      await launcher.getByRole("textbox", { name: "Project name" }).fill(PROJECT_NAME);
      await launcher.getByRole("button", { name: "Change save location" }).click();
      await launcher.getByRole("textbox", { name: "Save in" }).fill(saveDirectory);
      await page.setViewportSize({ width: cell.width, height: 1000 });
      await launcher.getByRole("button", { name: "Change workflow" }).click();
      await launcher.getByRole("button", { name: "Browse saved workflows" }).click();
      await expect(library).toBeVisible();
      for (const entry of incompatible)
        await expect(
          library.getByRole("radio", {
            name: `Select ${entry.template.name} workflow`,
            exact: true,
          }),
        ).toHaveCount(0);
      // Exercise activation at the real RN-Web radio boundary, not merely focus
      // or a preselected item: choose another persisted built-in first.
      const otherBuiltin = requiredTemplate(initial, "software-application.v1");
      expect(otherBuiltin.runnable).toBe(true);
      expect(otherBuiltin.template.target).toBe("new_workspace");
      await library
        .getByRole("radio", {
          name: `Select ${otherBuiltin.template.name} workflow`,
          exact: true,
        })
        .click();
      const chosenWorkflow = library.getByRole("radio", {
        name: `Select ${saved?.name ?? builtin.template.name} workflow`,
        exact: true,
      });
      await expect(chosenWorkflow).not.toBeChecked();
      await chosenWorkflow.focus();
      await expect(chosenWorkflow).toBeFocused();
      await chosenWorkflow.press(cell.width === 1280 ? "Space" : "Enter");
      await expect(chosenWorkflow).toBeChecked();
      await library.getByRole("button", { name: "Customize workflow", exact: true }).click();
      await expect(editor).toBeVisible();
      const persistedBefore = await catalog();
      const users = persistedBefore.templates.filter(
        (entry) => entry.template.origin.kind === "user",
      );
      expect(users).toHaveLength(1);
      const before = users[0]!.template;
      const maker = before.stations.find((station) => station.role === "maker");
      if (!maker) throw new Error("Persisted workflow has no real Maker");
      if (cell.width === 1280) {
        await editor.getByRole("textbox", { name: "Workflow name", exact: true }).fill("");
        await expect(
          editor.getByRole("button", { name: "Save workflow and return" }),
        ).toBeDisabled();
        expect(
          (await catalog()).templates.find((entry) => entry.template.id === before.id)?.template,
        ).toEqual(before);
      }
      await editor.getByRole("textbox", { name: "Workflow name", exact: true }).fill(WORKFLOW_NAME);
      await editor
        .getByRole("textbox", { name: "Workflow description" })
        .fill(`Recorded ${cell.theme} workflow description.`);
      await editor.getByRole("button", { name: `Expand ${maker.name}`, exact: true }).click();
      await editor
        .getByRole("textbox", { name: `${maker.name} name`, exact: true })
        .fill(MAKER_NAME);
      await editor
        .getByRole("textbox", { name: `${MAKER_NAME} instructions`, exact: true })
        .fill(MAKER_INSTRUCTIONS);
      await expect(editor.getByRole("textbox", { name: "Workflow name", exact: true })).toHaveCSS(
        "font-family",
        cell.family,
      );
      await expect(
        editor.getByRole("textbox", { name: `${MAKER_NAME} instructions`, exact: true }),
      ).toHaveCSS("font-family", cell.family);
      screenshots.push(await capture(page, testInfo, `${cell.width}-${cell.theme}-editor.png`));
      await editor.getByRole("button", { name: "Save workflow and return" }).click();
      await expect(library).toBeVisible();
      const after = await catalog();
      saved = after.templates.find((entry) => entry.template.id === before.id)?.template ?? null;
      if (!saved) throw new Error("Saved workflow was absent on real catalog reread");
      expect(saved.revision).toBeGreaterThan(before.revision);
      expect(saved).toMatchObject({
        name: WORKFLOW_NAME,
        description: `Recorded ${cell.theme} workflow description.`,
      });
      expect(saved.stations.find((station) => station.role === "maker")).toMatchObject({
        name: MAKER_NAME,
        instructions: MAKER_INSTRUCTIONS,
      });
      expect(
        after.templates.find((entry) => entry.template.id === builtin.template.id)?.template,
      ).toEqual(builtin.template);
      if (cell.width === 390) {
        await library.getByRole("button", { name: "Customize workflow", exact: true }).click();
        await editor
          .getByRole("textbox", { name: "Workflow description" })
          .fill("Unsaved description must survive Keep editing.");
        await editor.getByRole("button", { name: "Back to saved workflows" }).click();
        await library
          .getByRole("radio", { name: `Select ${builtin.template.name} workflow`, exact: true })
          .click();
        await expect(
          library.getByText("Discard unsaved workflow changes?", { exact: true }),
        ).toBeVisible();
        await library.getByRole("button", { name: "Keep editing", exact: true }).click();
        await expect(editor.getByRole("textbox", { name: "Workflow description" })).toHaveValue(
          "Unsaved description must survive Keep editing.",
        );
        await editor.getByRole("button", { name: "Back to saved workflows" }).click();
        await library
          .getByRole("radio", { name: `Select ${builtin.template.name} workflow`, exact: true })
          .click();
        await library.getByRole("button", { name: "Discard changes", exact: true }).click();
        expect(
          (await catalog()).templates.find((entry) => entry.template.id === saved!.id)?.template,
        ).toEqual(saved);
        await library
          .getByRole("radio", { name: `Select ${saved.name} workflow`, exact: true })
          .click();
      }
      await expect(
        library.getByRole("button", { name: "Use workflow", exact: true }),
      ).toBeEnabled();
      screenshots.push(await capture(page, testInfo, `${cell.width}-${cell.theme}-library.png`));
      await library.getByRole("button", { name: "Use workflow", exact: true }).click();
      await expect(launcher).toBeVisible();
      await expect(launcher.getByRole("textbox", { name: "Factory goal" })).toHaveValue(GOAL);
      await expect(launcher.getByRole("textbox", { name: "Project name" })).toHaveValue(
        PROJECT_NAME,
      );
      await expect(launcher.getByRole("textbox", { name: "Save in" })).toHaveValue(saveDirectory);
      await expect(launcher.getByTestId("factory-selected-workflow")).toContainText(WORKFLOW_NAME);
      await expect(launcher.getByTestId("factory-selected-workflow")).toContainText(MAKER_NAME);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false,
      );
      screenshots.push(
        await capture(page, testInfo, `${cell.width}-${cell.theme}-selection-return.png`),
      );
      await emptyHost();
    }
    expect(launchCalls).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(productionAttempts).toEqual([]);
    behaviorCompleted = true;
  } catch (error) {
    failure = String(error);
    screenshots.push(
      await capture(page, testInfo, "failure-before-cleanup.png").catch(() => ({
        file: "unavailable",
        sha256: "unavailable",
      })),
    );
    throw error;
  } finally {
    if (!page.isClosed())
      await page
        .evaluate(
          ({ key, value }) => {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
          },
          { key: SETTINGS_KEY, value: priorSettings },
        )
        .catch(() => undefined);
    await client.removePlugin(PLUGIN_ID).catch(() => cleanupErrors.push("plugin removal failed"));
    await client
      .patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false })
      .catch(() => cleanupErrors.push("config restoration failed"));
    const cleanupCounts = {
      projects: (await client.listProjects()).projects.length,
      workspaces: (await client.fetchWorkspaces()).entries.length,
      agents: (await observer.fetchAgents({ scope: "active" })).entries.length,
    };
    const receipt = {
      scope:
        "Real isolated daemon, plugin subprocess, app UI and persisted template catalog; no Factory approval, project creation, provider turn or packaged-DMG proof.",
      port,
      sourceBinding,
      catalogs,
      publicCounts,
      launchCalls,
      pageErrors,
      productionAttempts,
      screenshots,
      failure,
      behaviorCompleted,
      cleanupCounts,
      cleanupErrors,
    };
    const bytes = Buffer.from(JSON.stringify(receipt, null, 2));
    await writeFile(testInfo.outputPath("workflow-library-receipt.json"), bytes);
    await testInfo.attach("workflow-library-receipt.json", {
      body: bytes,
      contentType: "application/json",
    });
    await observer.close();
    await client.close();
    expect(cleanupCounts).toEqual({ projects: 0, workspaces: 0, agents: 0 });
    expect(cleanupErrors).toEqual([]);
  }
});
