import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import {
  auditQuietFactoryTextColor,
  collectQuietFactoryTextColor,
  QUIET_FACTORY_LEMON_TEXT_RGB,
  type QuietFactoryTextColorAudit,
} from "../support/helpers/quiet-factory-text-color";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openSettingsSection } from "../support/helpers/settings";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const SETTINGS_KEY = "@openkals:app-settings";
const WIDE = { width: 1280, height: 800 };
const COMPACT = { width: 390, height: 844 };
const LIGHT_TEXT = "rgb(20, 18, 13)";
const DARK_TEXT = "rgb(250, 253, 247)";

type Surface = "New Factory initial" | "New Factory ready" | "Settings / Appearance";
type Theme = "light" | "dark";

interface ScreenCell {
  surface: Surface;
  theme: Theme;
  viewport: { width: number; height: number };
  baseSize: 14 | 21;
  route: string;
  titleColor: string;
  audit: QuietFactoryTextColorAudit;
  screenshot: { path: string; bytes: number; sha256: string };
}

interface CleanupReceipt {
  pluginRemoved: boolean;
  configRestored: boolean;
  clientClosed: boolean;
  workspaceRemoved: boolean;
  daemonLog: { path: string; bytes: number; sha256: string } | null;
  errors: string[];
}

function revision(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function fileHash(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const filename = testInfo.outputPath(name);
  const body = await page.screenshot({ path: filename });
  await testInfo.attach(name, { body, contentType: "image/png" });
  return {
    path: filename,
    bytes: body.length,
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}

async function titleFor(page: Page, surface: Surface): Promise<Locator> {
  if (surface === "Settings / Appearance") {
    const title =
      (page.viewportSize()?.width ?? WIDE.width) < 720
        ? page
            .getByRole("button", { name: "Back", exact: true })
            .locator("xpath=..")
            .getByText("Appearance", { exact: true })
        : page.getByTestId("settings-detail-header-title");
    await expect(title).toHaveText("Appearance");
    return title;
  }
  const close = page.getByTestId("plugin-surface-close").filter({ visible: true }).first();
  await expect(close).toBeVisible();
  const header = close.locator("xpath=ancestor::*[.//*[normalize-space(text())='New Factory']][1]");
  const title = header.getByText("New Factory", { exact: true }).filter({ visible: true }).first();
  await expect(title).toBeVisible();
  return title;
}

async function screenCell(
  page: Page,
  testInfo: TestInfo,
  surface: Surface,
  theme: Theme,
  viewport: { width: number; height: number },
  baseSize: 14 | 21,
): Promise<ScreenCell> {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme });
  const title = await titleFor(page, surface);
  if (surface === "Settings / Appearance") {
    await expect(page.getByText("Theme", { exact: true }).first()).toBeVisible();
  } else {
    await expect(
      page.getByTestId("factory-new-default").filter({ visible: true }).first(),
    ).toBeVisible();
    if (surface === "New Factory ready") {
      await expect(page.getByTestId("factory-continue")).toBeEnabled();
    } else {
      await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("");
    }
  }
  const expectedColor = theme === "light" ? LIGHT_TEXT : DARK_TEXT;
  await expect
    .poll(() => title.evaluate((element) => getComputedStyle(element).color))
    .toBe(expectedColor);
  const stored = await page.evaluate((key) => {
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
    return { theme: settings.theme, uiBaseFontSize: settings.uiBaseFontSize };
  }, SETTINGS_KEY);
  expect(stored).toEqual({ theme: "auto", uiBaseFontSize: baseSize });
  const audit = await auditQuietFactoryTextColor(page, {
    excludeAppearancePreview: surface === "Settings / Appearance",
  });
  expect(
    audit.visibleTextNodes,
    `${surface} ${theme} ${viewport.width} ${baseSize}`,
  ).toBeGreaterThan(0);
  if (surface === "New Factory initial") {
    expect(
      audit.visiblePaintedText.placeholders,
      `${surface} ${theme} ${viewport.width} ${baseSize}: real empty-field placeholders`,
    ).toBeGreaterThan(0);
  }
  if (surface === "New Factory ready") {
    expect(
      audit.visiblePaintedText.inputValues + audit.visiblePaintedText.textareaValues,
      `${surface} ${theme} ${viewport.width} ${baseSize}: real filled fields`,
    ).toBeGreaterThan(0);
  }
  expect(audit.lemonFindings, `${surface} ${theme} ${viewport.width} ${baseSize}`).toEqual([]);
  let surfaceName = "new-factory-ready";
  if (surface === "Settings / Appearance") surfaceName = "appearance";
  if (surface === "New Factory initial") surfaceName = "new-factory-initial";
  const screenshot = await capture(
    page,
    testInfo,
    `tc106-${surfaceName}-${theme}-${viewport.width}-${baseSize}.png`,
  );
  return {
    surface,
    theme,
    viewport,
    baseSize,
    route: new URL(page.url()).pathname,
    titleColor: expectedColor,
    audit,
    screenshot,
  };
}

async function openInitialNewFactory(page: Page): Promise<void> {
  await gotoAppShell(page);
  await waitForSidebarHydration(page);
  await page.getByTestId("sidebar-new").click();
  const entry = page.getByTestId("plugin-sidebar-software-factory-factory");
  await expect(entry).toBeVisible({ timeout: 30_000 });
  await entry.click();
  await expect(page.getByTestId("factory-new-default")).toBeVisible({ timeout: 30_000 });
}

async function prepareReadyNewFactory(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: "Project name" }).fill("LemonTextAudit");
  await page.getByRole("textbox", { name: "Save in" }).fill("/tmp/openkals-tc106");
  await page
    .getByRole("textbox", { name: "Factory goal" })
    .fill("Build a compact task tracker for my team");
  await page.getByTestId("factory-template-browse").click();
  await page.getByRole("button", { name: "Advanced workflow editor" }).click();
  await expect(page.getByText("Saved workflows", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("factory-continue")).toBeEnabled();
}

async function testOracleFixture(page: Page) {
  await page.evaluate(() => {
    const fixture = document.createElement("div");
    fixture.id = "tc106-oracle-fixture";
    fixture.style.cssText =
      "position:fixed;z-index:2147483647;top:20px;left:20px;padding:12px;background:rgb(250,253,247)";
    const bad = document.createElement("span");
    bad.textContent = "Injected Lemon on Paper";
    bad.style.color = "rgb(245,197,24)";
    fixture.append(bad);
    const lemonField = document.createElement("input");
    lemonField.value = "SENSITIVE_INPUT_SENTINEL";
    lemonField.style.cssText =
      "display:block;margin-top:8px;color:rgb(245,197,24);background:transparent";
    fixture.append(lemonField);
    const fillField = document.createElement("input");
    fillField.id = "tc106-fill-field";
    fillField.value = "SENSITIVE_FILL_INPUT_SENTINEL";
    fillField.style.cssText =
      "display:block;margin-top:8px;color:rgb(20,18,13);-webkit-text-fill-color:rgb(245,197,24);background:transparent";
    fixture.append(fillField);
    const lemonArea = document.createElement("textarea");
    lemonArea.value = "SENSITIVE_TEXTAREA_SENTINEL";
    lemonArea.style.cssText =
      "display:block;margin-top:8px;color:rgb(245,197,24);background:transparent";
    fixture.append(lemonArea);
    const fillArea = document.createElement("textarea");
    fillArea.id = "tc106-fill-area";
    fillArea.value = "SENSITIVE_FILL_TEXTAREA_SENTINEL";
    fillArea.style.cssText =
      "display:block;margin-top:8px;color:rgb(20,18,13);-webkit-text-fill-color:rgb(245,197,24);background:transparent";
    fixture.append(fillArea);
    const inputPlaceholder = document.createElement("input");
    inputPlaceholder.placeholder = "SENSITIVE_PLACEHOLDER_SENTINEL";
    inputPlaceholder.className = "tc106-lemon-placeholder";
    inputPlaceholder.style.cssText = "display:block;margin-top:8px;background:transparent";
    fixture.append(inputPlaceholder);
    const areaPlaceholder = document.createElement("textarea");
    areaPlaceholder.placeholder = "SENSITIVE_AREA_PLACEHOLDER_SENTINEL";
    areaPlaceholder.className = "tc106-lemon-placeholder";
    areaPlaceholder.style.cssText = "display:block;margin-top:8px;background:transparent";
    fixture.append(areaPlaceholder);
    const fillPlaceholder = document.createElement("input");
    fillPlaceholder.id = "tc106-fill-placeholder";
    fillPlaceholder.placeholder = "SENSITIVE_FILL_PLACEHOLDER_SENTINEL";
    fillPlaceholder.className = "tc106-lemon-fill-placeholder";
    fillPlaceholder.style.cssText = "display:block;margin-top:8px;background:transparent";
    fixture.append(fillPlaceholder);
    const generated = document.createElement("span");
    generated.className = "tc106-lemon-generated";
    generated.style.cssText = "display:block;margin-top:8px";
    fixture.append(generated);
    const clipped = document.createElement("div");
    clipped.style.cssText = "width:0;height:0;overflow:hidden";
    const clippedField = document.createElement("input");
    clippedField.value = "SENSITIVE_CLIPPED_SENTINEL";
    clippedField.style.color = "rgb(245,197,24)";
    clipped.append(clippedField);
    const clippedGenerated = document.createElement("span");
    clippedGenerated.className = "tc106-lemon-generated";
    clipped.append(clippedGenerated);
    fixture.append(clipped);
    const offscreen = document.createElement("input");
    offscreen.value = "SENSITIVE_OFFSCREEN_SENTINEL";
    offscreen.style.cssText = "position:fixed;left:-10000px;top:20px;color:rgb(245,197,24)";
    fixture.append(offscreen);
    const style = document.createElement("style");
    style.textContent = `
      #tc106-oracle-fixture .tc106-lemon-placeholder::placeholder { color: rgb(245,197,24); opacity: 1; }
      #tc106-oracle-fixture .tc106-lemon-fill-placeholder::placeholder { color: rgb(20,18,13); -webkit-text-fill-color: rgb(245,197,24); opacity: 1; }
      #tc106-oracle-fixture .tc106-lemon-generated::before { content: "SENSITIVE_BEFORE_SENTINEL"; color: rgb(245,197,24); }
      #tc106-oracle-fixture .tc106-lemon-generated::after { content: "SENSITIVE_AFTER_SENTINEL"; color: rgb(245,197,24); }
    `;
    fixture.append(style);
    const button = document.createElement("button");
    button.textContent = "Safe Ink on Lemon";
    button.style.cssText =
      "display:block;margin-top:8px;background:rgb(245,197,24);color:rgb(20,18,13)";
    fixture.append(button);
    document.body.append(fixture);
  });
  try {
    const audit = await page
      .locator("#tc106-oracle-fixture")
      .evaluate(collectQuietFactoryTextColor, {
        lemon: QUIET_FACTORY_LEMON_TEXT_RGB,
        excludeAppearancePreview: false,
      });
    expect(audit.visibleTextNodes).toBe(2);
    expect(audit.visiblePaintedText).toEqual({
      inputValues: 2,
      textareaValues: 2,
      placeholders: 3,
      before: 1,
      after: 1,
    });
    const fillPaint = await page.locator("#tc106-oracle-fixture").evaluate((fixture) => {
      const field = fixture.querySelector("#tc106-fill-field");
      const area = fixture.querySelector("#tc106-fill-area");
      const placeholder = fixture.querySelector("#tc106-fill-placeholder");
      if (!field || !area || !placeholder) throw new Error("Text-fill fixture missing");
      return [
        getComputedStyle(field),
        getComputedStyle(area),
        getComputedStyle(placeholder, "::placeholder"),
      ].map((style) => ({ color: style.color, textFill: style.webkitTextFillColor }));
    });
    expect(fillPaint).toEqual(
      Array.from({ length: 3 }, () => ({
        color: LIGHT_TEXT,
        textFill: QUIET_FACTORY_LEMON_TEXT_RGB,
      })),
    );
    expect(audit.lemonFindings).toEqual([
      expect.objectContaining({
        category: "text-node",
        text: "[text-node]",
        color: QUIET_FACTORY_LEMON_TEXT_RGB,
        nearestPaint: expect.objectContaining({ color: "rgb(250, 253, 247)" }),
        effectiveBackground: "rgb(250, 253, 247)",
      }),
      ...(
        [
          "input-value",
          "input-value",
          "textarea-value",
          "textarea-value",
          "placeholder",
          "placeholder",
          "placeholder",
          "before",
          "after",
        ] as const
      ).map((category) =>
        expect.objectContaining({
          category,
          text: `[${category}]`,
          color: QUIET_FACTORY_LEMON_TEXT_RGB,
          nearestPaint: expect.objectContaining({ color: "rgb(250, 253, 247)" }),
          effectiveBackground: "rgb(250, 253, 247)",
        }),
      ),
    ]);
    for (const secret of [
      "Injected Lemon on Paper",
      "SENSITIVE_INPUT_SENTINEL",
      "SENSITIVE_FILL_INPUT_SENTINEL",
      "SENSITIVE_TEXTAREA_SENTINEL",
      "SENSITIVE_FILL_TEXTAREA_SENTINEL",
      "SENSITIVE_PLACEHOLDER_SENTINEL",
      "SENSITIVE_AREA_PLACEHOLDER_SENTINEL",
      "SENSITIVE_FILL_PLACEHOLDER_SENTINEL",
      "SENSITIVE_CLIPPED_SENTINEL",
      "SENSITIVE_OFFSCREEN_SENTINEL",
      "SENSITIVE_BEFORE_SENTINEL",
      "SENSITIVE_AFTER_SENTINEL",
    ]) {
      expect(JSON.stringify(audit)).not.toContain(secret);
    }
    const safe = await page.locator("#tc106-oracle-fixture button").evaluate((button) => ({
      color: getComputedStyle(button).color,
      fill: getComputedStyle(button).backgroundColor,
    }));
    expect(safe).toEqual({ color: LIGHT_TEXT, fill: QUIET_FACTORY_LEMON_TEXT_RGB });
    return { audit, fillPaint, safe };
  } finally {
    await page.locator("#tc106-oracle-fixture").evaluate((element) => element.remove());
    await expect(page.locator("#tc106-oracle-fixture")).toHaveCount(0);
  }
}

async function savedBaseSize(page: Page): Promise<number | undefined> {
  return page.evaluate((key) => {
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
    return settings.uiBaseFontSize;
  }, SETTINGS_KEY);
}

async function runScreenMatrix(page: Page, testInfo: TestInfo, cells: ScreenCell[]): Promise<void> {
  const normalModes: Array<{ theme: Theme; viewport: typeof WIDE }> = [
    { theme: "light", viewport: WIDE },
    { theme: "light", viewport: COMPACT },
    { theme: "dark", viewport: COMPACT },
    { theme: "dark", viewport: WIDE },
  ];
  for (const { theme, viewport } of normalModes) {
    cells.push(await screenCell(page, testInfo, "New Factory initial", theme, viewport, 14));
  }

  await prepareReadyNewFactory(page);
  for (const { theme, viewport } of normalModes) {
    cells.push(await screenCell(page, testInfo, "New Factory ready", theme, viewport, 14));
  }

  await openSettings(page);
  await openSettingsSection(page, "appearance");
  for (const { theme, viewport } of normalModes) {
    cells.push(await screenCell(page, testInfo, "Settings / Appearance", theme, viewport, 14));
  }
  const sizeInput = page.getByLabel("Size", { exact: true });
  await sizeInput.fill("21");
  await sizeInput.press("Tab");
  await expect(sizeInput).toHaveValue("21");
  await expect.poll(() => savedBaseSize(page)).toBe(21);

  for (const theme of ["light", "dark"] as const) {
    cells.push(await screenCell(page, testInfo, "Settings / Appearance", theme, COMPACT, 21));
  }
  await page.setViewportSize(WIDE);
  await page.goBack();
  await expect(
    page.getByTestId("factory-new-default").filter({ visible: true }).first(),
  ).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    cells.push(await screenCell(page, testInfo, "New Factory ready", theme, COMPACT, 21));
  }
}

async function cleanupBoundary(input: {
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
  workspace: Awaited<ReturnType<typeof seedWorkspace>>;
  previousPluginsEnabled: boolean;
  installed: boolean;
  daemonHome: string;
  testInfo: TestInfo;
  receipt: CleanupReceipt;
}): Promise<void> {
  const { client, workspace, previousPluginsEnabled, installed, daemonHome, testInfo, receipt } =
    input;
  try {
    if (installed) await client.removePlugin(FACTORY_PLUGIN_ID);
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

test.describe("Software Factory TC-106 visible Lemon text", () => {
  test.describe.configure({ timeout: 300_000 });

  test("rejects Lemon text on neutral surfaces across first-party modes", async ({
    page,
  }, testInfo) => {
    const hostRoot = path.resolve(__dirname, "../../../..");
    const pluginRoot = pairedFactoryPluginRoot();
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (!daemonHome) throw new Error("Isolated daemon home missing");
    const daemonPort = Number(getE2EDaemonPort());
    expect(daemonPort).not.toBe(6767);
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-tc106-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const evidencePath = testInfo.outputPath("tc106-lemon-text-manifest.json");
    const evidence = {
      schemaVersion: 1,
      completed: false,
      scope:
        "Visible first-party DOM Text nodes, input and textarea value paint, empty-field placeholders, and generated ::before/::after text; Appearance preview functional content excluded",
      limits: [
        "Select/options, contenteditable, canvas, and SVG glyph paint are outside this oracle",
        "Generated pseudo-text visibility uses the owner element bounds, not exact pseudo glyph geometry",
        "Captured product screens contain zero visible generated pseudo-text; pseudo detection is fixture-proven only",
      ],
      source: {
        hostRevision: revision(hostRoot),
        pluginRevision: revision(pluginRoot),
        hostThemeSha256: await fileHash(path.join(hostRoot, "packages/app/src/styles/theme.ts")),
        pluginUiSha256: await fileHash(path.join(pluginRoot, "src/factory-ui.client.tsx")),
        specSha256: await fileHash(__filename),
        oracleSha256: await fileHash(
          path.join(hostRoot, "packages/app/e2e/support/helpers/quiet-factory-text-color.ts"),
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
      fixture: null as Awaited<ReturnType<typeof testOracleFixture>> | null,
      cells: [] as ScreenCell[],
      failure: null as string | null,
      cleanup: {
        pluginRemoved: false,
        configRestored: false,
        clientClosed: false,
        workspaceRemoved: false,
        daemonLog: null,
        errors: [] as string[],
      } as CleanupReceipt,
    };
    const observePort = (url: string) => {
      if (new URL(url).port === "6767") evidence.boundary.defaultPortAccesses.push(url);
    };
    page.on("request", (request) => observePort(request.url()));
    page.on("websocket", (socket) => observePort(socket.url()));
    await page.setViewportSize(WIDE);
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript((key) => {
      const marker = "@openkals:tc106-settings-initialized";
      if (sessionStorage.getItem(marker)) return;
      const raw = localStorage.getItem(key);
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem(key, JSON.stringify({ ...current, theme: "auto", uiBaseFontSize: 14 }));
      sessionStorage.setItem(marker, "1");
    }, SETTINGS_KEY);

    let failure: unknown = null;
    let installed = false;
    try {
      evidence.boundary.agentsBefore = (
        await workspace.client.fetchAgents({ scope: "active" })
      ).entries
        .map(({ agent }) => agent.id)
        .sort();
      expect(evidence.boundary.agentsBefore).toEqual([]);
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
      installed = true;
      await openInitialNewFactory(page);
      evidence.fixture = await testOracleFixture(page);
      await runScreenMatrix(page, testInfo, evidence.cells);

      evidence.boundary.agentsAfter = (
        await workspace.client.fetchAgents({ scope: "active" })
      ).entries
        .map(({ agent }) => agent.id)
        .sort();
      expect(evidence.boundary.agentsAfter).toEqual(evidence.boundary.agentsBefore);
      expect(evidence.boundary.defaultPortAccesses).toEqual([]);
      expect(evidence.cells).toHaveLength(16);
    } catch (error) {
      failure = error;
      evidence.failure = error instanceof Error ? error.message : String(error);
    } finally {
      await cleanupBoundary({
        client,
        workspace,
        previousPluginsEnabled: previousConfig.config.pluginsEnabled ?? false,
        installed,
        daemonHome,
        testInfo,
        receipt: evidence.cleanup,
      });
      evidence.completed =
        failure === null &&
        evidence.fixture !== null &&
        evidence.cells.length === 16 &&
        evidence.cells.every(
          (cell) => cell.audit.visibleTextNodes > 0 && cell.audit.lemonFindings.length === 0,
        ) &&
        evidence.boundary.defaultPortAccesses.length === 0 &&
        evidence.cleanup.errors.length === 0 &&
        evidence.cleanup.pluginRemoved &&
        evidence.cleanup.configRestored &&
        evidence.cleanup.clientClosed &&
        evidence.cleanup.workspaceRemoved &&
        evidence.cleanup.daemonLog !== null;
      await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      await testInfo.attach("TC-106 Lemon text manifest", {
        path: evidencePath,
        contentType: "application/json",
      });
    }
    if (failure) throw failure;
    expect(evidence.cleanup.errors).toEqual([]);
    expect(evidence.completed).toBe(true);
  });
});
