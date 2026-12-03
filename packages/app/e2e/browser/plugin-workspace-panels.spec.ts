import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenter } from "../support/helpers/command-center";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { buildAgentRoute } from "../support/helpers/mock-agent";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import {
  closeMobileAgentSidebar,
  expectMobileAgentSidebarHidden,
} from "../support/helpers/sidebar";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const PLUGIN_ID = "workspace-panel-e2e";
const WIDE_VIEWPORT = { width: 1280, height: 900 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const TC120_SOURCE_FILES = [
  "packages/app/src/plugins/theme.ts",
  "packages/app/src/plugins/workspace-panels/panel.tsx",
  "packages/app/src/styles/theme.ts",
  "packages/app/e2e/browser/plugin-workspace-panels.spec.ts",
];

async function fileSha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

function isSettledWorkspaceUrl(url: URL): boolean {
  return url.pathname.includes("/workspace/") && !url.searchParams.has("open");
}

function pluginSource(): string {
  return `import React, { useRef } from "react";
import { Text, View } from "react-native";
import { useAgent, useWorkspace } from "@openkals/plugin";

function WorkspacePanel({ workspaceId, host, layout, theme }) {
  const workspace = useWorkspace(workspaceId, (value) => ({ id: value.id }));
  const renderCount = useRef(0);
  renderCount.current += 1;
  const textStyle = { color: theme.colors.foreground };
  return <View>
    <Text style={textStyle}>Workspace bridge {workspace?.id}</Text>
    <Text style={textStyle}>Workspace renders {renderCount.current}</Text>
    <Text style={textStyle}>Host {host.id}</Text>
    <Text style={textStyle}>Layout {layout.compact ? "compact" : "wide"}</Text>
    <View testID="plugin-theme-role-surface" style={{ backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderWidth: 1, padding: 12 }}>
      <Text testID="plugin-theme-role-text" style={{ color: theme.colors.foreground }}>Host theme roles</Text>
      <View testID="plugin-literal-color-surface" style={{ backgroundColor: "#7c3aed", padding: 4 }}>
        <Text testID="plugin-literal-color-text" style={{ color: "#ffffff" }}>Plugin-owned literal colors</Text>
      </View>
    </View>
  </View>;
}

function AgentPanel({ workspaceId, agentId, host, layout }) {
  const workspace = useWorkspace(workspaceId, (value) => ({ id: value.id }));
  const agent = useAgent(agentId, (value) => ({ id: value.id }));
  return <View><Text>Agent bridge {agent?.id}</Text><Text>Workspace {workspace?.id}</Text><Text>Host {host.id}</Text><Text>Layout {layout.compact ? "compact" : "wide"}</Text></View>;
}

function DirectCollisionSurface() {
  return <View><Text>Direct collision surface</Text></View>;
}

function SidebarCollisionSurface() {
  return <View><Text>Sidebar collision surface</Text></View>;
}

export default function contribute(plugin) {
  plugin.addSurface("collision", DirectCollisionSurface);
  plugin.addSurface("sidebar-destination", SidebarCollisionSurface);
  plugin.addSidebarItem({ id: "collision", title: "Collision sidebar", icon: "Blocks", surface: "sidebar-destination" });
  plugin.addWorkspacePanel({ id: "workspace", title: "Workspace inspector", icon: "PanelsTopLeft", context: "workspace", Component: WorkspacePanel });
  plugin.addWorkspacePanel({ id: "agent", title: "Agent inspector", icon: "PanelTop", context: "agent", Component: AgentPanel });
  plugin.addCommandCenterItem({ id: "global", title: "Plugin global action", icon: "Blocks", context: "global", onSelect() {} });
  plugin.addCommandCenterItem({ id: "surface", title: "Open direct collision surface", icon: "Blocks", context: "workspace", onSelect({ openSurface }) { openSurface("collision"); } });
  plugin.addCommandCenterItem({ id: "workspace", title: "Open plugin workspace", icon: "PanelsTopLeft", context: "workspace", onSelect({ openPanel }) { openPanel("workspace"); } });
  plugin.addCommandCenterItem({ id: "agent", title: "Open plugin agent", icon: "PanelTop", context: "agent", onSelect({ openPanel }) { openPanel("agent"); } });
  return () => {};
}`;
}

async function searchCommands(page: Page, query: string) {
  const panel = await openCommandCenter(page);
  await panel.getByTestId("command-center-input").fill(query);
  return panel;
}

async function expectCommandAvailable(page: Page, title: string): Promise<void> {
  const panel = await searchCommands(page, title);
  await expect(panel.getByRole("button", { name: title, exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
}

async function expectCommandUnavailable(page: Page, title: string): Promise<void> {
  const panel = await searchCommands(page, title);
  await expect(panel.getByRole("button", { name: title, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
}

async function runCommand(page: Page, title: string): Promise<void> {
  const panel = await searchCommands(page, title);
  await panel.getByRole("button", { name: title, exact: true }).click();
  await expect(panel).not.toBeVisible();
}

async function openCompactSidebar(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  await expect(page.getByTestId("sidebar-command-center-search")).toBeVisible();
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<{ path: string; sha256: string }> {
  const screenshot = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: screenshot });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
  return { path: screenshot, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function setPersistedTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.evaluate((nextTheme) => {
    const key = "@openkals:app-settings";
    const current = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...current, theme: nextTheme }));
  }, theme);
  await page.reload();
}

async function readPluginThemeColors(page: Page): Promise<{
  surface: string;
  border: string;
  text: string;
  literalSurface: string;
  literalText: string;
}> {
  const surface = page.getByTestId("plugin-theme-role-surface");
  const text = page.getByTestId("plugin-theme-role-text");
  const literalSurface = page.getByTestId("plugin-literal-color-surface");
  const literalText = page.getByTestId("plugin-literal-color-text");
  await expect(surface).toBeVisible();
  return {
    surface: await surface.evaluate((element) => getComputedStyle(element).backgroundColor),
    border: await surface.evaluate((element) => getComputedStyle(element).borderColor),
    text: await text.evaluate((element) => getComputedStyle(element).color),
    literalSurface: await literalSurface.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    literalText: await literalText.evaluate((element) => getComputedStyle(element).color),
  };
}

async function expectHostChromeHasNoActionFill(page: Page): Promise<void> {
  const chrome = page.locator(
    '[data-testid="workspace-tabs-row"], [data-testid^="workspace-tab-"], [data-testid^="workspace-pane-"]',
  );
  const visibleChrome = await chrome.evaluateAll((elements) =>
    elements
      .filter((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
      })
      .map((element) => ({
        testId: element.getAttribute("data-testid"),
        backgroundColor: getComputedStyle(element).backgroundColor,
      })),
  );
  expect(visibleChrome.length).toBeGreaterThan(0);
  for (const item of visibleChrome) {
    expect(
      ["rgb(245, 197, 24)", "rgb(255, 90, 31)"],
      `${item.testId} must not use the Lemon or Tangerine action fill`,
    ).not.toContain(item.backgroundColor);
  }
}

async function makeTc120Manifest(daemonPort: number, daemonHome: string) {
  const root = path.resolve(__dirname, "../../../..");
  return {
    test: "TC-120 third-party plugin theme isolation",
    completed: false,
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        TC120_SOURCE_FILES.map(async (file) => [file, await fileSha256(path.join(root, file))]),
      ),
    ),
    pluginSourceSha256: createHash("sha256").update(pluginSource()).digest("hex"),
    boundary: {
      daemonPort,
      daemonHome,
      viewport: WIDE_VIEWPORT,
      pluginId: PLUGIN_ID,
      projectId: null as string | null,
      workspaceId: null as string | null,
      providerAgentCount: null as number | null,
      previousPluginsEnabled: null as boolean | null,
      previousPluginsEnabledPresent: false,
    },
    stages: [] as Array<{
      theme: "light" | "dark";
      colors: Awaited<ReturnType<typeof readPluginThemeColors>>;
      screenshotPath: string;
      screenshotSha256: string;
    }>,
    cleanup: {
      pluginRemoved: false,
      pluginAbsentFromFreshClient: false,
      previousEffectivePluginStateRestored: false,
      rawPluginStateRestored: false,
      resultingPluginsEnabled: null as boolean | null,
      resultingPluginsEnabledPresent: false,
      projectRemoved: false,
      projectAbsentFromFreshClient: false,
      workspaceAbsentFromFreshClient: false,
      pluginDirectoryRemoved: false,
      projectDirectoryRemoved: false,
      daemonLogPath: null as string | null,
      daemonLogSha256: null as string | null,
      errors: [] as string[],
    },
    failure: null as string | null,
  };
}

type Tc120Manifest = Awaited<ReturnType<typeof makeTc120Manifest>>;
type Tc120Client = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type Tc120Workspace = Awaited<ReturnType<typeof seedWorkspace>>;

async function absentOnDisk(location: string): Promise<boolean> {
  try {
    await stat(location);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

async function cleanTc120(input: {
  manifest: Tc120Manifest;
  primaryClient: Tc120Client | null;
  workspace: Tc120Workspace | null;
  directory: string | null;
  daemonHome: string;
  testInfo: TestInfo;
  failure: unknown;
}): Promise<void> {
  const { manifest, primaryClient, workspace, directory, daemonHome, testInfo, failure } = input;
  async function clean(label: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      manifest.cleanup.errors.push(`${label}: ${String(error)}`);
    }
  }

  if (primaryClient) {
    await clean("remove plugin", async () => {
      const current = await primaryClient.getDaemonConfig();
      if (current.config.plugins?.[PLUGIN_ID]) await primaryClient.removePlugin(PLUGIN_ID);
      manifest.cleanup.pluginRemoved = true;
    });
    await clean("restore global plugin state", async () => {
      await primaryClient.patchDaemonConfig({
        pluginsEnabled: manifest.boundary.previousPluginsEnabled ?? false,
      });
    });
  }
  if (workspace) {
    await clean("remove project", async () => {
      const result = await workspace.client.removeProject(workspace.projectId);
      expect(result.removedWorkspaceIds).toContain(workspace.workspaceId);
      manifest.cleanup.projectRemoved = true;
    });
  }
  if (primaryClient) await clean("close primary client", () => primaryClient.close());
  if (workspace) await clean("close project client", () => workspace.client.close());

  await clean("verify public daemon state", async () => {
    const freshClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    try {
      const config = await freshClient.getDaemonConfig();
      manifest.cleanup.pluginAbsentFromFreshClient = !config.config.plugins?.[PLUGIN_ID];
      manifest.cleanup.resultingPluginsEnabled = config.config.pluginsEnabled ?? null;
      manifest.cleanup.resultingPluginsEnabledPresent = Object.hasOwn(
        config.config,
        "pluginsEnabled",
      );
      manifest.cleanup.previousEffectivePluginStateRestored =
        (config.config.pluginsEnabled === true) ===
        (manifest.boundary.previousPluginsEnabled === true);
      manifest.cleanup.rawPluginStateRestored =
        manifest.cleanup.resultingPluginsEnabled === manifest.boundary.previousPluginsEnabled &&
        manifest.cleanup.resultingPluginsEnabledPresent ===
          manifest.boundary.previousPluginsEnabledPresent;
      const projects = await freshClient.listProjects();
      const workspaces = await freshClient.fetchWorkspaces();
      manifest.cleanup.projectAbsentFromFreshClient = !projects.projects.some(
        (project) => project.projectId === manifest.boundary.projectId,
      );
      manifest.cleanup.workspaceAbsentFromFreshClient = !workspaces.entries.some(
        (entry) => entry.id === manifest.boundary.workspaceId,
      );
      expect(manifest.cleanup.pluginAbsentFromFreshClient).toBe(true);
      expect(manifest.cleanup.previousEffectivePluginStateRestored).toBe(true);
      expect(manifest.cleanup.projectAbsentFromFreshClient).toBe(true);
      expect(manifest.cleanup.workspaceAbsentFromFreshClient).toBe(true);
    } finally {
      await freshClient.close();
    }
  });
  if (directory) {
    await clean("remove plugin directory", async () => {
      if (!path.basename(directory).startsWith("openkals-plugin-theme-contract-e2e-")) {
        throw new Error(`Unexpected plugin fixture directory: ${directory}`);
      }
      await rm(directory, { recursive: true, force: true });
      manifest.cleanup.pluginDirectoryRemoved = await absentOnDisk(directory);
      expect(manifest.cleanup.pluginDirectoryRemoved).toBe(true);
    });
  }
  if (workspace) {
    await clean("remove project directory", async () => {
      if (!path.basename(workspace.repoPath).startsWith("plugin-theme-contract-")) {
        throw new Error(`Unexpected project fixture directory: ${workspace.repoPath}`);
      }
      await rm(workspace.repoPath, { recursive: true, force: true });
      manifest.cleanup.projectDirectoryRemoved = await absentOnDisk(workspace.repoPath);
      expect(manifest.cleanup.projectDirectoryRemoved).toBe(true);
    });
  }
  await clean("retain isolated daemon log", async () => {
    const logPath = testInfo.outputPath("tc-120-isolated-daemon.log");
    await copyFile(path.join(daemonHome, "daemon.log"), logPath);
    manifest.cleanup.daemonLogPath = logPath;
    manifest.cleanup.daemonLogSha256 = await fileSha256(logPath);
    await testInfo.attach("tc-120-isolated-daemon-log", {
      path: logPath,
      contentType: "text/plain",
    });
  });
  manifest.completed =
    failure === null &&
    manifest.stages.length === 2 &&
    manifest.cleanup.errors.length === 0 &&
    manifest.cleanup.pluginRemoved &&
    manifest.cleanup.pluginAbsentFromFreshClient &&
    manifest.cleanup.previousEffectivePluginStateRestored &&
    manifest.cleanup.projectRemoved &&
    manifest.cleanup.projectAbsentFromFreshClient &&
    manifest.cleanup.workspaceAbsentFromFreshClient &&
    manifest.cleanup.pluginDirectoryRemoved &&
    manifest.cleanup.projectDirectoryRemoved &&
    manifest.cleanup.daemonLogSha256 !== null;
  const manifestPath = testInfo.outputPath("tc-120-plugin-theme-manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await testInfo.attach("tc-120-plugin-theme-manifest", {
    path: manifestPath,
    contentType: "application/json",
  });
}

test.describe("plugin workspace panels and Command Center", () => {
  test.describe.configure({ timeout: 240_000 });

  test("keeps plugin-owned literal colors isolated from host theme roles", async ({
    page,
  }, testInfo) => {
    const daemonPort = Number(getE2EDaemonPort());
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    expect(daemonPort).not.toBe(6767);
    if (!daemonHome) throw new Error("Isolated E2E daemon home was not published");

    const manifest = await makeTc120Manifest(daemonPort, daemonHome);
    let directory: string | null = null;
    let primaryClient: Tc120Client | null = null;
    let workspace: Tc120Workspace | null = null;
    let failure: unknown = null;

    try {
      directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-theme-contract-e2e-"));
      primaryClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
      const previousConfig = await primaryClient.getDaemonConfig();
      manifest.boundary.previousPluginsEnabled = previousConfig.config.pluginsEnabled ?? null;
      manifest.boundary.previousPluginsEnabledPresent = Object.hasOwn(
        previousConfig.config,
        "pluginsEnabled",
      );
      expect(previousConfig.config.plugins?.[PLUGIN_ID]).toBeUndefined();
      workspace = await seedWorkspace({ repoPrefix: "plugin-theme-contract-" });
      manifest.boundary.projectId = workspace.projectId;
      manifest.boundary.workspaceId = workspace.workspaceId;
      await writeFile(
        path.join(directory, "openkals-plugin.json"),
        JSON.stringify({ id: PLUGIN_ID }),
      );
      await writeFile(path.join(directory, "index.tsx"), pluginSource());

      await primaryClient.patchDaemonConfig({ pluginsEnabled: true });
      await primaryClient.installDirectoryPlugin(directory);
      await page.setViewportSize(WIDE_VIEWPORT);
      await gotoAppShell(page);
      await setPersistedTheme(page, "light");
      await waitForWorkspaceInSidebar(page, {
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });
      await switchWorkspaceViaSidebar({
        page,
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });
      await runCommand(page, "Open plugin workspace");

      const light = await readPluginThemeColors(page);
      expect(light).toEqual({
        surface: "rgb(241, 244, 235)",
        border: "rgb(222, 227, 213)",
        text: "rgb(20, 18, 13)",
        literalSurface: "rgb(124, 58, 237)",
        literalText: "rgb(255, 255, 255)",
      });
      await expectHostChromeHasNoActionFill(page);
      const lightScreenshot = await capture(page, testInfo, "tc-120-plugin-theme-light");
      manifest.stages.push({
        theme: "light",
        colors: light,
        screenshotPath: lightScreenshot.path,
        screenshotSha256: lightScreenshot.sha256,
      });

      await setPersistedTheme(page, "dark");
      const dark = await readPluginThemeColors(page);
      expect(dark).toEqual({
        surface: "rgb(42, 37, 25)",
        border: "rgb(58, 54, 40)",
        text: "rgb(250, 253, 247)",
        literalSurface: light.literalSurface,
        literalText: light.literalText,
      });
      expect(dark.surface).not.toBe(light.surface);
      expect(dark.border).not.toBe(light.border);
      expect(dark.text).not.toBe(light.text);
      await expectHostChromeHasNoActionFill(page);
      const darkScreenshot = await capture(page, testInfo, "tc-120-plugin-theme-dark");
      manifest.stages.push({
        theme: "dark",
        colors: dark,
        screenshotPath: darkScreenshot.path,
        screenshotSha256: darkScreenshot.sha256,
      });
      manifest.boundary.providerAgentCount = (await workspace.client.fetchAgents()).entries.length;
      expect(manifest.boundary.providerAgentCount).toBe(0);
    } catch (error) {
      failure = error;
      manifest.failure = error instanceof Error ? error.message : String(error);
    } finally {
      await cleanTc120({
        manifest,
        primaryClient,
        workspace,
        directory,
        daemonHome,
        testInfo,
        failure,
      });
    }
    expect(manifest.cleanup.errors).toEqual([]);
    if (failure) throw failure;
    expect(manifest.completed).toBe(true);
  });

  test("follows workspace, agent, host, compact, and unavailable state", async ({
    page,
  }, testInfo) => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-workspace-panel-e2e-"));
    const primaryClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await primaryClient.getDaemonConfig();
    const primary = await seedWorkspace({ repoPrefix: "plugin-panel-primary-" });
    const secondaryDaemon = await startIsolatedHostDaemon("plugin-panel-secondary");
    const secondary = await seedWorkspace({
      repoPrefix: "plugin-panel-secondary-",
      port: secondaryDaemon.port,
    });
    await writeFile(
      path.join(directory, "openkals-plugin.json"),
      JSON.stringify({ id: PLUGIN_ID }),
    );
    await writeFile(path.join(directory, "index.tsx"), pluginSource());

    try {
      await primaryClient.patchDaemonConfig({ pluginsEnabled: true });
      await primaryClient.installDirectoryPlugin(directory);
      await page.setViewportSize(WIDE_VIEWPORT);
      await gotoAppShell(page);
      await addConnectedHostAndReload(page, {
        serverId: secondaryDaemon.serverId,
        label: "Secondary plugin host",
        port: secondaryDaemon.port,
        primaryLabel: "Primary plugin host",
      });
      await waitForWorkspaceInSidebar(page, {
        serverId: getServerId(),
        workspaceId: primary.workspaceId,
      });
      await waitForWorkspaceInSidebar(page, {
        serverId: secondaryDaemon.serverId,
        workspaceId: secondary.workspaceId,
      });

      await test.step("workspace context opens the real wide panel bridge", async () => {
        await switchWorkspaceViaSidebar({
          page,
          serverId: getServerId(),
          workspaceId: primary.workspaceId,
        });
        await expectCommandAvailable(page, "Plugin global action");
        await expectCommandAvailable(page, "Open plugin workspace");
        await expectCommandUnavailable(page, "Open plugin agent");
        await runCommand(page, "Open plugin workspace");
        await expect(page.getByText(`Workspace bridge ${primary.workspaceId}`)).toBeVisible();
        const renderCount = Number(
          (await page.getByText(/Workspace renders \d+/).textContent())?.split(" ").at(-1),
        );
        await primaryClient.setWorkspaceTitle(primary.workspaceId, "Unrelated title update");
        await expect(page.getByTestId("workspace-header-title")).toHaveText(
          "Unrelated title update",
        );
        expect(
          Number((await page.getByText(/Workspace renders \d+/).textContent())?.split(" ").at(-1)),
        ).toBe(renderCount);
        await expect(page.getByText(`Host ${getServerId()}`, { exact: true })).toBeVisible();
        await expect(page.getByText("Layout wide", { exact: true })).toBeVisible();
        await capture(page, testInfo, "plugin-workspace-panel-wide");
      });

      await test.step("direct and sidebar routes preserve same-id contribution kind", async () => {
        await runCommand(page, "Open direct collision surface");
        await expect(page.getByText("Direct collision surface", { exact: true })).toBeVisible();
        await expect(page.getByText("Sidebar collision surface", { exact: true })).toHaveCount(0);
        await page.getByTestId("plugin-surface-close").click();

        await page.getByTestId("sidebar-new").click();
        await page.getByTestId(`plugin-sidebar-${PLUGIN_ID}-collision`).click();
        await expect(page.getByText("Sidebar collision surface", { exact: true })).toBeVisible();
        await expect(page.getByText("Direct collision surface", { exact: true })).toHaveCount(0);
        await capture(page, testInfo, "plugin-surface-kind-collision");
        await page.getByTestId("plugin-surface-close").click();
      });

      await test.step("switching hosts removes commands from an uninstalled host", async () => {
        await switchWorkspaceViaSidebar({
          page,
          serverId: secondaryDaemon.serverId,
          workspaceId: secondary.workspaceId,
        });
        await expectCommandUnavailable(page, "Plugin global action");
        await expectCommandUnavailable(page, "Open plugin workspace");
      });

      await test.step("legacy sidebar URLs survive a full browser navigation", async () => {
        await page.goto(`/h/${encodeURIComponent(getServerId())}/plugin/${PLUGIN_ID}/collision`);
        await page.waitForURL(new RegExp(`/plugin/${PLUGIN_ID}/sidebar/collision(?:\\?.*)?$`));
        await expect(page.getByText("Sidebar collision surface", { exact: true })).toBeVisible();
      });

      await test.step("agent context opens the compact panel with synchronous snapshots", async () => {
        const agent = await primary.client.createAgent({
          provider: "mock",
          cwd: primary.repoPath,
          workspaceId: primary.workspaceId,
          title: "Plugin panel context agent",
          model: "ten-second-stream",
          modeId: "load-test",
        });
        await page.goto(buildAgentRoute(primary.workspaceId, agent.id));
        await page.waitForURL(isSettledWorkspaceUrl, { timeout: 60_000 });
        await page.setViewportSize(COMPACT_VIEWPORT);
        await openCompactSidebar(page);
        await runCommand(page, "Open plugin agent");
        await closeMobileAgentSidebar(page);
        await expectMobileAgentSidebarHidden(page);
        await expect(page.getByText(`Agent bridge ${agent.id}`)).toBeVisible();
        await expect(
          page.getByText(`Workspace ${primary.workspaceId}`, { exact: true }),
        ).toBeVisible();
        await expect(page.getByText(`Host ${getServerId()}`, { exact: true })).toBeVisible();
        await expect(page.getByText("Layout compact", { exact: true })).toBeVisible();
        await capture(page, testInfo, "plugin-agent-panel-compact");
      });

      await test.step("removing the active plugin renders the panel unavailable", async () => {
        await primaryClient.removePlugin(PLUGIN_ID);
        await expect(
          page.getByText("This plugin panel is unavailable.", { exact: true }),
        ).toBeVisible({
          timeout: 30_000,
        });
        await capture(page, testInfo, "plugin-panel-unavailable");
        await openCompactSidebar(page);
        await expectCommandUnavailable(page, "Open plugin agent");
      });
    } finally {
      await primaryClient.removePlugin(PLUGIN_ID).catch(() => undefined);
      await primaryClient
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await primaryClient.close().catch(() => undefined);
      await primary.cleanup().catch(() => undefined);
      await secondary.cleanup().catch(() => undefined);
      await secondaryDaemon.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  });
});
