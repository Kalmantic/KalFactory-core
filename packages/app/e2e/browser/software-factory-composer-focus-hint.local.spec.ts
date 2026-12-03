import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { openCompactBoundaryFactoryFloor } from "./factory-boundary-navigation";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  FACTORY_PLUGIN_ID,
  invokeFactoryRpc,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const SETTINGS_KEY = "@openkals:app-settings";
const SOURCE_FILE = "packages/app/src/composer/input/input.tsx";
const TEST_FILE = "packages/app/e2e/browser/software-factory-composer-focus-hint.local.spec.ts";
const MATRIX = [
  { name: "light-compact-14", theme: "light", width: 390, fontSize: 14 },
  { name: "light-compact-21", theme: "light", width: 390, fontSize: 21 },
  { name: "light-wide-14", theme: "light", width: 1280, fontSize: 14 },
  { name: "light-wide-21", theme: "light", width: 1280, fontSize: 21 },
  { name: "dark-compact-14", theme: "dark", width: 390, fontSize: 14 },
  { name: "dark-compact-21", theme: "dark", width: 390, fontSize: 21 },
  { name: "dark-wide-14", theme: "dark", width: 1280, fontSize: 14 },
  { name: "dark-wide-21", theme: "dark", width: 1280, fontSize: 21 },
] as const;

type SeedWorkspace = Awaited<ReturnType<typeof seedWorkspace>>;
type BoundaryClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type ComposerSample = Awaited<ReturnType<typeof inspectComposer>>;

interface EvidenceCell {
  surface: "workspace" | "factory";
  theme: "light" | "dark";
  width: number;
  fontSize: number;
  sample: ComposerSample;
  transitions?: Record<string, ComposerSample>;
  shortcutFocusObserved?: boolean;
  screenshotPath: string;
  screenshotSha256: string;
}

interface CleanupState {
  pluginRemoved: boolean;
  projectRemoved: boolean;
  configRestored: boolean;
  daemonLog: string | null;
  errors: string[];
}

function revision(root: string) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function hash(filename: string) {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function setAppearance(page: Page, theme: string, fontSize: number) {
  await page.evaluate(
    ({ key, nextTheme, nextFontSize }) => {
      const raw = localStorage.getItem(key);
      localStorage.setItem(
        key,
        JSON.stringify({
          ...(raw ? JSON.parse(raw) : {}),
          theme: nextTheme,
          uiBaseFontSize: nextFontSize,
        }),
      );
    },
    { key: SETTINGS_KEY, nextTheme: theme, nextFontSize: fontSize },
  );
}

async function inspectComposer(root: Locator) {
  const input = root.locator("textarea[data-composer-input]");
  await expect(input).toBeVisible();
  return root.evaluate((element) => {
    const textarea = element.querySelector("textarea[data-composer-input]");
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error("Composer textarea absent");
    const field = element.querySelector<HTMLElement>('[data-testid="composer-input-field"]');
    if (!field) throw new Error("Composer input field absent");
    const hintNode = element.querySelector<HTMLElement>('[data-testid="composer-focus-hint"]');
    const inputStyle = getComputedStyle(textarea);
    const placeholderStyle = getComputedStyle(textarea, "::placeholder");
    const fieldStyle = getComputedStyle(field);
    const rgb = (color: string) =>
      (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((channel) => Number(channel) / 255);
    const luminance = (color: string) =>
      rgb(color)
        .map((channel) =>
          channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
        )
        .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const foregroundLuminance = luminance(placeholderStyle.color);
    const backgroundLuminance = luminance(fieldStyle.backgroundColor);
    const placeholderContrast =
      (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
      (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
    const box = textarea.getBoundingClientRect();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas text measurement unavailable");
    context.font = placeholderStyle.font || inputStyle.font;
    const placeholderWidth = context.measureText(textarea.placeholder).width;
    const placeholderLeft = box.left + Number.parseFloat(inputStyle.paddingLeft);
    const placeholderRight = placeholderLeft + placeholderWidth;
    const hintBox = hintNode?.getBoundingClientRect() ?? null;
    const hintVisible =
      hintNode?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ?? false;
    return {
      placeholder: textarea.placeholder,
      placeholderColor: placeholderStyle.color,
      placeholderContrast,
      fieldBackground: fieldStyle.backgroundColor,
      fieldBorderWidths: [
        fieldStyle.borderTopWidth,
        fieldStyle.borderRightWidth,
        fieldStyle.borderBottomWidth,
        fieldStyle.borderLeftWidth,
      ],
      fieldBorderColors: [
        fieldStyle.borderTopColor,
        fieldStyle.borderRightColor,
        fieldStyle.borderBottomColor,
        fieldStyle.borderLeftColor,
      ],
      placeholderFont: context.font,
      inputDirection: inputStyle.direction,
      computedFontSize: inputStyle.fontSize,
      accessibilityLabel: textarea.getAttribute("aria-label"),
      editable: !textarea.disabled && !textarea.readOnly,
      value: textarea.value,
      placeholderWidth,
      placeholderLeft,
      placeholderRight,
      hintVisible,
      hintAriaHidden: hintNode?.getAttribute("aria-hidden") ?? null,
      hintLeft: hintBox?.left ?? null,
      inputRight: box.right,
      geometricOverlap: hintBox !== null && placeholderRight + 8 > hintBox.left,
      paintedOverlap: hintVisible && hintBox !== null && placeholderRight + 8 > hintBox.left,
    };
  });
}

async function captureWorkspaceCell(input: {
  page: Page;
  testInfo: TestInfo;
  workspaceId: string;
  theme: "light" | "dark";
}): Promise<EvidenceCell> {
  const { page, testInfo, workspaceId, theme } = input;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await gotoAppShell(page);
  await setAppearance(page, theme, 21);
  await gotoAppShell(page);
  const menu = page
    .getByRole("button", { name: "Open menu", exact: true })
    .filter({ visible: true });
  await expect(menu).toBeVisible();
  await menu.click();
  await waitForWorkspaceInSidebar(page, { serverId: getServerId(), workspaceId });
  await switchWorkspaceViaSidebar({ page, serverId: getServerId(), workspaceId });
  await expect(menu).toBeVisible();
  await menu.click();
  const close = page.getByTestId("sidebar-close");
  await expect(close).toBeVisible();
  await close.click();
  const root = page.getByTestId("message-input-root").filter({ visible: true }).first();
  await expect(root).toBeVisible();
  await page.evaluate(async () => document.fonts.ready);
  await expect.poll(async () => (await inspectComposer(root)).hintVisible).toBe(false);
  const sample = await inspectComposer(root);
  expect(sample.editable, "Ordinary workspace composer must be enabled").toBe(true);
  expect(sample.placeholder).not.toBe("");
  expect(sample.accessibilityLabel).not.toBe("");
  const textarea = root.locator("textarea[data-composer-input]");
  await textarea.focus();
  const focused = await inspectComposer(root);
  await textarea.fill("Checking input focus");
  const typing = await inspectComposer(root);
  await textarea.evaluate((element) => (element as HTMLTextAreaElement).blur());
  const typedBlurred = await inspectComposer(root);
  await textarea.fill("");
  await textarea.evaluate((element) => (element as HTMLTextAreaElement).blur());
  const cleared = await inspectComposer(root);
  expect(focused.hintVisible, "Focus hides supplemental hint").toBe(false);
  expect(typing.hintVisible, "Typing hides supplemental hint").toBe(false);
  expect(typedBlurred.hintVisible, "Text remains primary after blur").toBe(false);
  expect(cleared.placeholder).toBe(sample.placeholder);
  expect(cleared.accessibilityLabel).toBe(sample.accessibilityLabel);
  await page.keyboard.press("Meta+L");
  const shortcutFocusObserved = await textarea.evaluate(
    (element) => document.activeElement === element,
  );
  await textarea.evaluate((element) => (element as HTMLTextAreaElement).blur());
  const screenshotPath = testInfo.outputPath(`${theme}-workspace-compact-21.png`);
  const screenshot = await page.screenshot({ path: screenshotPath, fullPage: true });
  return {
    surface: "workspace",
    theme,
    width: 390,
    fontSize: 21,
    sample,
    shortcutFocusObserved,
    transitions: { focused, typing, typedBlurred, cleared },
    screenshotPath,
    screenshotSha256: createHash("sha256").update(screenshot).digest("hex"),
  };
}

async function captureFactoryCells(input: {
  page: Page;
  testInfo: TestInfo;
  workspaceId: string;
}): Promise<EvidenceCell[]> {
  const { page, testInfo, workspaceId } = input;
  const cells: EvidenceCell[] = [];
  for (const cell of MATRIX) {
    await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 844 : 900 });
    await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
    await setAppearance(page, cell.theme, cell.fontSize);
    if (cell.width === 390) {
      await openCompactBoundaryFactoryFloor({ page, serverId: getServerId(), workspaceId });
    } else {
      await openWorkspaceFactoryFloor(page, workspaceId);
    }
    const root = page.getByTestId("message-input-root").filter({ visible: true }).first();
    await expect(root).toBeVisible();
    await page.evaluate(async () => document.fonts.ready);
    const expectedHintVisible = cell.width !== 390 || cell.fontSize === 14;
    await expect
      .poll(async () => (await inspectComposer(root)).hintVisible)
      .toBe(expectedHintVisible);
    const sample = await inspectComposer(root);
    const screenshotPath = testInfo.outputPath(`${cell.name}-factory.png`);
    const screenshot = await page.screenshot({ path: screenshotPath, fullPage: true });
    cells.push({
      surface: "factory",
      ...cell,
      sample,
      screenshotPath,
      screenshotSha256: createHash("sha256").update(screenshot).digest("hex"),
    });
  }
  return cells;
}

async function cleanupBoundary(input: {
  client: BoundaryClient | null;
  workspace: SeedWorkspace | null;
  previousPluginsEnabled: boolean;
  daemonHome: string;
  testInfo: TestInfo;
  cleanup: CleanupState;
}): Promise<void> {
  const { client, workspace, previousPluginsEnabled, daemonHome, testInfo, cleanup } = input;
  if (client) {
    try {
      await client.removePlugin(FACTORY_PLUGIN_ID);
      cleanup.pluginRemoved = true;
    } catch (error) {
      cleanup.errors.push(`removePlugin: ${String(error)}`);
    }
    try {
      await client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled });
      cleanup.configRestored = true;
    } catch (error) {
      cleanup.errors.push(`restoreConfig: ${String(error)}`);
    }
    await client
      .close()
      .catch((error: unknown) => cleanup.errors.push(`closeClient: ${String(error)}`));
  }
  if (workspace && cleanup.pluginRemoved) {
    try {
      await workspace.client.removeProject(workspace.projectId);
      const remaining = await workspace.client.fetchWorkspaces();
      if (remaining.entries.some((entry) => entry.id === workspace.workspaceId)) {
        throw new Error("Workspace remains after public project removal");
      }
      await workspace.cleanup();
      cleanup.projectRemoved = true;
    } catch (error) {
      cleanup.errors.push(`removeWorkspace: ${String(error)}`);
    }
  } else if (workspace) {
    cleanup.errors.push("Preserved workspace: Factory plugin removal did not complete");
  }
  try {
    const logPath = testInfo.outputPath("isolated-daemon.log");
    await copyFile(path.join(daemonHome, "daemon.log"), logPath);
    cleanup.daemonLog = logPath;
  } catch (error) {
    cleanup.errors.push(`copyDaemonLog: ${String(error)}`);
  }
}

test("host composer focus hint remains legible across compact/high-text Factory and workspace views", async ({
  page,
}, testInfo: TestInfo) => {
  test.setTimeout(300_000);
  const hostRoot = path.resolve(__dirname, "../../../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const daemonHome = process.env.E2E_OPENKALS_HOME;
  if (!daemonHome) throw new Error("Isolated daemon home missing");
  const daemonPort = Number(getE2EDaemonPort());
  const manifestPath = testInfo.outputPath("composer-focus-hint-manifest.json");
  const manifest = {
    phase: "red-or-green",
    revision: { host: revision(hostRoot), plugin: revision(pluginRoot) },
    hashes: {
      source: await hash(path.join(hostRoot, SOURCE_FILE)),
      test: await hash(path.join(hostRoot, TEST_FILE)),
    },
    boundary: {
      daemonHome,
      daemonPort,
      workspaceId: null as string | null,
      factoryId: null as string | null,
      publicSnapshot: null as unknown,
      agentsBefore: [] as string[],
      agentsAfter: [] as string[],
      defaultPortAccesses: [] as string[],
    },
    cells: [] as EvidenceCell[],
    failure: null as string | null,
    cleanup: {
      pluginRemoved: false,
      projectRemoved: false,
      configRestored: false,
      daemonLog: null as string | null,
      errors: [] as string[],
    },
  };
  let workspace: SeedWorkspace | null = null;
  let client: BoundaryClient | null = null;
  let previousPluginsEnabled = false;
  let failure: unknown = null;
  const observePort = (url: string) => {
    if (new URL(url).port === "6767") manifest.boundary.defaultPortAccesses.push(url);
  };
  page.on("request", (request) => observePort(request.url()));
  page.on("websocket", (socket) => observePort(socket.url()));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("@openkals:focus-hint-initialized")) {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "light", uiBaseFontSize: 14 }),
      );
      sessionStorage.setItem("@openkals:focus-hint-initialized", "1");
    }
  });

  try {
    expect(daemonPort).not.toBe(6767);
    workspace = await seedWorkspace({ repoPrefix: "factory-composer-focus-hint-" });
    manifest.boundary.workspaceId = workspace.workspaceId;
    client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    previousPluginsEnabled = (await client.getDaemonConfig()).config.pluginsEnabled ?? false;
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    manifest.boundary.agentsBefore = (
      await workspace.client.fetchAgents({ scope: "active" })
    ).entries
      .map(({ agent }) => agent.id)
      .sort();

    for (const theme of ["light", "dark"] as const) {
      manifest.cells.push(
        await captureWorkspaceCell({ page, testInfo, workspaceId: workspace.workspaceId, theme }),
      );
    }

    // Public Factory forming snapshot, without accepting its plan or launching providers.
    await page.setViewportSize({ width: 1280, height: 900 });
    await openWorkspaceFactoryFloor(page, workspace.workspaceId);
    const settings = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as { ok: boolean; liveProviders: Array<{ provider: string }> };
    expect(settings.ok).toBe(true);
    const providerPool = settings.liveProviders.map((entry) => entry.provider);
    expect(providerPool.length).toBeGreaterThan(0);
    const started = await invokeFactoryRpc(client, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: "Build a compact task tracker for my team",
      packId: "software-application.v1",
      defaultMakerProvider: providerPool[0],
      providerPool,
    });
    if (!started.ok || !started.snapshot)
      throw new Error(started.message ?? "Factory start failed");
    expect(started.snapshot.status).toBe("forming");
    manifest.boundary.factoryId = started.snapshot.factoryId;
    manifest.boundary.publicSnapshot = {
      factoryId: started.snapshot.factoryId,
      revision: started.snapshot.revision,
      status: started.snapshot.status,
      pendingDecisionId: started.snapshot.pendingDecision?.id,
      tasks: started.snapshot.watch.tasks.map(({ id, agentId }) => ({
        id,
        agentId: agentId ?? null,
      })),
    };
    expect(started.snapshot.watch.tasks.every((task) => !task.agentId)).toBe(true);
    manifest.cells.push(
      ...(await captureFactoryCells({ page, testInfo, workspaceId: workspace.workspaceId })),
    );
    manifest.boundary.agentsAfter = (
      await workspace.client.fetchAgents({ scope: "active" })
    ).entries
      .map(({ agent }) => agent.id)
      .sort();
    expect(manifest.boundary.agentsAfter).toEqual(manifest.boundary.agentsBefore);

    expect(manifest.boundary.defaultPortAccesses).toEqual([]);
    // This is intentionally a RED/GREEN oracle over the observed high-text defect.
    for (const cell of manifest.cells) {
      const sample = cell.sample;
      expect(
        sample.placeholderContrast,
        `${cell.surface} ${cell.theme} ${cell.fontSize} placeholder contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(sample.fieldBorderWidths).toEqual(["1px", "1px", "1px", "1px"]);
      expect(sample.fieldBorderColors.every((color) => color !== sample.fieldBackground)).toBe(
        true,
      );
      expect(
        sample.paintedOverlap,
        `${cell.surface} ${cell.theme} ${cell.fontSize} placeholder/hint overlap`,
      ).toBe(false);
      if (sample.hintVisible) {
        expect(sample.hintAriaHidden).not.toBe("true");
      } else {
        expect(sample.hintAriaHidden).toBe("true");
      }
      if (cell.surface === "factory") {
        expect(
          sample.hintVisible,
          `${cell.theme} ${cell.width}/${cell.fontSize} measured hint eligibility`,
        ).toBe(cell.width !== 390 || cell.fontSize === 14);
      }
      if (cell.surface === "workspace") expect(sample.hintVisible).toBe(false);
    }
  } catch (error) {
    failure = error;
    manifest.failure = error instanceof Error ? error.message : String(error);
  } finally {
    await cleanupBoundary({
      client,
      workspace,
      previousPluginsEnabled,
      daemonHome,
      testInfo,
      cleanup: manifest.cleanup,
    });
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await testInfo.attach("composer-focus-hint-manifest", {
      path: manifestPath,
      contentType: "application/json",
    });
  }
  if (failure) throw failure;
  expect(manifest.cleanup.errors).toEqual([]);
});

test("agent composer input field stays visible in light and dark layouts", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const workspace = await seedWorkspace({ repoPrefix: "composer-visible-agent-" });
  const evidence: Array<{
    theme: "light" | "dark";
    width: number;
    fontSize: number;
    contrast: number;
    screenshotPath: string;
    screenshotSha256: string;
  }> = [];
  try {
    const agent = await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Composer visibility check",
    });
    await workspace.client.waitForAgentUpsert(
      agent.id,
      (snapshot) => snapshot.status === "idle",
      30_000,
    );
    const agentRoute = buildHostAgentDetailRoute(getServerId(), agent.id, workspace.workspaceId);
    await gotoAppShell(page);
    for (const theme of ["light", "dark"] as const) {
      for (const width of [1280, 390] as const) {
        for (const fontSize of [14, 21] as const) {
          await page.setViewportSize({ width: 1280, height: 900 });
          await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
          await setAppearance(page, theme, fontSize);
          await page.goto(agentRoute);
          await expect(
            page.getByTestId(`workspace-tab-agent_${agent.id}`).filter({ visible: true }).first(),
          ).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          const root = page.getByTestId("message-input-root").filter({ visible: true }).first();
          const sample = await inspectComposer(root);
          expect(sample.editable).toBe(true);
          expect(sample.placeholderContrast).toBeGreaterThanOrEqual(4.5);
          expect(sample.fieldBorderWidths).toEqual(["1px", "1px", "1px", "1px"]);
          expect(sample.fieldBorderColors.every((color) => color !== sample.fieldBackground)).toBe(
            true,
          );
          const screenshotPath = testInfo.outputPath(
            `agent-composer-${theme}-${width}-${fontSize}.png`,
          );
          const screenshot = await page.screenshot({ path: screenshotPath, fullPage: true });
          evidence.push({
            theme,
            width,
            fontSize,
            contrast: sample.placeholderContrast,
            screenshotPath,
            screenshotSha256: createHash("sha256").update(screenshot).digest("hex"),
          });
        }
      }
    }
    const manifestPath = testInfo.outputPath("agent-composer-visibility-manifest.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify({ agentId: agent.id, workspaceId: workspace.workspaceId, evidence }, null, 2)}\n`,
    );
    await testInfo.attach("agent-composer-visibility-manifest", {
      path: manifestPath,
      contentType: "application/json",
    });
  } finally {
    await workspace.cleanup();
  }
});
