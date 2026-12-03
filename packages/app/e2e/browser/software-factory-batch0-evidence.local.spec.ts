import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import {
  FACTORY_PLUGIN_ID,
  openFactoryFloor,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openAddHostFlow, openSettingsSection } from "../support/helpers/settings";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";
import {
  auditQuietFactoryColorBudget,
  QUIET_FACTORY_LEMON_RGB,
} from "../support/helpers/quiet-factory-color-budget";

const WIDE_VIEWPORT = { width: 1280, height: 900 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const INK_RGB = "rgb(20, 18, 13)";
const APP_SETTINGS_KEY = "@openkals:app-settings";

interface AccentAction {
  label: string;
  fill: string;
  text: string;
}

interface SurfaceStyle {
  backgroundColor: string;
  borderRadius: string;
  boxShadow: string;
}

interface FocusStyle {
  outlineColor: string;
  outlineOffset: string;
  outlineStyle: string;
  outlineWidth: string;
}

interface EvidenceManifest {
  completed: boolean;
  environment: {
    capturedAt: string;
    reducedMotion: boolean;
    daemonPort: string;
    pluginRoot: string;
    hostSource: SourceSnapshot;
    pluginSource: SourceSnapshot;
  };
  screenshots: string[];
  audits: Record<string, unknown>;
}

interface SourceSnapshot {
  revision: string;
  dirty: boolean;
}

function sourceSnapshot(root: string): SourceSnapshot {
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    dirty:
      execFileSync("git", ["status", "--short"], { cwd: root, encoding: "utf8" }).trim().length > 0,
  };
}

async function capture(page: Page, testInfo: TestInfo, manifest: EvidenceManifest, name: string) {
  const filename = `${name}.png`;
  const screenshot = testInfo.outputPath(filename);
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
  manifest.screenshots.push(screenshot);
}

async function setAppearance(
  page: Page,
  appearance: { theme: "auto" | "light" | "dark"; uiBaseFontSize: number },
) {
  await page.evaluate(
    ({ key, next }) => {
      const raw = localStorage.getItem(key);
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem(key, JSON.stringify({ ...current, ...next }));
    },
    { key: APP_SETTINGS_KEY, next: appearance },
  );
  await page.reload();
}

async function prepareFactoryChoice(page: Page) {
  const composer = page.locator("textarea[data-composer-input]").filter({ visible: true }).first();
  await expect(composer).toBeEditable({ timeout: 30_000 });
  await expect(page.getByTestId("factory-composer-unavailable")).toHaveCount(0, {
    timeout: 30_000,
  });
  await composer.fill("Build a compact task tracker for my team");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByRole("button", { name: "Prototype first", exact: true })).toBeVisible({
    timeout: 15_000,
  });
}

async function openEvidenceFactoryFloor(page: Page, serverId: string, workspaceId: string) {
  await gotoAppShell(page);
  await waitForWorkspaceInSidebar(page, { serverId, workspaceId });
  await switchWorkspaceViaSidebar({ page, serverId, workspaceId });
  await openFactoryFloor(page);
}

async function openEvidenceWorkspaceContextMenu(page: Page, serverId: string, workspaceId: string) {
  const workspaceKey = `${serverId}:${workspaceId}`;
  const row = page.getByTestId(`sidebar-workspace-row-${workspaceKey}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const bounds = await row.boundingBox();
  if (!bounds) throw new Error(`Could not measure workspace row ${workspaceKey}`);
  await page.mouse.click(bounds.x + Math.min(60, bounds.width / 2), bounds.y + bounds.height / 2, {
    button: "right",
  });
  await expect(page.getByTestId(`sidebar-workspace-context-menu-${workspaceKey}`)).toBeVisible({
    timeout: 10_000,
  });
}

async function accentActions(page: Page): Promise<AccentAction[]> {
  const budget = await auditQuietFactoryColorBudget(page);
  return [...budget.lemon, ...budget.tangerine];
}

async function surfaceStyle(locator: Locator): Promise<SurfaceStyle> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
    };
  });
}

async function focusStyle(locator: Locator): Promise<FocusStyle> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });
}

async function focusWithKeyboard(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await page.keyboard.press("Tab");
    if (
      await target.evaluate(
        (element) => element === document.activeElement || element.contains(document.activeElement),
      )
    ) {
      return;
    }
  }
  throw new Error("Theme trigger was not reachable in 50 keyboard Tab presses");
}

async function pageBackground(page: Page): Promise<string> {
  return page
    .getByTestId("workspace-header-title")
    .filter({ visible: true })
    .first()
    .evaluate((title) => {
      let candidate: Element | null = title;
      while (candidate) {
        const value = getComputedStyle(candidate).backgroundColor;
        if (value !== "rgba(0, 0, 0, 0)" && value !== "transparent") return value;
        candidate = candidate.parentElement;
      }
      for (const root of [document.body, document.documentElement]) {
        const value = getComputedStyle(root).backgroundColor;
        if (value !== "rgba(0, 0, 0, 0)" && value !== "transparent") return value;
      }
      return "transparent";
    });
}

async function horizontalOverflow(page: Page) {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));
}

async function actionReachabilityAboveComposer(page: Page, action: Locator) {
  await action.scrollIntoViewIfNeeded();
  const composer = page.getByTestId("factory-floor-composer").filter({ visible: true }).first();
  await expect(composer).toBeVisible();
  const [actionBox, composerBox] = await Promise.all([
    action.boundingBox(),
    composer.boundingBox(),
  ]);
  if (!actionBox || !composerBox) throw new Error("Factory action or composer has no layout box");
  const hitTestable = await action.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const points = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + rect.width / 2, rect.bottom - 1],
    ];
    return points.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit === element || (hit instanceof Node && element.contains(hit));
    });
  });
  return {
    action: actionBox,
    composer: composerBox,
    hitTestable,
    clearsComposer: actionBox.y + actionBox.height <= composerBox.y + 1,
  };
}

test.describe("Software Factory Batch 0 evidence", () => {
  test.describe.configure({ timeout: 300_000 });

  test("captures the core visual and accessibility matrix on an isolated local Factory", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const serverId = `srv_factory_evidence_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const daemon = await startIsolatedHostDaemon(serverId);
    const workspace = await seedWorkspace({
      repoPrefix: "quiet-factory-evidence-",
      port: daemon.port,
    });
    let client = await connectNewWorkspaceDaemonClient({ port: daemon.port, ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const hostRoot = path.resolve(__dirname, "../../../..");
    const manifest: EvidenceManifest = {
      completed: false,
      environment: {
        capturedAt: new Date().toISOString(),
        reducedMotion: false,
        daemonPort: String(daemon.port),
        pluginRoot,
        hostSource: sourceSnapshot(hostRoot),
        pluginSource: sourceSnapshot(pluginRoot),
      },
      screenshots: [],
      audits: {},
    };

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(WIDE_VIEWPORT);
    await page.addInitScript(
      ({ host, key, preferences }) => {
        localStorage.setItem("@openkals:e2e", "1");
        localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
        localStorage.removeItem("@openkals:settings");
        localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));

        const marker = "@openkals:quiet-factory-evidence-initialized";
        if (sessionStorage.getItem(marker)) return;
        const raw = localStorage.getItem(key);
        const current = raw ? JSON.parse(raw) : {};
        localStorage.setItem(
          key,
          JSON.stringify({ ...current, theme: "light", uiBaseFontSize: 14 }),
        );
        sessionStorage.setItem(marker, "1");
      },
      {
        host: buildSeededHost({
          serverId,
          endpoint: `127.0.0.1:${daemon.port}`,
          label: "Factory evidence host",
          nowIso: new Date().toISOString(),
        }),
        key: APP_SETTINGS_KEY,
        preferences: buildCreateAgentPreferences(),
      },
    );

    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);

      manifest.environment.reducedMotion = await page.evaluate(
        () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      );

      await openEvidenceFactoryFloor(page, serverId, workspace.workspaceId);
      await prepareFactoryChoice(page);
      manifest.audits.wideLightFactoryAccents = await accentActions(page);
      manifest.audits.wideLightBackground = await pageBackground(page);
      await capture(page, testInfo, manifest, "wide-light-factory-reduced-motion");

      await page.addStyleTag({
        content: "html { filter: grayscale(1) !important; }",
      });
      await capture(page, testInfo, manifest, "wide-light-factory-grayscale");
      await page
        .locator("style")
        .filter({ hasText: "filter: grayscale(1)" })
        .evaluateAll((styles) => {
          for (const style of styles) style.remove();
        });

      await openEvidenceWorkspaceContextMenu(page, serverId, workspace.workspaceId);
      const workspaceMenu = page
        .locator(
          '[data-menu-surface="true"][data-testid^="sidebar-workspace-context-menu-"]:visible',
        )
        .first();
      manifest.audits.wideLightWorkspaceMenu = await surfaceStyle(workspaceMenu);
      await capture(page, testInfo, manifest, "wide-light-workspace-menu");
      await page
        .getByTestId(`sidebar-workspace-context-menu-${serverId}:${workspace.workspaceId}-backdrop`)
        .click();

      await openSettings(page);
      await openSettingsSection(page, "appearance");
      manifest.audits.wideLightSettingsAccents = await accentActions(page);
      await capture(page, testInfo, manifest, "wide-light-settings");

      const themeTrigger = page.getByLabel("Theme: Light", { exact: true });
      await focusWithKeyboard(page, themeTrigger);
      manifest.audits.themeTriggerFocus = await focusStyle(themeTrigger);
      await capture(page, testInfo, manifest, "wide-light-settings-keyboard-focus");
      await page.keyboard.press("Enter");
      const themeMenu = page.locator('[data-menu-surface="true"]:visible').last();
      await expect(themeMenu).toBeVisible();
      const focusedMenuItem = themeMenu.locator('[data-menu-item="true"]:focus').first();
      await expect(focusedMenuItem).toBeVisible();
      manifest.audits.keyboardThemeMenu = await surfaceStyle(themeMenu);
      manifest.audits.keyboardMenuItemFocus = await focusStyle(focusedMenuItem);
      await capture(page, testInfo, manifest, "wide-light-settings-theme-menu-keyboard");
      await page.keyboard.press("Escape");

      const fontSizeInput = page.getByLabel("Size", { exact: true });
      await fontSizeInput.fill("21");
      await fontSizeInput.press("Tab");
      await expect(fontSizeInput).toHaveValue("21");
      await expect(page.getByText("Theme", { exact: true }).first()).toHaveCSS("font-size", "18px");
      manifest.audits.wideLightHighTextOverflow = await horizontalOverflow(page);
      await capture(page, testInfo, manifest, "wide-light-settings-high-text");

      await openAddHostFlow(page);
      const wideDialog = page.getByRole("dialog");
      await expect(wideDialog).toBeVisible();
      manifest.audits.wideLightAddConnectionDialog = await surfaceStyle(wideDialog);
      await capture(page, testInfo, manifest, "wide-light-add-connection-dialog");
      await page.keyboard.press("Escape");
      await expect(wideDialog).not.toBeVisible();

      await setAppearance(page, { theme: "dark", uiBaseFontSize: 14 });
      await expect(page.getByTestId("settings-sidebar")).toBeVisible();
      await openSettingsSection(page, "appearance");
      manifest.audits.wideDarkSettingsAccents = await accentActions(page);
      await capture(page, testInfo, manifest, "wide-dark-settings");

      await openEvidenceFactoryFloor(page, serverId, workspace.workspaceId);
      await prepareFactoryChoice(page);
      manifest.audits.wideDarkFactoryAccents = await accentActions(page);
      manifest.audits.wideDarkBackground = await pageBackground(page);
      await capture(page, testInfo, manifest, "wide-dark-factory-reduced-motion");

      await page.setViewportSize(COMPACT_VIEWPORT);
      manifest.audits.compactDarkFactoryAccents = await accentActions(page);
      await capture(page, testInfo, manifest, "compact-dark-factory-reduced-motion");

      await setAppearance(page, { theme: "light", uiBaseFontSize: 21 });
      await prepareFactoryChoice(page);
      manifest.audits.compactLightHighTextFactoryAccents = await accentActions(page);
      manifest.audits.compactLightHighTextOverflow = await horizontalOverflow(page);
      await capture(page, testInfo, manifest, "compact-light-factory-high-text-reduced-motion");

      const finalFactoryChoice = page.getByRole("button", {
        name: "Build, then change",
        exact: true,
      });
      manifest.audits.compactLightFinalFactoryChoiceReachability =
        await actionReachabilityAboveComposer(page, finalFactoryChoice);
      await capture(page, testInfo, manifest, "compact-light-factory-high-text-scrolled-bottom");

      await page.goto("/settings");
      await expect(page.getByTestId("settings-sidebar")).toBeVisible();
      await capture(page, testInfo, manifest, "compact-light-settings-navigation-high-text");
      await openSettingsSection(page, "appearance");
      manifest.audits.compactLightSettingsAccents = await accentActions(page);
      manifest.audits.compactLightSettingsHighTextOverflow = await horizontalOverflow(page);
      await capture(page, testInfo, manifest, "compact-light-settings-appearance-high-text");

      await page.goto("/settings");
      await expect(page.getByTestId("settings-sidebar")).toBeVisible();
      await openAddHostFlow(page);
      await expect(page.getByText("Add connection", { exact: true })).toBeVisible();
      await capture(page, testInfo, manifest, "compact-light-add-connection-sheet-high-text");

      await page.keyboard.press("Escape");
      await page.setViewportSize(WIDE_VIEWPORT);
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await setAppearance(page, { theme: "auto", uiBaseFontSize: 21 });
      manifest.audits.preRestartStoredAppearance = await page.evaluate((key) => {
        const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
        return { theme: stored.theme, uiBaseFontSize: stored.uiBaseFontSize };
      }, APP_SETTINGS_KEY);
      await openEvidenceFactoryFloor(page, serverId, workspace.workspaceId);
      const pidBeforeRestart = daemon.getPid();
      const restartStartedAt = Date.now();
      await client.close().catch(() => undefined);
      await daemon.restart();
      const pidAfterRestart = daemon.getPid();
      client = await connectNewWorkspaceDaemonClient({ port: daemon.port, ownProjects: false });
      manifest.audits.daemonRestart = {
        pidBeforeRestart,
        pidAfterRestart,
        restartStartedAt,
      };

      await page.reload();
      await expect(
        page.getByTestId(`sidebar-workspace-row-${serverId}:${workspace.workspaceId}`),
      ).toBeVisible({ timeout: 60_000 });
      await page.goto("/settings");
      await expect(page.getByTestId("settings-sidebar")).toBeVisible();
      await openSettingsSection(page, "appearance");
      await expect(page.getByLabel("Theme: System", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Size", { exact: true })).toHaveValue("21");

      await openEvidenceFactoryFloor(page, serverId, workspace.workspaceId);
      await prepareFactoryChoice(page);
      await page.setViewportSize(COMPACT_VIEWPORT);
      manifest.audits.postRestartFactoryAccents = await accentActions(page);
      manifest.audits.postRestartHighTextOverflow = await horizontalOverflow(page);
      await capture(page, testInfo, manifest, "compact-light-factory-post-daemon-restart");

      const daemonLogPath = path.join(daemon.openkalsHome, "daemon.log");
      const daemonLog = await readFile(daemonLogPath, "utf8");
      const daemonLogLines = daemonLog.trimEnd().split("\n");
      const daemonLogEntries = daemonLogLines.flatMap((line): Record<string, unknown>[] => {
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
      const rendererReconnectCount = daemonLogEntries.filter(
        (entry) =>
          typeof entry.time === "number" &&
          entry.time >= restartStartedAt &&
          entry.resumed === true &&
          typeof entry.userAgent === "string",
      ).length;
      const daemonLogExcerpt = daemonLogLines.slice(-120).join("\n");
      const restartLogPath = testInfo.outputPath("post-restart-daemon-log.txt");
      await writeFile(restartLogPath, `${daemonLogExcerpt}\n`);
      await testInfo.attach("Post-restart isolated daemon log", {
        path: restartLogPath,
        contentType: "text/plain",
      });
      manifest.audits.daemonLog = {
        path: daemonLogPath,
        lineCount: daemonLogLines.length,
        fatalLineCount: daemonLogLines.filter((line) => /\b(fatal|panic)\b/i.test(line)).length,
        rendererReconnectCount,
      };

      const wideLightFactory = manifest.audits.wideLightFactoryAccents as AccentAction[];
      const wideDarkFactory = manifest.audits.wideDarkFactoryAccents as AccentAction[];
      const compactDarkFactory = manifest.audits.compactDarkFactoryAccents as AccentAction[];
      const compactLightFactory = manifest.audits
        .compactLightHighTextFactoryAccents as AccentAction[];
      const postRestartFactory = manifest.audits.postRestartFactoryAccents as AccentAction[];
      const menuStyle = manifest.audits.wideLightWorkspaceMenu as SurfaceStyle;
      const keyboardMenuStyle = manifest.audits.keyboardThemeMenu as SurfaceStyle;
      const keyboardMenuFocus = manifest.audits.keyboardMenuItemFocus as FocusStyle;
      const wideHighText = manifest.audits.wideLightHighTextOverflow as {
        innerWidth: number;
        scrollWidth: number;
      };
      const compactFactoryHighText = manifest.audits.compactLightHighTextOverflow as {
        innerWidth: number;
        scrollWidth: number;
      };
      const compactSettingsHighText = manifest.audits.compactLightSettingsHighTextOverflow as {
        innerWidth: number;
        scrollWidth: number;
      };
      const finalFactoryChoiceReachability = manifest.audits
        .compactLightFinalFactoryChoiceReachability as {
        hitTestable: boolean;
        clearsComposer: boolean;
      };

      expect(manifest.environment.reducedMotion).toBe(true);
      expect(manifest.audits.wideLightSettingsAccents).toEqual([]);
      expect(manifest.audits.wideDarkSettingsAccents).toEqual([]);
      expect(manifest.audits.compactLightSettingsAccents).toEqual([]);
      for (const actions of [
        wideLightFactory,
        wideDarkFactory,
        compactDarkFactory,
        compactLightFactory,
        postRestartFactory,
      ]) {
        expect(actions).toEqual([
          expect.objectContaining({
            fill: QUIET_FACTORY_LEMON_RGB,
            text: INK_RGB,
            label: "Prototype first",
          }),
        ]);
      }
      expect(wideDarkFactory[0]?.fill).toBe(wideLightFactory[0]?.fill);
      expect(pidAfterRestart).not.toBe(pidBeforeRestart);
      expect(manifest.audits.preRestartStoredAppearance).toEqual({
        theme: "auto",
        uiBaseFontSize: 21,
      });
      expect(
        (
          manifest.audits.daemonLog as {
            fatalLineCount: number;
            rendererReconnectCount: number;
          }
        ).rendererReconnectCount,
      ).toBeGreaterThan(0);
      expect((manifest.audits.daemonLog as { fatalLineCount: number }).fatalLineCount).toBe(0);
      expect(manifest.audits.wideDarkBackground).not.toBe(manifest.audits.wideLightBackground);
      for (const style of [menuStyle, keyboardMenuStyle]) {
        expect(style.borderRadius).toBe("0px");
        expect(style.boxShadow).toBe("none");
        expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      }
      expect(keyboardMenuFocus).toMatchObject({
        outlineOffset: "2px",
        outlineStyle: "solid",
        outlineWidth: "2px",
      });
      for (const dimensions of [wideHighText, compactFactoryHighText, compactSettingsHighText]) {
        expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.innerWidth + 1);
      }
      expect(finalFactoryChoiceReachability).toMatchObject({
        clearsComposer: true,
        hitTestable: true,
      });
      manifest.completed = true;
    } finally {
      const manifestPath = testInfo.outputPath("quiet-factory-batch0-evidence.json");
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`).catch(
        () => undefined,
      );
      await testInfo
        .attach("Quiet Factory Batch 0 evidence manifest", {
          path: manifestPath,
          contentType: "application/json",
        })
        .catch(() => undefined);
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client.removeProject(workspace.projectId).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
      await daemon.close().catch(() => undefined);
    }
  });
});
