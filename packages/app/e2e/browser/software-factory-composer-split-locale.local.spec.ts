import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { runWorkspaceActionFromCommandCenter } from "../support/helpers/command-center-workspace-actions";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsSection } from "../support/helpers/settings";
import { waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const TEST_FILE = "packages/app/e2e/browser/software-factory-composer-split-locale.local.spec.ts";
const SOURCE_FILES = [
  "packages/app/src/composer/input/input.tsx",
  "packages/app/src/composer/input/focus-hint-fit.web.ts",
  "packages/app/src/composer/input/focus-hint-geometry.ts",
  "packages/app/src/i18n/resources/ru.ts",
];
const SETTINGS_KEY = "@openkals:app-settings";
const RUSSIAN_PLACEHOLDER =
  "Напишите агенту сообщение, отметьте @files или используйте /commands и /skills.";
const RUSSIAN_COMPACT_PLACEHOLDER = "Сообщение,@files,/commands";

async function hash(filename: string) {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

function revision(root: string) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function inspect(root: Locator) {
  await expect(root.locator("textarea[data-composer-input]")).toBeVisible();
  return root.evaluate((element) => {
    const textarea = element.querySelector("textarea[data-composer-input]");
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error("Composer textarea absent");
    const hint = element.querySelector<HTMLElement>('[data-testid="composer-focus-hint"]');
    const box = textarea.getBoundingClientRect();
    const style = getComputedStyle(textarea);
    const placeholderStyle = getComputedStyle(textarea, "::placeholder");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas text measurement unavailable");
    context.font = placeholderStyle.font;
    const placeholderWidth = context.measureText(textarea.placeholder).width;
    const letterSpacing = Number.parseFloat(placeholderStyle.letterSpacing);
    const textExtent =
      placeholderWidth + (letterSpacing || 0) * Math.max(0, textarea.placeholder.length - 1);
    const textLeft = box.left + Number.parseFloat(style.paddingLeft);
    const hintBox = hint?.getBoundingClientRect() ?? null;
    const hintVisible =
      hint?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ?? false;
    const gap = hintBox ? hintBox.left - (textLeft + textExtent) : null;
    return {
      viewportWidth: window.innerWidth,
      inputLeft: box.left,
      inputRight: box.right,
      inputWidth: box.width,
      placeholder: textarea.placeholder,
      placeholderFont: context.font,
      placeholderWidth: textExtent,
      textLeft,
      computedFontSize: style.fontSize,
      editable: !textarea.disabled && !textarea.readOnly,
      empty: textarea.value.length === 0,
      blurred: document.activeElement !== textarea,
      hintPresent: hint !== null,
      hintVisible,
      hintAriaHidden: hint?.getAttribute("aria-hidden") ?? null,
      hintLeft: hintBox?.left ?? null,
      hintRight: hintBox?.right ?? null,
      gap,
      paintedOverlap: hintVisible && gap !== null && gap < 8,
      savedLanguage:
        JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}").language ?? null,
      loadedFaces: Array.from(document.fonts)
        .filter((face) => /Instrument Sans|IBM Plex Mono/.test(face.family))
        .map((face) => ({ family: face.family, status: face.status })),
      fontsStatus: document.fonts.status,
    };
  });
}

async function settleComposer(root: Locator) {
  const input = root.locator("textarea[data-composer-input]");
  await input.focus();
  await input.evaluate((element) => (element as HTMLTextAreaElement).blur());
  await expect.poll(async () => (await inspect(root)).hintPresent).toBe(true);
  await expect.poll(async () => (await inspect(root)).blurred).toBe(true);
}

async function capture(page: Page, root: Locator, testInfo: TestInfo, name: string) {
  await page.evaluate(async () => document.fonts.ready);
  await expect.poll(async () => (await inspect(root)).fontsStatus).toBe("loaded");
  const sample = await inspect(root);
  const screenshotPath = testInfo.outputPath(`${name}.png`);
  const image = await page.screenshot({ path: screenshotPath, fullPage: true });
  return {
    name,
    sample,
    textareaRetained: null as boolean | null,
    screenshotPath,
    screenshotSha256: createHash("sha256").update(image).digest("hex"),
  };
}

async function setAppearance(page: Page, theme: "light" | "dark", fontSize: 14 | 21) {
  await page.evaluate(
    ({ key, selectedTheme, selectedFontSize }) => {
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(
        key,
        JSON.stringify({ ...saved, theme: selectedTheme, uiBaseFontSize: selectedFontSize }),
      );
    },
    { key: SETTINGS_KEY, selectedTheme: theme, selectedFontSize: fontSize },
  );
}

async function seedIdleMockAgent(workspace: SeededWorkspace) {
  const created = await workspace.client.createAgent({
    provider: "mock",
    model: "ten-second-stream",
    modeId: "load-test",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: `composer-split-locale-${Date.now()}`,
  });
  return { id: created.id, workspaceId: workspace.workspaceId };
}

async function selectAndReloadRussian(page: Page) {
  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsSection(page, "general");
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("menuitem", { name: "Русский - Russian", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Русский/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /^Русский/ })).toBeVisible();
  expect(
    await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "{}").language,
      SETTINGS_KEY,
    ),
  ).toBe("ru");
}

function assertSample(record: Awaited<ReturnType<typeof capture>>) {
  const sample = record.sample;
  expect(sample.placeholder).toBe(
    record.name.endsWith("-wide") ||
      record.name.endsWith("-reexpanded") ||
      record.name.endsWith("-restored")
      ? RUSSIAN_PLACEHOLDER
      : RUSSIAN_COMPACT_PLACEHOLDER,
  );
  expect(sample.savedLanguage).toBe("ru");
  expect(sample.computedFontSize).toBe(record.name.includes("-21-") ? "21px" : "14px");
  expect(sample.editable && sample.empty && sample.blurred && sample.hintPresent).toBe(true);
  expect(sample.paintedOverlap, record.name).toBe(false);
  const fits =
    sample.gap !== null &&
    sample.gap >= 8 &&
    sample.hintRight !== null &&
    sample.hintRight <= sample.inputRight;
  expect(sample.hintVisible, `${record.name} measured fit`).toBe(fits);
  if (fits) expect(sample.hintAriaHidden).not.toBe("true");
  else expect(sample.hintAriaHidden).toBe("true");
}

async function dragSplitDivider(page: Page, deltaX: number) {
  const handle = page.getByTestId("workspace-split-resize-handle").getByRole("separator");
  await expect(handle).toBeVisible();
  const bounds = await handle.boundingBox();
  if (!bounds) throw new Error("Split resize handle has no bounds");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

async function runCell(input: {
  page: Page;
  testInfo: TestInfo;
  agent: { id: string; workspaceId: string };
  cell: { name: string; theme: "light" | "dark"; fontSize: 14 | 21 };
  onCapture: (entry: Awaited<ReturnType<typeof capture>>) => void;
}) {
  const { page, testInfo, agent, cell, onCapture } = input;
  await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
  await setAppearance(page, cell.theme, cell.fontSize);
  await gotoAppShell(page);
  await waitForWorkspaceInSidebar(page, {
    serverId: getServerId(),
    workspaceId: agent.workspaceId,
  });
  await switchWorkspaceViaSidebar({
    page,
    serverId: getServerId(),
    workspaceId: agent.workspaceId,
  });
  await waitForWorkspaceTabsVisible(page);
  await page.getByTestId(`workspace-tab-agent_${agent.id}`).first().click();
  const root = page.getByTestId("message-input-root").filter({ visible: true }).first();
  await expect(root).toBeVisible();
  const textarea = root.locator("textarea[data-composer-input]");
  const original = await textarea.elementHandle();
  if (!original) throw new Error("Original composer textarea not mounted");
  await settleComposer(root);
  await expect.poll(async () => (await inspect(root)).savedLanguage).toBe("ru");
  const wide = await capture(page, root, testInfo, `${cell.name}-wide`);
  onCapture(wide);
  expect(wide.sample.viewportWidth).toBe(1280);
  expect(wide.sample.placeholder).toBe(RUSSIAN_PLACEHOLDER);
  expect(wide.sample.editable && wide.sample.empty && wide.sample.blurred).toBe(true);
  expect(
    wide.sample.loadedFaces.some(
      (face) => /Instrument Sans/.test(face.family) && face.status === "loaded",
    ),
  ).toBe(true);

  const visibleEmptyPanes = page
    .getByTestId("workspace-pane-empty-state")
    .filter({ visible: true });
  const emptyBefore = await visibleEmptyPanes.count();
  await runWorkspaceActionFromCommandCenter(page, "Разделить панель справа");
  await expect(visibleEmptyPanes).toHaveCount(emptyBefore + 1);
  await page.getByTestId(`workspace-tab-agent_${agent.id}`).first().click();
  await settleComposer(root);
  // The previous cell's split ratio survives pane closure. Move the high-text
  // split to a compact-pane width before measuring its localized placeholder.
  if (cell.fontSize === 21) await dragSplitDivider(page, -150);
  await expect
    .poll(async () => (await inspect(root)).inputWidth)
    .toBeLessThan(wide.sample.inputWidth - 100);
  const split = await capture(page, root, testInfo, `${cell.name}-split`);
  split.textareaRetained = await original.evaluate((node) => node.isConnected);
  onCapture(split);
  if (cell.fontSize === 14) {
    expect(split.sample.hintVisible).toBe(true);
    expect(split.sample.gap).not.toBeNull();
    expect(split.sample.gap ?? -Infinity).toBeGreaterThanOrEqual(8);
  }
  const splitTextarea = await textarea.elementHandle();
  if (!splitTextarea) throw new Error("Split composer textarea not mounted");
  const captures = [wide, split];

  if (cell.fontSize === 14) {
    await dragSplitDivider(page, -160);
    await expect
      .poll(async () => (await inspect(root)).inputWidth)
      .toBeLessThan(split.sample.inputWidth - 70);
    await expect.poll(async () => (await inspect(root)).hintVisible).toBe(false);
    const narrow = await capture(page, root, testInfo, `${cell.name}-narrow`);
    narrow.textareaRetained = await splitTextarea.evaluate(
      (node, candidate) => node === candidate,
      await textarea.elementHandle(),
    );
    expect(narrow.textareaRetained).toBe(true);
    onCapture(narrow);
    captures.push(narrow);

    // The first split sample is a measured, reachable fit for this same pane.
    // Restore that width, rather than assuming the reverse pointer delta equals
    // the requested narrowing delta after split-layout clamping.
    const fittingWidth = split.sample.inputWidth;
    const wideningDelta = Math.ceil(fittingWidth - narrow.sample.inputWidth + 16);
    expect(wideningDelta).toBeGreaterThan(70);
    await dragSplitDivider(page, wideningDelta);
    await expect
      .poll(async () => (await inspect(root)).inputWidth)
      .toBeGreaterThanOrEqual(fittingWidth - 2);
    await expect.poll(async () => (await inspect(root)).hintVisible).toBe(true);
    const reexpanded = await capture(page, root, testInfo, `${cell.name}-reexpanded`);
    reexpanded.textareaRetained = await splitTextarea.evaluate(
      (node, candidate) => node === candidate,
      await textarea.elementHandle(),
    );
    expect(reexpanded.textareaRetained).toBe(true);
    onCapture(reexpanded);
    captures.push(reexpanded);
  }

  const emptyPane = visibleEmptyPanes.last();
  await emptyPane.getByRole("button", { name: "Закрыть панель" }).click();
  await expect(visibleEmptyPanes).toHaveCount(emptyBefore);
  await settleComposer(root);
  await expect
    .poll(async () => (await inspect(root)).inputWidth)
    .toBeGreaterThan(split.sample.inputWidth + 100);
  const restored = await capture(page, root, testInfo, `${cell.name}-restored`);
  restored.textareaRetained = await splitTextarea.evaluate((node) => node.isConnected);

  onCapture(restored);
  captures.push(restored);
  for (const entry of captures) assertSample(entry);
  if (cell.fontSize === 14) {
    expect(wide.sample.hintVisible).toBe(true);
    expect(split.sample.hintVisible).toBe(true);
    expect(restored.sample.hintVisible).toBe(true);
  }
  return captures;
}

test("saved Russian composer hint follows real desktop split-pane width", async ({
  page,
}, testInfo: TestInfo) => {
  test.setTimeout(240_000);
  const hostRoot = path.resolve(__dirname, "../../../..");
  const daemonHome = process.env.E2E_OPENKALS_HOME;
  if (!daemonHome) throw new Error("Isolated daemon home missing");
  const daemonPort = Number(getE2EDaemonPort());
  const manifestPath = testInfo.outputPath("composer-split-locale-manifest.json");
  const manifest = {
    hostRevision: revision(hostRoot),
    sourceHashes: Object.fromEntries(
      await Promise.all(
        [...SOURCE_FILES, TEST_FILE].map(async (file) => [
          file,
          await hash(path.join(hostRoot, file)),
        ]),
      ),
    ),
    daemonHome,
    daemonPort,
    screenshotTiming:
      "Named cell screenshots are captured before public cleanup; Playwright's automatic failure screenshot is captured after this test's finally cleanup.",
    boundary: {
      workspaceId: null as string | null,
      agentId: null as string | null,
      agentStatusBefore: null as string | null,
      agentArchived: false,
      projectRemoved: false,
      defaultPortAccesses: [] as string[],
      daemonLogPath: null as string | null,
      daemonLogSha256: null as string | null,
    },
    cells: [] as Array<Awaited<ReturnType<typeof capture>>>,
    failure: null as string | null,
    cleanupErrors: [] as string[],
  };
  const observePort = (url: string) => {
    if (new URL(url).port === "6767") manifest.boundary.defaultPortAccesses.push(url);
  };
  page.on("request", (request) => observePort(request.url()));
  page.on("websocket", (socket) => observePort(socket.url()));
  let workspace: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
  let agentId: string | null = null;
  let agentCreateAttempted = false;
  let failure: unknown = null;

  try {
    expect(daemonPort).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 900 });
    workspace = await seedWorkspace({ repoPrefix: "composer-split-locale-" });
    manifest.boundary.workspaceId = workspace.workspaceId;

    // Select a supported locale through the actual Settings control, then verify persistence.
    await selectAndReloadRussian(page);

    agentCreateAttempted = true;
    const agent = await seedIdleMockAgent(workspace);
    agentId = agent.id;
    manifest.boundary.agentId = agent.id;
    await workspace.client.waitForAgentUpsert(
      agent.id,
      (snapshot) => snapshot.status === "idle",
      30_000,
    );
    manifest.boundary.agentStatusBefore =
      (await workspace.client.fetchAgent({ agentId: agent.id }))?.agent.status ?? null;
    expect(manifest.boundary.agentStatusBefore).toBe("idle");

    for (const cell of [
      { name: "light-14", theme: "light", fontSize: 14 },
      { name: "dark-21", theme: "dark", fontSize: 21 },
    ] as const) {
      await runCell({
        page,
        testInfo,
        agent,
        cell,
        onCapture: (entry) => manifest.cells.push(entry),
      });
    }
    expect(manifest.boundary.defaultPortAccesses).toEqual([]);
  } catch (error) {
    failure = error;
    manifest.failure = error instanceof Error ? error.message : String(error);
  } finally {
    if (workspace && agentId) {
      try {
        await workspace.client.archiveAgent(agentId);
        manifest.boundary.agentArchived = Boolean(
          (await workspace.client.fetchAgent({ agentId }))?.agent.archivedAt,
        );
        if (!manifest.boundary.agentArchived)
          manifest.cleanupErrors.push("Public agent archive not confirmed");
      } catch (error) {
        manifest.cleanupErrors.push(`archiveAgent: ${String(error)}`);
      }
    }
    if (workspace && (!agentCreateAttempted || manifest.boundary.agentArchived)) {
      try {
        const workspaceId = workspace.workspaceId;
        await workspace.client.removeProject(workspace.projectId);
        const remaining = await workspace.client.fetchWorkspaces();
        manifest.boundary.projectRemoved = !remaining.entries.some(
          (entry) => entry.id === workspaceId,
        );
        if (manifest.boundary.projectRemoved) await workspace.cleanup();
        else manifest.cleanupErrors.push("Workspace remains after public project removal");
      } catch (error) {
        manifest.cleanupErrors.push(`removeProject: ${String(error)}`);
      }
    } else if (workspace) {
      manifest.cleanupErrors.push("Preserved project because agent archive was not confirmed");
    }
    try {
      const logPath = testInfo.outputPath("isolated-daemon.log");
      await copyFile(path.join(daemonHome, "daemon.log"), logPath);
      manifest.boundary.daemonLogPath = logPath;
      manifest.boundary.daemonLogSha256 = await hash(logPath);
    } catch (error) {
      manifest.cleanupErrors.push(`copyDaemonLog: ${String(error)}`);
    }
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await testInfo.attach("composer-split-locale-manifest", {
      path: manifestPath,
      contentType: "application/json",
    });
  }
  if (failure) throw failure;
  expect(manifest.cleanupErrors).toEqual([]);
});
