import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import { openSettingsSection } from "../support/helpers/settings";
import {
  FACTORY_PLUGIN_ID,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";
import {
  auditQuietFactoryColorBudget,
  QUIET_FACTORY_LEMON_RGB,
  type QuietFactoryColorBudgetAudit,
} from "../support/helpers/quiet-factory-color-budget";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const WIDE_VIEWPORT = { width: 1280, height: 800 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };

interface NewFactoryTypographySample {
  kind: "form" | "control";
  label: string;
  fontFamily: string;
  fontSize: string;
}

interface NewFactoryAudit {
  theme: "light" | "dark";
  viewport: { width: number; height: number };
  backgroundColor: string;
  storedAppearance: { theme: string | null; uiBaseFontSize: number | null };
  instrumentSans: { check: boolean; loadedFaces: number };
  semanticOrder: string[];
  overflow: { innerWidth: number; scrollWidth: number; offscreenActions: string[] };
  typography: NewFactoryTypographySample[];
  colorBudget: QuietFactoryColorBudgetAudit;
}

interface HostChromeAudit {
  title: {
    color: string;
    backgroundColor: string;
    fontFamily: string;
    fontSize: string;
  };
  sidebar: {
    backgroundColor: string;
    fontFamily: string;
    fontSize: string;
  } | null;
}

interface AccentEvidenceFile {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
}

interface ReadyCleanupReceipt {
  pluginRemoved: boolean;
  configRestored: boolean;
  clientClosed: boolean;
  workspaceRemoved: boolean;
  daemonLog: { path: string; bytes: number; sha256: string } | null;
  errors: string[];
}

function fullRevision(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function sha256File(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function cleanupReadyBoundary(input: {
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
  workspace: Awaited<ReturnType<typeof seedWorkspace>>;
  previousPluginsEnabled: boolean;
  daemonHome: string;
  testInfo: TestInfo;
  receipt: ReadyCleanupReceipt;
}): Promise<void> {
  const { client, workspace, previousPluginsEnabled, daemonHome, testInfo, receipt } = input;
  try {
    await client.removePlugin(FACTORY_PLUGIN_ID);
    receipt.pluginRemoved = true;
  } catch (error) {
    receipt.errors.push(`removePlugin: ${String(error)}`);
  }
  try {
    await client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled });
    receipt.configRestored = true;
  } catch (error) {
    receipt.errors.push(`restoreConfig: ${String(error)}`);
  }
  try {
    await client.close();
    receipt.clientClosed = true;
  } catch (error) {
    receipt.errors.push(`closeClient: ${String(error)}`);
  }
  if (receipt.pluginRemoved) {
    try {
      await workspace.client.removeProject(workspace.projectId);
      const remaining = await workspace.client.fetchWorkspaces();
      if (remaining.entries.some((entry) => entry.id === workspace.workspaceId)) {
        throw new Error(`Workspace ${workspace.workspaceId} still exists after public removal`);
      }
      await workspace.cleanup();
      receipt.workspaceRemoved = true;
    } catch (error) {
      receipt.errors.push(`removeWorkspace: ${String(error)}`);
    }
  } else {
    receipt.errors.push("Workspace preserved because plugin removal failed");
  }
  try {
    const target = testInfo.outputPath("isolated-daemon.log");
    await copyFile(path.join(daemonHome, "daemon.log"), target);
    const contents = await readFile(target);
    receipt.daemonLog = {
      path: target,
      bytes: contents.length,
      sha256: createHash("sha256").update(contents).digest("hex"),
    };
  } catch (error) {
    receipt.errors.push(`copyDaemonLog: ${String(error)}`);
  }
}

async function captureAccentEvidence(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<AccentEvidenceFile> {
  const target = testInfo.outputPath(name);
  const body = await page.screenshot({ path: target, fullPage: true });
  await testInfo.attach(name, { body, contentType: "image/png" });
  return {
    name,
    path: target,
    bytes: body.length,
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}

async function newFactoryBackgroundColor(page: Page): Promise<string> {
  const root = page.getByTestId("factory-new-default").filter({ visible: true }).first();
  await expect(root).toBeVisible();
  return root.evaluate((element) => {
    let candidate: Element | null = element;
    while (candidate) {
      const value = getComputedStyle(candidate).backgroundColor;
      if (value !== "rgba(0, 0, 0, 0)" && value !== "transparent") return value;
      candidate = candidate.parentElement;
    }
    return getComputedStyle(document.body).backgroundColor;
  });
}

async function storedUiBaseFontSize(page: Page): Promise<number | null> {
  return page.evaluate((key) => {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize;
    return typeof value === "number" ? value : null;
  }, APP_SETTINGS_KEY);
}

async function newFactoryAudit(page: Page, theme: "light" | "dark"): Promise<NewFactoryAudit> {
  const root = page.getByTestId("factory-new-default").filter({ visible: true }).first();
  await expect(root).toBeVisible();
  const backgroundColor = await newFactoryBackgroundColor(page);
  const storedAppearance = await page.evaluate((key) => {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    return {
      theme: typeof parsed.theme === "string" ? parsed.theme : null,
      uiBaseFontSize: typeof parsed.uiBaseFontSize === "number" ? parsed.uiBaseFontSize : null,
    };
  }, APP_SETTINGS_KEY);
  const instrumentSans = await page.evaluate(async () => {
    await document.fonts.ready;
    return {
      check: document.fonts.check('14px "Instrument Sans"', "New Factory"),
      loadedFaces: [...document.fonts].filter(
        (face) =>
          face.family.replaceAll('"', "").trim() === "Instrument Sans" && face.status === "loaded",
      ).length,
    };
  });
  const semanticOrder = await root
    .locator('[data-testid], [aria-label], input, textarea, button, [role="button"]')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        const token =
          element.getAttribute("data-testid") ??
          element.getAttribute("aria-label") ??
          element.innerText.replace(/\s+/g, " ").trim();
        return token ? [token] : [];
      }),
    );
  const overflow = await root.evaluate((element) => ({
    innerWidth: window.innerWidth,
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    offscreenActions: [...element.querySelectorAll<HTMLElement>('button, [role="button"]')].flatMap(
      (action) => {
        const style = getComputedStyle(action);
        const bounds = action.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden" ||
          (bounds.left >= -1 && bounds.right <= window.innerWidth + 1)
        ) {
          return [];
        }
        return [
          action.getAttribute("aria-label")?.trim() ||
            action.innerText.replace(/\s+/g, " ").trim() ||
            action.getAttribute("data-testid") ||
            "unlabelled action",
        ];
      },
    ),
  }));
  const typography = await root
    .locator('input, textarea, button, [role="button"]')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        const form = element.matches("input, textarea");
        const textLeaf = form
          ? element
          : ([...element.querySelectorAll<HTMLElement>("*")]
              .toReversed()
              .find((candidate) => Boolean(candidate.textContent?.trim())) ?? element);
        const textStyle = getComputedStyle(textLeaf);
        const label =
          element.getAttribute("aria-label")?.trim() ||
          element.innerText.replace(/\s+/g, " ").trim() ||
          element.getAttribute("data-testid") ||
          element.tagName.toLowerCase();
        return [
          {
            kind: form ? ("form" as const) : ("control" as const),
            label,
            fontFamily: textStyle.fontFamily,
            fontSize: textStyle.fontSize,
          },
        ];
      }),
    );
  return {
    theme,
    viewport: await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
    backgroundColor,
    storedAppearance,
    instrumentSans,
    semanticOrder,
    overflow,
    typography,
    colorBudget: await auditQuietFactoryColorBudget(page),
  };
}

async function hostChromeAudit(page: Page, includeSidebar: boolean): Promise<HostChromeAudit> {
  const close = page.getByTestId("plugin-surface-close").filter({ visible: true }).first();
  await expect(close).toBeVisible();
  const header = close.locator("xpath=ancestor::*[.//*[normalize-space(text())='New Factory']][1]");
  const title = header.getByText("New Factory", { exact: true }).filter({ visible: true }).first();
  await expect(title).toBeVisible();
  const titleSample = await title.evaluate((element) => {
    const style = getComputedStyle(element);
    let candidate: Element | null = element;
    let backgroundColor = "transparent";
    while (candidate) {
      const value = getComputedStyle(candidate).backgroundColor;
      if (value !== "rgba(0, 0, 0, 0)" && value !== "transparent") {
        backgroundColor = value;
        break;
      }
      candidate = candidate.parentElement;
    }
    return {
      color: style.color,
      backgroundColor,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  });

  let sidebar: HostChromeAudit["sidebar"] = null;
  if (includeSidebar) {
    const sidebarNew = page.getByTestId("sidebar-new").filter({ visible: true }).first();
    await expect(sidebarNew).toBeVisible();
    sidebar = await sidebarNew.evaluate((element) => {
      let backgroundAncestor: Element | null = element;
      let backgroundColor = "transparent";
      while (backgroundAncestor) {
        const value = getComputedStyle(backgroundAncestor).backgroundColor;
        if (value !== "rgba(0, 0, 0, 0)" && value !== "transparent") {
          backgroundColor = value;
          break;
        }
        backgroundAncestor = backgroundAncestor.parentElement;
      }
      const textLeaf = [element, ...element.querySelectorAll<HTMLElement>("*")]
        .toReversed()
        .find((textCandidate) =>
          [...textCandidate.childNodes].some(
            (node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()),
          ),
        );
      if (!textLeaf) throw new Error("The visible sidebar New label is missing.");
      const style = getComputedStyle(textLeaf);
      return { backgroundColor, fontFamily: style.fontFamily, fontSize: style.fontSize };
    });
  }

  return { title: titleSample, sidebar };
}

function expectHostChromeTypography(audit: HostChromeAudit, uiBaseFontSize: 14 | 21): void {
  expect(audit.title.fontFamily).toContain("Instrument Sans");
  expect(audit.title.fontSize).toBe(`${uiBaseFontSize}px`);
  expect(audit.title.backgroundColor).not.toBe("transparent");
  if (audit.sidebar) {
    expect(audit.sidebar.fontFamily).toContain("Instrument Sans");
    expect(audit.sidebar.fontSize).toBe(`${uiBaseFontSize}px`);
    expect(audit.sidebar.backgroundColor).not.toBe("transparent");
  }
}

function expectNewFactoryAudit(audit: NewFactoryAudit, uiBaseFontSize: 14 | 21): void {
  expect(audit.storedAppearance).toEqual({ theme: "auto", uiBaseFontSize });
  expect(audit.instrumentSans.check).toBe(true);
  expect(audit.instrumentSans.loadedFaces).toBeGreaterThan(0);
  expect(audit.semanticOrder.length).toBeGreaterThan(0);
  expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.innerWidth + 1);
  expect(audit.overflow.offscreenActions).toEqual([]);
  expect(audit.typography.some((sample) => sample.kind === "form")).toBe(true);
  expect(audit.typography.some((sample) => sample.kind === "control")).toBe(true);
  expect(
    audit.typography.some(
      (sample) => sample.kind === "form" && sample.fontSize === `${uiBaseFontSize}px`,
    ),
  ).toBe(true);
  for (const sample of audit.typography) {
    expect(sample.fontFamily, `${sample.kind} ${sample.label}`).toContain("Instrument Sans");
  }
  expect(audit.colorBudget.lemon).toEqual([
    expect.objectContaining({
      label: "Continue",
      fill: QUIET_FACTORY_LEMON_RGB,
      disabled: false,
    }),
  ]);
  expect(audit.colorBudget.tangerine).toEqual([]);
}

function expectInitialNewFactoryAudit(audit: NewFactoryAudit): void {
  expect(audit.storedAppearance).toEqual({ theme: "auto", uiBaseFontSize: 14 });
  expect(audit.instrumentSans.check).toBe(true);
  expect(audit.instrumentSans.loadedFaces).toBeGreaterThan(0);
  expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.innerWidth + 1);
  expect(audit.overflow.offscreenActions).toEqual([]);
  expect(audit.typography.some((sample) => sample.kind === "form")).toBe(true);
  expect(audit.typography.some((sample) => sample.kind === "control")).toBe(true);
  for (const sample of audit.typography) {
    expect(sample.fontFamily, `${sample.kind} ${sample.label}`).toContain("Instrument Sans");
  }
  expect(audit.colorBudget.lemon).toHaveLength(0);
  expect(audit.colorBudget.tangerine).toEqual([]);
}

async function openDefaultNewFactory(page: Page): Promise<void> {
  await gotoAppShell(page);
  await waitForSidebarHydration(page);
  await page.getByTestId("sidebar-new").click();
  const newFactoryEntry = page.getByTestId("plugin-sidebar-software-factory-factory");
  await expect(newFactoryEntry).toBeVisible({ timeout: 30_000 });
  await newFactoryEntry.click();
  await expect(page.getByTestId("factory-new-default")).toBeVisible({ timeout: 30_000 });
}

async function populateReadyNewFactory(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: "Project name" }).fill("AccentBudget");
  await page.getByRole("textbox", { name: "Save in" }).fill("/tmp/openkals-tc101");
  await page
    .getByRole("textbox", { name: "Factory goal" })
    .fill("Build a compact task tracker for my team");
  await page.getByTestId("factory-template-browse").click();
  await page.getByRole("button", { name: "Advanced workflow editor" }).click();
  await expect(page.getByText("Saved workflows", { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId("factory-continue")).toBeEnabled({ timeout: 30_000 });
}

async function expectReadyNewFactoryState(page: Page): Promise<void> {
  await expect(
    page.getByTestId("factory-new-default").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Saved workflows", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("AccentBudget");
  await expect(page.getByRole("textbox", { name: "Save in" })).toHaveValue("/tmp/openkals-tc101");
  await expect(page.getByRole("textbox", { name: "What do you want to build?" })).toHaveValue(
    "Build a compact task tracker for my team",
  );
  await expect(page.getByTestId("factory-continue")).toBeEnabled();
}

async function expectNoRouteFallback(page: Page): Promise<void> {
  await expect(page.getByText("Welcome", { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(
    page.getByText("Open Project", { exact: true }).filter({ visible: true }),
  ).toHaveCount(0);
}

test.describe("Software Factory accent budget", () => {
  test.describe.configure({ timeout: 240_000 });

  test("keeps one Lemon action when the host composer and Factory page actions coexist", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-accent-budget-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();

    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
      await openWorkspaceFactoryFloor(page, workspace.workspaceId);

      const composer = page
        .locator("textarea[data-composer-input]")
        .filter({ visible: true })
        .first();
      await expect(composer).toBeEditable({ timeout: 30_000 });
      await expect(page.getByTestId("factory-composer-unavailable")).toHaveCount(0, {
        timeout: 30_000,
      });
      await composer.fill("Build a compact task tracker for my team");
      await page.getByRole("button", { name: "Send message", exact: true }).click();

      const factoryPrimary = page.getByRole("button", { name: "Prototype first", exact: true });
      await expect(factoryPrimary).toBeVisible({ timeout: 15_000 });

      await composer.fill("Also support keyboard navigation");
      await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();

      const screenshotPath = testInfo.outputPath("factory-accent-budget-collision.png");
      await page.screenshot({ path: screenshotPath, fullPage: true });
      await testInfo.attach("Factory composed accent budget", {
        path: screenshotPath,
        contentType: "image/png",
      });

      const budget = await auditQuietFactoryColorBudget(page);
      expect(budget.lemon).toEqual([
        expect.objectContaining({
          label: "Prototype first",
          fill: QUIET_FACTORY_LEMON_RGB,
          disabled: false,
        }),
      ]);
      expect(budget.tangerine).toEqual([]);
    } finally {
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });

  test("keeps Continue as the only brand-filled action when New Factory is ready", async ({
    page,
  }, testInfo) => {
    const hostRoot = path.resolve(__dirname, "../../../..");
    const pluginRoot = pairedFactoryPluginRoot();
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (!daemonHome) throw new Error("Isolated daemon home missing");
    const daemonPort = Number(getE2EDaemonPort());
    expect(daemonPort).not.toBe(6767);
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-tc101-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const evidencePath = testInfo.outputPath("new-factory-visual-evidence.json");
    const evidence = {
      schemaVersion: 2,
      completed: false,
      surface: "New Factory",
      source: {
        hostRevision: fullRevision(hostRoot),
        pluginRevision: fullRevision(pluginRoot),
        specSha256: await sha256File(
          path.join(
            hostRoot,
            "packages/app/e2e/browser/software-factory-accent-budget.local.spec.ts",
          ),
        ),
      },
      boundary: {
        daemonHome,
        daemonPort,
        pluginRoot,
        workspaceId: workspace.workspaceId,
        defaultPortAccesses: [] as string[],
        agentsBefore: [] as string[],
        agentsAfter: [] as string[],
      },
      initial: [] as NewFactoryAudit[],
      modes: [] as NewFactoryAudit[],
      hostChrome: null as Record<string, HostChromeAudit> | null,
      screenshots: [] as AccentEvidenceFile[],
      failure: null as string | null,
      cleanup: {
        pluginRemoved: false,
        configRestored: false,
        clientClosed: false,
        workspaceRemoved: false,
        daemonLog: null,
        errors: [] as string[],
      } as ReadyCleanupReceipt,
    };
    let failure: unknown = null;
    const observePort = (url: string) => {
      if (new URL(url).port === "6767") evidence.boundary.defaultPortAccesses.push(url);
    };
    page.on("request", (request) => observePort(request.url()));
    page.on("websocket", (socket) => observePort(socket.url()));

    await page.setViewportSize(WIDE_VIEWPORT);
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript((key) => {
      const marker = "@openkals:factory-accent-matrix-initialized";
      if (sessionStorage.getItem(marker)) return;
      const raw = localStorage.getItem(key);
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem(key, JSON.stringify({ ...current, theme: "auto", uiBaseFontSize: 14 }));
      sessionStorage.setItem(marker, "1");
    }, APP_SETTINGS_KEY);

    try {
      evidence.boundary.agentsBefore = (
        await workspace.client.fetchAgents({ scope: "active" })
      ).entries
        .map(({ agent }) => agent.id)
        .sort();
      expect(evidence.boundary.agentsBefore).toEqual([]);
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);

      await openDefaultNewFactory(page);
      await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("");
      await expect(page.getByRole("textbox", { name: "Factory goal" })).toHaveValue("");
      await expect(page.getByRole("button", { name: "Plan with me" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Just build" })).toBeDisabled();
      const initialWideLight = await newFactoryAudit(page, "light");
      expectInitialNewFactoryAudit(initialWideLight);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-initial-wide-light.png"),
      );
      await page.setViewportSize(COMPACT_VIEWPORT);
      const initialCompactLight = await newFactoryAudit(page, "light");
      expectInitialNewFactoryAudit(initialCompactLight);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-initial-compact-light.png"),
      );
      await page.emulateMedia({ colorScheme: "dark" });
      await expect
        .poll(() => newFactoryBackgroundColor(page), { timeout: 10_000 })
        .not.toBe(initialCompactLight.backgroundColor);
      const initialCompactDark = await newFactoryAudit(page, "dark");
      expectInitialNewFactoryAudit(initialCompactDark);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-initial-compact-dark.png"),
      );
      evidence.initial = [initialWideLight, initialCompactLight, initialCompactDark];
      await page.emulateMedia({ colorScheme: "light" });
      await expect
        .poll(() => newFactoryBackgroundColor(page), { timeout: 10_000 })
        .toBe(initialWideLight.backgroundColor);
      await page.setViewportSize(WIDE_VIEWPORT);
      await populateReadyNewFactory(page);
      const wideLightAudit = await newFactoryAudit(page, "light");
      expectNewFactoryAudit(wideLightAudit, 14);
      const wideLightHostChrome = await hostChromeAudit(page, true);
      expectHostChromeTypography(wideLightHostChrome, 14);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-wide-light.png"),
      );

      await page.setViewportSize(COMPACT_VIEWPORT);
      const compactLightAudit = await newFactoryAudit(page, "light");
      expectNewFactoryAudit(compactLightAudit, 14);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-compact-light.png"),
      );

      const preservedPathname = new URL(page.url()).pathname;
      await expectReadyNewFactoryState(page);

      await page.emulateMedia({ colorScheme: "dark" });
      await expect
        .poll(() => newFactoryBackgroundColor(page), { timeout: 10_000 })
        .not.toBe(compactLightAudit.backgroundColor);
      const compactDarkAudit = await newFactoryAudit(page, "dark");
      expectNewFactoryAudit(compactDarkAudit, 14);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-compact-dark.png"),
      );
      await expect.poll(() => new URL(page.url()).pathname).toBe(preservedPathname);
      await expectReadyNewFactoryState(page);
      await expectNoRouteFallback(page);

      await page.setViewportSize(WIDE_VIEWPORT);
      const wideDarkAudit = await newFactoryAudit(page, "dark");
      expectNewFactoryAudit(wideDarkAudit, 14);
      const wideDarkHostChrome = await hostChromeAudit(page, true);
      expectHostChromeTypography(wideDarkHostChrome, 14);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-wide-dark.png"),
      );
      expect(wideDarkHostChrome.title.backgroundColor).not.toBe(
        wideLightHostChrome.title.backgroundColor,
      );
      expect(wideDarkHostChrome.title.color).not.toBe(wideLightHostChrome.title.color);
      expect(wideDarkHostChrome.sidebar?.backgroundColor).not.toBe(
        wideLightHostChrome.sidebar?.backgroundColor,
      );

      const normalModes = [wideLightAudit, compactLightAudit, compactDarkAudit, wideDarkAudit];
      for (const mode of normalModes) {
        expect(mode.semanticOrder).toEqual(wideLightAudit.semanticOrder);
      }

      await openSettings(page);
      await openSettingsSection(page, "appearance");
      const fontSizeInput = page.getByLabel("Size", { exact: true });
      await fontSizeInput.fill("21");
      await fontSizeInput.press("Tab");
      await expect(fontSizeInput).toHaveValue("21");
      await expect.poll(() => storedUiBaseFontSize(page)).toBe(21);
      await page.goBack();
      await expect.poll(() => new URL(page.url()).pathname).toBe(preservedPathname);
      await expectReadyNewFactoryState(page);
      await expectNoRouteFallback(page);
      const liveDarkHighTextAudit = await newFactoryAudit(page, "dark");
      expectNewFactoryAudit(liveDarkHighTextAudit, 21);
      expect(liveDarkHighTextAudit.semanticOrder).toEqual(wideDarkAudit.semanticOrder);
      const liveDarkHighTextHostChrome = await hostChromeAudit(page, true);
      expectHostChromeTypography(liveDarkHighTextHostChrome, 21);

      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize(COMPACT_VIEWPORT);
      await expect
        .poll(() => newFactoryBackgroundColor(page), { timeout: 10_000 })
        .not.toBe(wideDarkAudit.backgroundColor);
      await expectReadyNewFactoryState(page);
      const lightHighTextAudit = await newFactoryAudit(page, "light");
      expectNewFactoryAudit(lightHighTextAudit, 21);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-ready-accent-budget.png"),
      );

      await page.emulateMedia({ colorScheme: "dark" });
      await expect
        .poll(() => newFactoryBackgroundColor(page), { timeout: 10_000 })
        .not.toBe(lightHighTextAudit.backgroundColor);
      const darkHighTextAudit = await newFactoryAudit(page, "dark");
      expectNewFactoryAudit(darkHighTextAudit, 21);
      const darkHighTextHostChrome = await hostChromeAudit(page, false);
      expectHostChromeTypography(darkHighTextHostChrome, 21);
      expect(darkHighTextAudit.semanticOrder).toEqual(lightHighTextAudit.semanticOrder);
      evidence.screenshots.push(
        await captureAccentEvidence(page, testInfo, "new-factory-ready-accent-budget-dark.png"),
      );
      evidence.modes = [
        ...normalModes,
        liveDarkHighTextAudit,
        lightHighTextAudit,
        darkHighTextAudit,
      ];
      evidence.hostChrome = {
        wideLight: wideLightHostChrome,
        wideDark: wideDarkHostChrome,
        wideDarkLiveHighText: liveDarkHighTextHostChrome,
        compactDarkHighText: darkHighTextHostChrome,
      };
      evidence.boundary.agentsAfter = (
        await workspace.client.fetchAgents({ scope: "active" })
      ).entries
        .map(({ agent }) => agent.id)
        .sort();
      expect(evidence.boundary.agentsAfter).toEqual(evidence.boundary.agentsBefore);
      expect(evidence.boundary.defaultPortAccesses).toEqual([]);
      expect(evidence.screenshots).toHaveLength(9);
      expect(evidence.initial).toHaveLength(3);
      expect(evidence.modes).toHaveLength(7);
    } catch (error) {
      failure = error;
      evidence.failure = error instanceof Error ? error.message : String(error);
    } finally {
      await cleanupReadyBoundary({
        client,
        workspace,
        previousPluginsEnabled: previousConfig.config.pluginsEnabled ?? false,
        daemonHome,
        testInfo,
        receipt: evidence.cleanup,
      });
      evidence.completed =
        failure === null &&
        evidence.screenshots.length === 9 &&
        evidence.initial.length === 3 &&
        evidence.modes.length === 7 &&
        evidence.boundary.defaultPortAccesses.length === 0 &&
        evidence.cleanup.errors.length === 0 &&
        evidence.cleanup.pluginRemoved &&
        evidence.cleanup.configRestored &&
        evidence.cleanup.clientClosed &&
        evidence.cleanup.workspaceRemoved &&
        evidence.cleanup.daemonLog !== null;
      await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      await testInfo.attach("New Factory visual evidence", {
        path: evidencePath,
        contentType: "application/json",
      });
    }
    if (failure) throw failure;
    expect(evidence.cleanup.errors).toEqual([]);
    expect(evidence.completed).toBe(true);
  });
});
