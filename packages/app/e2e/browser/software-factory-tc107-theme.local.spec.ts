import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { openSettingsSection } from "../support/helpers/settings";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const FRESH_MARKER = "@openkals:tc107-fresh-initialized";
const FRESH_PREEXISTING = "@openkals:tc107-preexisting-settings";
const INVALID_MARKER = "@openkals:tc107-invalid-injected";
const SECONDARY_HOST_ID = "tc107-theme-secondary";
const SPEC_FILE = "packages/app/e2e/browser/software-factory-tc107-theme.local.spec.ts";
const SOURCE_FILES = [
  "packages/app/src/hooks/use-settings/storage.ts",
  "packages/app/src/styles/theme.ts",
  "packages/app/src/screens/settings/appearance/appearance-section.tsx",
];
const LIGHT_PANEL = "rgb(241, 244, 235)";
const DARK_PANEL = "rgb(42, 37, 25)";
const BLACK_PANEL = "rgb(0, 0, 0)";
const LIGHT_TEXT = "rgb(20, 18, 13)";
const DARK_TEXT = "rgb(250, 253, 247)";

interface ThemeStage {
  name: string;
  expectedTheme: "auto" | "black";
  mediaDark: boolean;
  storedTheme: string | null;
  storedSendBehavior: string | null;
  pickerName: string;
  sidebarBackground: string;
  sidebarColor: string;
  selectedNavTextColor: string;
  screenshotPath: string;
  screenshotSha256: string;
}

interface ThemeManifest {
  completed: boolean;
  hostRevision: string;
  sourceSha256: Record<string, string>;
  boundary: {
    daemonHome: string;
    daemonPort: number;
    primaryPort: number;
    beforePid: number | null;
    afterPid: number | null;
    registeredHosts: string[];
    freshSettingsWereAbsent: boolean | null;
    invalidInjectionApplied: boolean;
    defaultPortAccesses: string[];
  };
  stages: ThemeStage[];
  failure: string | null;
  cleanup: {
    daemonClosed: boolean;
    portClosed: boolean;
    daemonLogPath: string | null;
    daemonLogSha256: string | null;
    homeRemoved: boolean;
    errors: string[];
  };
}

async function sha256(file: string) {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

function hostRevision(root: string) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function sourceHashes(root: string) {
  return Object.fromEntries(
    await Promise.all(
      [...SOURCE_FILES, SPEC_FILE].map(async (file) => [file, await sha256(path.join(root, file))]),
    ),
  );
}

async function portIsClosed(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      resolve(error.code === "ECONNREFUSED");
    });
    socket.setTimeout(1_000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function openAppearance(page: Page) {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");
}

async function captureStage(input: {
  page: Page;
  testInfo: TestInfo;
  name: string;
  expectedTheme: "auto" | "black";
  expectedPanel: string;
  expectedSendBehavior: string;
  expectedMediaDark: boolean;
  expectedText?: string;
}): Promise<ThemeStage> {
  const {
    page,
    testInfo,
    name,
    expectedTheme,
    expectedPanel,
    expectedSendBehavior,
    expectedMediaDark,
    expectedText,
  } = input;
  const pickerName = expectedTheme === "auto" ? "Theme: System" : "Theme: Black";
  const picker = page.getByLabel(pickerName, { exact: true });
  const sidebar = page.getByTestId("settings-sidebar");
  const selectedNavLabel = page
    .getByTestId("settings-nav-item-appearance")
    .getByText("Appearance", { exact: true });
  await expect(picker).toBeVisible();
  await expect(sidebar).toHaveCSS("background-color", expectedPanel);
  await expect(selectedNavLabel).toBeVisible();
  if (expectedText) await expect(selectedNavLabel).toHaveCSS("color", expectedText);
  await expect
    .poll(() =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}").theme, APP_SETTINGS_KEY),
    )
    .toBe(expectedTheme);
  const sample = await page.evaluate((key) => {
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
    const sidebarNode = document.querySelector<HTMLElement>('[data-testid="settings-sidebar"]');
    if (!sidebarNode) throw new Error("Settings sidebar absent");
    const style = getComputedStyle(sidebarNode);
    return {
      mediaDark: matchMedia("(prefers-color-scheme: dark)").matches,
      storedTheme: typeof settings.theme === "string" ? settings.theme : null,
      storedSendBehavior: typeof settings.sendBehavior === "string" ? settings.sendBehavior : null,
      sidebarBackground: style.backgroundColor,
      sidebarColor: style.color,
    };
  }, APP_SETTINGS_KEY);
  expect(sample.storedSendBehavior).toBe(expectedSendBehavior);
  expect(sample.mediaDark).toBe(expectedMediaDark);
  const selectedNavTextColor = await selectedNavLabel.evaluate(
    (node) => getComputedStyle(node).color,
  );
  const screenshotPath = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: screenshotPath, fullPage: true });
  return {
    name,
    expectedTheme,
    ...sample,
    selectedNavTextColor,
    pickerName: (await picker.getAttribute("aria-label")) ?? pickerName,
    screenshotPath,
    screenshotSha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function selectBlack(page: Page) {
  await page.getByLabel("Theme: System", { exact: true }).click();
  const menu = page.getByTestId("appearance-theme-menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Black", exact: true }).click();
  await expect(menu).not.toBeVisible();
}

function observeDefaultPort(page: Page, manifest: ThemeManifest) {
  const observe = (url: string) => {
    if (new URL(url).port === "6767") manifest.boundary.defaultPortAccesses.push(url);
  };
  page.on("request", (request) => observe(request.url()));
  page.on("websocket", (socket) => observe(socket.url()));
}

async function cleanup(input: {
  daemon: IsolatedHostDaemon | null;
  daemonHome: string;
  testInfo: TestInfo;
  manifest: ThemeManifest;
}) {
  const { daemon, daemonHome, testInfo, manifest } = input;
  if (daemon) {
    try {
      await daemon.close();
      manifest.cleanup.daemonClosed = true;
      manifest.cleanup.portClosed = await portIsClosed(daemon.port);
      if (!manifest.cleanup.portClosed)
        manifest.cleanup.errors.push("Isolated daemon port remained open");
    } catch (error) {
      manifest.cleanup.errors.push(`closeDaemon: ${String(error)}`);
    }
  }
  try {
    const logPath = testInfo.outputPath("isolated-daemon.log");
    await copyFile(path.join(daemonHome, "daemon.log"), logPath);
    manifest.cleanup.daemonLogPath = logPath;
    manifest.cleanup.daemonLogSha256 = await sha256(logPath);
  } catch (error) {
    manifest.cleanup.errors.push(`copyDaemonLog: ${String(error)}`);
  }
  if (
    manifest.cleanup.daemonClosed &&
    manifest.cleanup.portClosed &&
    manifest.cleanup.daemonLogSha256
  ) {
    try {
      await rm(daemonHome, { recursive: true, force: true });
      manifest.cleanup.homeRemoved = true;
    } catch (error) {
      manifest.cleanup.errors.push(`removeDisposableHome: ${String(error)}`);
    }
  }
}

test("TC-107 keeps the default theme, saved Black, and invalid fallback across restart", async ({
  page,
}, testInfo: TestInfo) => {
  test.setTimeout(180_000);
  const testRoot = process.env.OPENKALS_E2E_TEMP_ROOT;
  if (!testRoot) throw new Error("OPENKALS_E2E_TEMP_ROOT is required for retained TC-107 evidence");
  await mkdir(testRoot, { recursive: true });
  const daemonHome = await mkdtemp(path.join(testRoot, "tc107-theme-home-"));
  const root = path.resolve(__dirname, "../../../..");
  const primaryPort = Number(getE2EDaemonPort());
  const manifestPath = testInfo.outputPath("tc107-theme-manifest.json");
  const manifest: ThemeManifest = {
    completed: false,
    hostRevision: hostRevision(root),
    sourceSha256: await sourceHashes(root),
    boundary: {
      daemonHome,
      daemonPort: 0,
      primaryPort,
      beforePid: null,
      afterPid: null,
      registeredHosts: [],
      freshSettingsWereAbsent: null,
      invalidInjectionApplied: false,
      defaultPortAccesses: [],
    },
    stages: [],
    failure: null,
    cleanup: {
      daemonClosed: false,
      portClosed: false,
      daemonLogPath: null,
      daemonLogSha256: null,
      homeRemoved: false,
      errors: [],
    },
  };
  let daemon: IsolatedHostDaemon | null = null;
  let failure: unknown = null;
  let assertionsPassed = false;
  observeDefaultPort(page, manifest);

  try {
    expect(primaryPort).not.toBe(6767);
    daemon = await startIsolatedHostDaemon(SECONDARY_HOST_ID, {
      openkalsHome: daemonHome,
      preserveHome: true,
    });
    manifest.boundary.daemonPort = daemon.port;
    expect(daemon.port).not.toBe(6767);
    expect(daemon.port).not.toBe(primaryPort);
    const seededHost = buildSeededHost({
      serverId: SECONDARY_HOST_ID,
      endpoint: `127.0.0.1:${daemon.port}`,
      label: "TC-107 isolated host",
      nowIso: new Date().toISOString(),
    });
    await page.addInitScript(
      ({ host, preferences, settingsKey, freshMarker, preexistingKey }) => {
        localStorage.setItem("@openkals:e2e", "1");
        localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
        localStorage.removeItem("@openkals:settings");
        localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
        if (!sessionStorage.getItem(freshMarker)) {
          const previous = localStorage.getItem(settingsKey);
          sessionStorage.setItem(preexistingKey, previous === null ? "absent" : "present");
          localStorage.removeItem(settingsKey);
          sessionStorage.setItem(freshMarker, "1");
        }
      },
      {
        host: seededHost,
        preferences: buildCreateAgentPreferences(),
        settingsKey: APP_SETTINGS_KEY,
        freshMarker: FRESH_MARKER,
        preexistingKey: FRESH_PREEXISTING,
      },
    );

    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openAppearance(page);
    manifest.boundary.freshSettingsWereAbsent = await page.evaluate(
      (key) => sessionStorage.getItem(key) === "absent",
      FRESH_PREEXISTING,
    );
    expect(manifest.boundary.freshSettingsWereAbsent).toBe(true);
    manifest.boundary.registeredHosts = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("@openkals:daemon-registry") ?? "[]").map(
        (host: { serverId: string }) => host.serverId,
      ),
    );
    expect(manifest.boundary.registeredHosts).toEqual([SECONDARY_HOST_ID]);
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "fresh-system-light",
        expectedTheme: "auto",
        expectedPanel: LIGHT_PANEL,
        expectedSendBehavior: "steer",
        expectedMediaDark: false,
        expectedText: LIGHT_TEXT,
      }),
    );

    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "system-dark-live",
        expectedTheme: "auto",
        expectedPanel: DARK_PANEL,
        expectedSendBehavior: "steer",
        expectedMediaDark: true,
        expectedText: DARK_TEXT,
      }),
    );
    await selectBlack(page);
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "saved-black-before-restart",
        expectedTheme: "black",
        expectedPanel: BLACK_PANEL,
        expectedSendBehavior: "steer",
        expectedMediaDark: true,
      }),
    );

    manifest.boundary.beforePid = daemon.getPid() ?? null;
    await daemon.restart();
    manifest.boundary.afterPid = daemon.getPid() ?? null;
    expect(manifest.boundary.beforePid).not.toBeNull();
    expect(manifest.boundary.afterPid).not.toBe(manifest.boundary.beforePid);
    await page.reload();
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    await openSettingsSection(page, "appearance");
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "black-after-daemon-restart-reload",
        expectedTheme: "black",
        expectedPanel: BLACK_PANEL,
        expectedSendBehavior: "steer",
        expectedMediaDark: true,
      }),
    );
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "black-after-system-flip",
        expectedTheme: "black",
        expectedPanel: BLACK_PANEL,
        expectedSendBehavior: "steer",
        expectedMediaDark: false,
      }),
    );

    await page.addInitScript(
      ({ key, marker }) => {
        if (sessionStorage.getItem(marker)) return;
        const current = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(
          key,
          JSON.stringify({ ...current, theme: "removed-theme", sendBehavior: "queue" }),
        );
        sessionStorage.setItem(marker, "1");
      },
      { key: APP_SETTINGS_KEY, marker: INVALID_MARKER },
    );
    await page.reload();
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    await openSettingsSection(page, "appearance");
    manifest.boundary.invalidInjectionApplied = await page.evaluate(
      (marker) => sessionStorage.getItem(marker) === "1",
      INVALID_MARKER,
    );
    expect(manifest.boundary.invalidInjectionApplied).toBe(true);
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "invalid-repaired-system-light",
        expectedTheme: "auto",
        expectedPanel: LIGHT_PANEL,
        expectedSendBehavior: "queue",
        expectedMediaDark: false,
        expectedText: LIGHT_TEXT,
      }),
    );
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "repaired-system-dark-live",
        expectedTheme: "auto",
        expectedPanel: DARK_PANEL,
        expectedSendBehavior: "queue",
        expectedMediaDark: true,
        expectedText: DARK_TEXT,
      }),
    );
    await page.reload();
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    await openSettingsSection(page, "appearance");
    manifest.stages.push(
      await captureStage({
        page,
        testInfo,
        name: "repaired-auto-survives-reload",
        expectedTheme: "auto",
        expectedPanel: DARK_PANEL,
        expectedSendBehavior: "queue",
        expectedMediaDark: true,
        expectedText: DARK_TEXT,
      }),
    );
    expect(manifest.boundary.defaultPortAccesses).toEqual([]);
    assertionsPassed = true;
  } catch (error) {
    failure = error;
    manifest.failure = error instanceof Error ? error.message : String(error);
  } finally {
    await cleanup({ daemon, daemonHome, testInfo, manifest });
    manifest.completed =
      assertionsPassed &&
      manifest.cleanup.errors.length === 0 &&
      manifest.cleanup.daemonClosed &&
      manifest.cleanup.portClosed &&
      manifest.cleanup.homeRemoved;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await testInfo.attach("TC-107 theme manifest", {
      path: manifestPath,
      contentType: "application/json",
    });
  }
  if (failure) throw failure;
  expect(manifest.cleanup.errors).toEqual([]);
  expect(
    manifest.cleanup.daemonClosed && manifest.cleanup.portClosed && manifest.cleanup.homeRemoved,
  ).toBe(true);
});
