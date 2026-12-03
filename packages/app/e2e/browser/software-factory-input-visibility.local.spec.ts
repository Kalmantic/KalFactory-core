import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { addProjectFlowInput } from "../support/helpers/add-project-flow";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const SETTINGS_KEY = "@openkals:app-settings";
const MODES = [
  {
    name: "wide-light",
    colorScheme: "light",
    width: 1280,
    height: 800,
    fill: "rgb(241, 244, 235)",
    border: "rgb(222, 227, 213)",
  },
  {
    name: "compact-dark",
    colorScheme: "dark",
    width: 390,
    height: 844,
    fill: "rgb(42, 37, 25)",
    border: "rgb(58, 54, 40)",
  },
] as const;

async function readInputPaint(input: Locator) {
  return input.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      borderWidths: [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ],
      borderColors: [
        style.borderTopColor,
        style.borderRightColor,
        style.borderBottomColor,
        style.borderLeftColor,
      ],
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return {
    name,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

test("Factory New PR requirement field has a quiet visible boundary in light and dark", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const daemonPort = Number(process.env.E2E_DAEMON_PORT);
  expect(daemonPort).toBeGreaterThan(0);
  expect(daemonPort).not.toBe(6767);

  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const seeded = await seedWorkspace({ repoPrefix: "factory-input-visibility-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const plainFolder = testInfo.outputPath("plain-non-git-folder");
  await mkdir(plainFolder, { recursive: true });
  const audit = {
    boundary: "real New PR plugin surface on isolated daemon, no provider run",
    daemonPort,
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    pluginSourceSha256: createHash("sha256")
      .update(await readFile(path.join(pluginRoot, "src/factory-floor-kit.client.tsx")))
      .digest("hex"),
    captures: [] as Awaited<ReturnType<typeof capture>>[],
    paints: [] as Array<{
      mode: string;
      resting: Awaited<ReturnType<typeof readInputPaint>>;
      focused: Awaited<ReturnType<typeof readInputPaint>>;
    }>,
    completed: false,
    failure: null as string | null,
  };

  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await page.addInitScript((key) => {
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...settings, theme: "auto" }));
    }, SETTINGS_KEY);
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.getByTestId("sidebar-new").click();
    const prItem = page.getByTestId("plugin-sidebar-software-factory-pr");
    await expect(prItem).toBeVisible({ timeout: 30_000 });
    await prItem.click();
    const launcher = page.getByTestId("factory-pr-launcher").filter({ visible: true });
    await expect(launcher).toBeVisible({ timeout: 30_000 });
    await launcher.getByTestId("pr-open-folder").click();
    const picker = addProjectFlowInput(page);
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await picker.fill(plainFolder);
    await page.keyboard.press("Enter");

    const input = launcher.getByRole("textbox", { name: "Change requirement" });
    await expect(input).toBeVisible({ timeout: 60_000 });

    for (const mode of MODES) {
      await page.setViewportSize({ width: mode.width, height: mode.height });
      await page.emulateMedia({ colorScheme: mode.colorScheme });
      await expect(input).toBeVisible();
      await input.evaluate((element: HTMLTextAreaElement) => element.blur());
      await expect.poll(async () => (await readInputPaint(input)).background).toBe(mode.fill);
      const resting = await readInputPaint(input);
      expect(resting).toMatchObject({
        background: mode.fill,
        borderWidths: ["1px", "1px", "1px", "1px"],
        borderColors: [mode.border, mode.border, mode.border, mode.border],
        borderRadius: "0px",
        boxShadow: "none",
      });
      audit.captures.push(await capture(page, testInfo, `new-pr-input-${mode.name}-resting.png`));

      await input.focus();
      await input.fill("Add a health check endpoint");
      await expect(input).toHaveValue("Add a health check endpoint");
      const focused = await readInputPaint(input);
      expect(focused).toMatchObject({
        background: mode.fill,
        borderWidths: ["1px", "1px", "1px", "1px"],
        borderColors: [mode.border, mode.border, mode.border, mode.border],
        borderRadius: "0px",
        boxShadow: "none",
      });
      expect(focused.outlineStyle).not.toBe("none");
      expect(focused.outlineWidth).not.toBe("0px");
      audit.captures.push(await capture(page, testInfo, `new-pr-input-${mode.name}-focused.png`));
      audit.paints.push({ mode: mode.name, resting, focused });
    }
    expect((await seeded.client.fetchAgents()).entries).toEqual([]);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    const project = (await client.listProjects().catch(() => ({ projects: [] }))).projects.find(
      (entry) => entry.projectRootPath === plainFolder,
    );
    if (project) await client.removeProject(project.projectId).catch(() => undefined);
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await seeded.cleanup().catch(() => undefined);
    if (audit.daemonHome) {
      await copyFile(
        path.join(audit.daemonHome, "daemon.log"),
        testInfo.outputPath("isolated-daemon.log"),
      ).catch(() => undefined);
    }
    await writeFile(
      testInfo.outputPath("factory-input-visibility-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
