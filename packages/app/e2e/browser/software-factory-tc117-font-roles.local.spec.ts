import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  FACTORY_PLUGIN_ID,
  invokeFactoryRpc,
  openFactoryFloor,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  type FactorySnapshot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const SPEC_PATH = "packages/app/e2e/browser/software-factory-tc117-font-roles.local.spec.ts";
const SETTINGS_KEY = "@openkals:app-settings";
const GOAL = "Build a compact task tracker for my team";
const CELLS = [
  { name: "light-wide-normal", theme: "light", width: 1280, height: 900, fontSize: 14 },
  { name: "light-wide-high-text", theme: "light", width: 1280, height: 900, fontSize: 21 },
  { name: "light-compact-normal", theme: "light", width: 390, height: 844, fontSize: 14 },
  { name: "light-compact-high-text", theme: "light", width: 390, height: 844, fontSize: 21 },
  { name: "dark-wide-normal", theme: "dark", width: 1280, height: 900, fontSize: 14 },
  { name: "dark-wide-high-text", theme: "dark", width: 1280, height: 900, fontSize: 21 },
  { name: "dark-compact-normal", theme: "dark", width: 390, height: 844, fontSize: 14 },
  { name: "dark-compact-high-text", theme: "dark", width: 390, height: 844, fontSize: 21 },
] as const;

type Family = "Instrument Sans" | "IBM Plex Mono";
interface TextSample {
  text: string;
  fontFamily: string;
  fontSize: string;
}
interface FontRecord {
  family: Family;
  check: boolean;
  faces: Array<{ family: string; status: FontFaceLoadStatus; weight: string }>;
}

interface Manifest {
  schemaVersion: number;
  completed: boolean;
  failure: string | null;
  source: {
    host: ReturnType<typeof sourceRevision>;
    plugin: ReturnType<typeof sourceRevision>;
    files: Record<string, string>;
  };
  boundary: {
    daemonPort: number;
    daemonHome: string;
    daemonOwner: "playwright-worker-fixture";
    defaultPortAccesses: string[];
    pluginRoot: string;
    workspaceId: string | null;
    factoryId: string | null;
    publicSnapshot: unknown;
    agentsBefore: string[];
    agentsAfter: string[];
  };
  cells: Array<{
    name: string;
    theme: string;
    viewport: { width: number; height: number };
    fontSize: number;
    fonts: FontRecord[];
    brief: TextSample;
    composer: TextSample;
    stations: Awaited<ReturnType<typeof sampleStation>>[];
    screenshot: { path: string; bytes: number; sha256: string };
  }>;
  daemonLog: null | { path: string; bytes: number; sha256: string };
  cleanup: {
    pluginRemoved: boolean;
    workspaceRemoved: boolean;
    configRestored: boolean;
    fixtureTeardownObserved: boolean;
    errors: string[];
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sourceRevision(root: string) {
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    status: execFileSync("git", ["status", "--short"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter(Boolean),
  };
}

async function sha256(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function setAppearance(page: Page, theme: "light" | "dark", fontSize: number) {
  await page.evaluate(
    ({ key, theme: nextTheme, fontSize: nextFontSize }) => {
      const raw = localStorage.getItem(key);
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme: nextTheme, uiBaseFontSize: nextFontSize }),
      );
    },
    { key: SETTINGS_KEY, theme, fontSize },
  );
}

async function sampleText(locator: Locator): Promise<TextSample> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      text:
        element instanceof HTMLTextAreaElement
          ? element.placeholder
          : (element.textContent?.trim() ?? ""),
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  });
}

function expectFamily(sample: TextSample, family: Family, label: string) {
  expect(sample.text, `${label} must render nonempty text`).not.toBe("");
  expect(sample.fontFamily, `${label} must use ${family}`).toContain(family);
  expect(sample.fontFamily, `${label} must not use the opposite role`).not.toContain(
    family === "IBM Plex Mono" ? "Instrument Sans" : "IBM Plex Mono",
  );
}

async function loadedFonts(page: Page): Promise<FontRecord[]> {
  return page.evaluate(async () => {
    await document.fonts.ready;
    const families = ["Instrument Sans", "IBM Plex Mono"] as const;
    return families.map((family) => ({
      family,
      check: document.fonts.check(`14px "${family}"`, "Factory status and goal"),
      faces: [...document.fonts]
        .filter((face) => face.family.replaceAll('"', "").trim() === family)
        .map((face) => ({ family: face.family, status: face.status, weight: face.weight })),
    }));
  });
}

async function sampleBrief(page: Page): Promise<TextSample> {
  const brief = page.getByLabel("Factory brief and assumptions", { exact: true });
  await expect(brief).toBeVisible();
  return brief.evaluate((root, expectedGoal) => {
    const leaf = [...root.querySelectorAll<HTMLElement>("*")].find(
      (element) => element.childElementCount === 0 && element.textContent?.includes(expectedGoal),
    );
    if (!leaf) throw new Error("Factory brief has no rendered goal text leaf");
    const style = getComputedStyle(leaf);
    return {
      text: leaf.textContent?.trim() ?? "",
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  }, GOAL);
}

async function sampleStation(page: Page, taskId: string) {
  const header = page.getByTestId(`factory-term-header-${taskId}`);
  const provider = page.getByTestId(`factory-term-provider-${taskId}`);
  const job = page.getByTestId(`factory-watch-job-${taskId}`);
  await expect(header).toBeVisible();
  await expect(provider).toBeVisible();
  await job.scrollIntoViewIfNeeded();
  await expect(job).toBeVisible();
  const nameAndJob = await job.evaluate((element) => {
    const name = element.parentElement?.firstElementChild;
    if (!(name instanceof HTMLElement)) throw new Error("Station name is absent beside job text");
    const nameStyle = getComputedStyle(name);
    const jobStyle = getComputedStyle(element);
    return {
      name: {
        text: name.textContent?.trim() ?? "",
        fontFamily: nameStyle.fontFamily,
        fontSize: nameStyle.fontSize,
      },
      job: {
        text: element.textContent?.trim() ?? "",
        fontFamily: jobStyle.fontFamily,
        fontSize: jobStyle.fontSize,
      },
    };
  });
  const status = await header.locator('[data-testid^="factory-term-status-"]').evaluate((badge) => {
    const label = badge.lastElementChild;
    if (!(label instanceof HTMLElement)) throw new Error("Station status label is absent");
    const style = getComputedStyle(label);
    return {
      text: label.textContent?.trim() ?? "",
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  });
  return {
    taskId,
    provider: await sampleText(provider),
    status,
    ...nameAndJob,
  };
}

async function openFontRoleFloor(page: Page, workspaceId: string, compact: boolean) {
  await gotoAppShell(page);
  const menu = page.getByRole("button", { name: "Open menu", exact: true });
  if (compact) {
    await expect(menu).toBeVisible({ timeout: 30_000 });
    await menu.click();
  }
  const serverId = getServerId();
  await waitForWorkspaceInSidebar(page, { serverId, workspaceId });
  await switchWorkspaceViaSidebar({ page, serverId, workspaceId });
  if (compact) {
    await expect(menu).toBeVisible({ timeout: 30_000 });
    await menu.click();
  }
  await expect(page.getByTestId("sidebar-command-center-search")).toBeVisible();
  await openFactoryFloor(page);
  if (compact) {
    const close = page.getByTestId("sidebar-close");
    await expect(close).toBeVisible({ timeout: 30_000 });
    await close.click();
  }
}

async function cleanupBoundary(input: {
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>> | null;
  workspace: Awaited<ReturnType<typeof seedWorkspace>> | null;
  previousPluginsEnabled: boolean;
  failure: unknown;
  manifest: Manifest;
  manifestPath: string;
  testInfo: TestInfo;
}) {
  const { client, workspace, previousPluginsEnabled, failure, manifest, manifestPath, testInfo } =
    input;
  if (client) {
    try {
      await client.removePlugin(FACTORY_PLUGIN_ID);
      manifest.cleanup.pluginRemoved = true;
    } catch (error) {
      manifest.cleanup.errors.push(`removePlugin: ${errorMessage(error)}`);
    }
    try {
      await client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled });
      manifest.cleanup.configRestored = true;
    } catch (error) {
      manifest.cleanup.errors.push(`restoreConfig: ${errorMessage(error)}`);
    }
    await client
      .close()
      .catch((error: unknown) =>
        manifest.cleanup.errors.push(`closeClient: ${errorMessage(error)}`),
      );
  }
  if (workspace) {
    try {
      await workspace.client.removeProject(workspace.projectId);
      const remaining = await workspace.client.fetchWorkspaces();
      if (remaining.entries.some((entry) => entry.id === workspace.workspaceId)) {
        throw new Error(`Workspace ${workspace.workspaceId} remains after public project removal`);
      }
      await workspace.cleanup();
      manifest.cleanup.workspaceRemoved = true;
    } catch (error) {
      manifest.cleanup.errors.push(`workspaceCleanup: ${errorMessage(error)}`);
    }
  }
  try {
    const daemonLogPath = testInfo.outputPath("isolated-daemon.log");
    await copyFile(path.join(manifest.boundary.daemonHome, "daemon.log"), daemonLogPath);
    const contents = await readFile(daemonLogPath);
    manifest.daemonLog = {
      path: daemonLogPath,
      bytes: contents.length,
      sha256: createHash("sha256").update(contents).digest("hex"),
    };
  } catch (error) {
    manifest.cleanup.errors.push(`copyDaemonLog: ${errorMessage(error)}`);
  }
  manifest.completed =
    failure === null &&
    manifest.cleanup.errors.length === 0 &&
    manifest.cleanup.pluginRemoved &&
    manifest.cleanup.workspaceRemoved &&
    manifest.cleanup.configRestored &&
    manifest.daemonLog !== null &&
    manifest.boundary.defaultPortAccesses.length === 0 &&
    manifest.cells.length === CELLS.length;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await testInfo.attach("tc117-font-roles-manifest", {
    path: manifestPath,
    contentType: "application/json",
  });
}

test("TC-117 forming Factory preview keeps station metadata mono and working text Sans", async ({
  page,
}, testInfo: TestInfo) => {
  test.setTimeout(300_000);
  const pluginRoot = pairedFactoryPluginRoot();
  const hostRoot = path.resolve(__dirname, "../../../..");
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const daemonPort = Number(getE2EDaemonPort());
  const daemonHome = process.env.E2E_OPENKALS_HOME;
  if (!daemonHome) throw new Error("Playwright worker did not expose its disposable daemon home");
  const manifestPath = testInfo.outputPath("tc117-font-roles-manifest.json");
  const manifest: Manifest = {
    schemaVersion: 1,
    completed: false,
    failure: null as string | null,
    source: {
      host: sourceRevision(hostRoot),
      plugin: sourceRevision(pluginRoot),
      files: {
        spec: await sha256(path.join(hostRoot, SPEC_PATH)),
        hostFontLoader: await sha256(
          path.join(hostRoot, "packages/app/src/styles/load-quiet-factory-fonts.ts"),
        ),
        pluginPanes: await sha256(path.join(pluginRoot, "src/factory-panes.client.tsx")),
        pluginFloorStyles: await sha256(path.join(pluginRoot, "src/factory-floor-kit.client.tsx")),
      },
    },
    boundary: {
      daemonPort,
      daemonHome,
      daemonOwner: "playwright-worker-fixture",
      defaultPortAccesses: [],
      pluginRoot,
      workspaceId: null as string | null,
      factoryId: null as string | null,
      publicSnapshot: null as unknown,
      agentsBefore: [] as string[],
      agentsAfter: [] as string[],
    },
    cells: [],
    daemonLog: null,
    cleanup: {
      pluginRemoved: false,
      workspaceRemoved: false,
      configRestored: false,
      fixtureTeardownObserved: false,
      errors: [] as string[],
    },
  };
  let workspace: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
  let client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>> | null = null;
  let previousPluginsEnabled = false;
  let failure: unknown = null;

  const observePort = (url: string) => {
    if (new URL(url).port === "6767") manifest.boundary.defaultPortAccesses.push(url);
  };
  page.on("request", (request) => observePort(request.url()));
  page.on("websocket", (socket) => observePort(socket.url()));

  await page.addInitScript(() => {
    if (!sessionStorage.getItem("@openkals:tc117-appearance-initialized")) {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "light", uiBaseFontSize: 14 }),
      );
      sessionStorage.setItem("@openkals:tc117-appearance-initialized", "1");
    }
  });

  try {
    expect(daemonPort).not.toBe(6767);
    workspace = await seedWorkspace({ repoPrefix: "factory-tc117-font-roles-" });
    manifest.boundary.workspaceId = workspace.workspaceId;
    client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    previousPluginsEnabled = previousConfig.config.pluginsEnabled ?? false;
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);

    // Prove the disposable workspace reaches the real app before Factory writes
    // a forming ledger. A missing route here is a host-hydration boundary, not
    // typography evidence.
    await page.setViewportSize({ width: 1280, height: 900 });
    await openWorkspaceFactoryFloor(page, workspace.workspaceId);
    await expect(page.getByRole("tablist").getByText("Agent Squad", { exact: true })).toBeVisible();

    manifest.boundary.agentsBefore = (
      await workspace.client.fetchAgents({ scope: "active" })
    ).entries
      .map(({ agent }) => agent.id)
      .sort();
    const settings = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as {
      ok: boolean;
      message: string | null;
      liveProviders: Array<{ provider: string }>;
    };
    expect(settings.ok, settings.message ?? "Factory settings unavailable").toBe(true);
    const providerPool = settings.liveProviders.map(({ provider }) => provider);
    expect(providerPool.length, "Public Factory provider pool must be nonempty").toBeGreaterThan(0);
    const started = await invokeFactoryRpc(client, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: GOAL,
      packId: "software-application.v1",
      defaultMakerProvider: providerPool[0],
      providerPool,
    });
    if (!started.ok || !started.snapshot)
      throw new Error(started.message ?? "Factory start failed");
    const snapshot: FactorySnapshot = started.snapshot;
    expect(snapshot.status).toBe("forming");
    expect(snapshot.pendingDecision?.id).toBe("accept_plan");
    expect(snapshot.watch.tasks.length).toBeGreaterThanOrEqual(3);
    expect(snapshot.watch.tasks.every((task) => !task.agentId)).toBe(true);
    manifest.boundary.factoryId = snapshot.factoryId;
    manifest.boundary.publicSnapshot = {
      factoryId: snapshot.factoryId,
      revision: snapshot.revision,
      status: snapshot.status,
      pendingDecisionId: snapshot.pendingDecision?.id,
      tasks: snapshot.watch.tasks.map(({ id, role, status, provider, agentId }) => ({
        id,
        role,
        status,
        provider,
        agentId: agentId ?? null,
      })),
    };

    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
      if (manifest.cells.length > 0) await setAppearance(page, cell.theme, cell.fontSize);
      await openFontRoleFloor(page, workspace.workspaceId, cell.width === 390);
      await page.getByTestId("factory-stage-floor").click();

      const fonts = await loadedFonts(page);
      expect(fonts.map(({ family }) => family)).toEqual(["Instrument Sans", "IBM Plex Mono"]);
      for (const font of fonts) {
        expect(font.check, `${font.family} check must pass`).toBe(true);
        expect(
          font.faces.some((face) => face.status === "loaded"),
          `${font.family} must have a loaded FontFace`,
        ).toBe(true);
      }
      const brief = await sampleBrief(page);
      const composer = await sampleText(
        page.locator("textarea[data-composer-input]").filter({ visible: true }).first(),
      );
      expectFamily(brief, "Instrument Sans", `${cell.name} Factory brief`);
      expectFamily(composer, "Instrument Sans", `${cell.name} host composer`);

      const stations = [];
      for (const task of snapshot.watch.tasks) {
        const station = await sampleStation(page, task.id);
        expectFamily(station.provider, "IBM Plex Mono", `${cell.name} ${task.id} provider`);
        expectFamily(station.name, "IBM Plex Mono", `${cell.name} ${task.id} name`);
        expectFamily(station.status, "IBM Plex Mono", `${cell.name} ${task.id} status`);
        expectFamily(station.job, "Instrument Sans", `${cell.name} ${task.id} job`);
        stations.push(station);
      }
      const screenshotPath = testInfo.outputPath(`${cell.name}.png`);
      const screenshot = await page.screenshot({ path: screenshotPath, fullPage: true });
      await testInfo.attach(cell.name, { body: screenshot, contentType: "image/png" });
      manifest.cells.push({
        name: cell.name,
        theme: cell.theme,
        viewport: { width: cell.width, height: cell.height },
        fontSize: cell.fontSize,
        fonts,
        brief,
        composer,
        stations,
        screenshot: {
          path: screenshotPath,
          bytes: screenshot.length,
          sha256: createHash("sha256").update(screenshot).digest("hex"),
        },
      });
    }
    manifest.boundary.agentsAfter = (
      await workspace.client.fetchAgents({ scope: "active" })
    ).entries
      .map(({ agent }) => agent.id)
      .sort();
    expect(manifest.boundary.agentsAfter).toEqual(manifest.boundary.agentsBefore);
    expect(manifest.boundary.defaultPortAccesses).toEqual([]);
    expect(manifest.cells.map(({ name }) => name)).toEqual(CELLS.map(({ name }) => name));
  } catch (error) {
    failure = error;
    manifest.failure = errorMessage(error);
  } finally {
    await cleanupBoundary({
      client,
      workspace,
      previousPluginsEnabled,
      failure,
      manifest,
      manifestPath,
      testInfo,
    });
  }
  if (failure) throw failure;
  expect(manifest.cleanup.errors).toEqual([]);
  expect(manifest.completed).toBe(true);
});
