import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const BLANK_REASON = "Enter a change requirement to start.";
const INK_RGB = "rgb(20, 18, 13)";
const WIDE_VIEWPORT = { width: 1280, height: 800 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };

interface CaptureMode {
  theme: "light" | "dark";
  viewport: "wide" | "compact";
  grayscale: boolean;
  uiBaseFontSize: number;
}

const CAPTURE_MODES: CaptureMode[] = [
  { theme: "light", viewport: "wide", grayscale: false, uiBaseFontSize: 14 },
  { theme: "light", viewport: "compact", grayscale: false, uiBaseFontSize: 14 },
  { theme: "dark", viewport: "wide", grayscale: false, uiBaseFontSize: 14 },
  { theme: "dark", viewport: "compact", grayscale: false, uiBaseFontSize: 14 },
  { theme: "light", viewport: "wide", grayscale: true, uiBaseFontSize: 14 },
  { theme: "dark", viewport: "compact", grayscale: false, uiBaseFontSize: 21 },
];

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sourceRevision(root: string): { revision: string; status: string[] } {
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    status: execFileSync("git", ["status", "--short"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter(Boolean),
  };
}

function observeFactoryLaunchRequests(page: Page): () => number {
  let requests = 0;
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
          message.method === "factory.launch"
        ) {
          requests += 1;
        }
      } catch {
        return;
      }
    });
  });
  return () => requests;
}

async function setAppearance(page: Page, mode: CaptureMode): Promise<void> {
  await page.setViewportSize(mode.viewport === "wide" ? WIDE_VIEWPORT : COMPACT_VIEWPORT);
  await page.emulateMedia({ colorScheme: mode.theme });
  await page.evaluate(
    ({ key, uiBaseFontSize }) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...current, theme: "auto", uiBaseFontSize }));
    },
    { key: APP_SETTINGS_KEY, uiBaseFontSize: mode.uiBaseFontSize },
  );
  await page.reload();
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  mode: CaptureMode,
  state: "blank" | "ready",
): Promise<{ path: string; bytes: number; sha256: string; mode: CaptureMode; state: string }> {
  const name = `agent-start-${state}-${mode.viewport}-${mode.theme}${mode.grayscale ? "-grayscale" : ""}${mode.uiBaseFontSize > 14 ? "-high-text" : ""}`;
  if (mode.grayscale) {
    await page.evaluate(() => {
      document.documentElement.style.filter = "grayscale(1)";
    });
  }
  try {
    const screenshotPath = testInfo.outputPath(`${name}.png`);
    const bytes = await page.screenshot({ path: screenshotPath, fullPage: true });
    await testInfo.attach(name, { body: bytes, contentType: "image/png" });
    return { path: screenshotPath, bytes: bytes.byteLength, sha256: sha256(bytes), mode, state };
  } finally {
    if (mode.grayscale) {
      await page.evaluate(() => {
        document.documentElement.style.filter = "";
      });
    }
  }
}

test("Agent launch explains a blank disabled Start without starting Factory", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const seeded = await seedWorkspace({ repoPrefix: "factory-agent-disabled-start-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const config = await client.getDaemonConfig();
  const launchRequests = observeFactoryLaunchRequests(page);
  const screenshots: Array<Awaited<ReturnType<typeof capture>>> = [];
  const colorAudits: Array<{
    mode: CaptureMode;
    state: string;
    lemon: string[];
    tangerine: string[];
  }> = [];

  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-agent").click();

    const workspacesBefore = (await client.fetchWorkspaces()).entries.length;

    for (const mode of CAPTURE_MODES) {
      await setAppearance(page, mode);
      const launcher = page.getByTestId("factory-agent-launcher").filter({ visible: true });
      await expect(launcher).toBeVisible();
      await launcher.getByTestId(`agent-recent-${seeded.projectId}`).click();
      const start = launcher.getByTestId("agent-start-maker-checker");
      const requirement = launcher.getByRole("textbox", { name: "Change requirement" });
      await expect(start).toBeDisabled();
      await expect(launcher.getByTestId("agent-start-goal-reason")).toHaveText(BLANK_REASON);
      await expect(start).toHaveAccessibleName(`Start Maker and Checker — ${BLANK_REASON}`);

      await requirement.fill("   ");
      await expect(start).toBeDisabled();
      await start.click({ force: true });
      await requirement.press("Enter");
      await expect(launcher.getByTestId("agent-start-goal-reason")).toHaveText(BLANK_REASON);

      const blankAudit = await auditQuietFactoryColorBudget(page);
      expect(blankAudit.lemon, `blank ${JSON.stringify(mode)}`).toHaveLength(0);
      expect(blankAudit.tangerine, `blank ${JSON.stringify(mode)}`).toHaveLength(0);
      colorAudits.push({
        mode,
        state: "blank",
        lemon: blankAudit.lemon.map((region) => region.label),
        tangerine: blankAudit.tangerine.map((region) => region.label),
      });
      screenshots.push(await capture(page, testInfo, mode, "blank"));

      await requirement.fill("  Add GET /health  ");
      await expect(start).toBeEnabled();
      await expect(launcher.getByTestId("agent-start-goal-reason")).toHaveCount(0);
      await expect(start).toHaveAccessibleName("Start Maker and Checker");
      await requirement.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(start).toBeFocused();
      const focus = await start.evaluate((node) => {
        const style = getComputedStyle(node);
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
      });
      expect(focus.outlineStyle).not.toBe("none");
      expect(focus.outlineWidth).not.toBe("0px");

      const readyAudit = await auditQuietFactoryColorBudget(page);
      expect(readyAudit.lemon, `ready ${JSON.stringify(mode)}`).toHaveLength(1);
      expect(readyAudit.lemon[0]?.label).toContain("Start Maker and Checker");
      expect(readyAudit.lemon[0]?.text).toBe(INK_RGB);
      expect(readyAudit.tangerine, `ready ${JSON.stringify(mode)}`).toHaveLength(0);
      colorAudits.push({
        mode,
        state: "ready",
        lemon: readyAudit.lemon.map((region) => region.label),
        tangerine: readyAudit.tangerine.map((region) => region.label),
      });
      screenshots.push(await capture(page, testInfo, mode, "ready"));
    }

    const workspacesAfter = (await client.fetchWorkspaces()).entries.length;
    expect(launchRequests()).toBe(0);
    expect(workspacesAfter).toBe(workspacesBefore);
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    const daemonLogPath = daemonHome ? path.join(daemonHome, "daemon.log") : null;
    if (daemonLogPath) {
      const daemonLog = await readFile(daemonLogPath);
      const retainedLogPath = testInfo.outputPath("isolated-daemon.log");
      await writeFile(retainedLogPath, daemonLog);
    }
    const manifest = {
      outcome: "passed",
      host: sourceRevision(process.cwd()),
      plugin: sourceRevision(pluginRoot),
      isolatedDaemon: { port: process.env.E2E_DAEMON_PORT ?? null, home: daemonHome ?? null },
      defaultPort6767BlockedByFixture: true,
      factoryLaunchRequests: launchRequests(),
      workspaceCounts: { before: workspacesBefore, after: workspacesAfter },
      screenshots,
      colorAudits,
    };
    await writeFile(
      testInfo.outputPath("agent-launch-disabled-manifest.json"),
      JSON.stringify(manifest, null, 2),
      { flag: "wx" },
    );
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: config.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await seeded.cleanup().catch(() => undefined);
  }
});
