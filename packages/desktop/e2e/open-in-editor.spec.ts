import { readFile, rm } from "node:fs/promises";
import { expect, test, type Page } from "../../app/e2e/support/fixtures";
import { gotoAppShell, openSettings } from "../../app/e2e/support/helpers/app";
import { installDesktopRuntime } from "./support/runtime";
import { clickSettingsBackToWorkspace } from "../../app/e2e/support/helpers/settings";

interface EditorOpenRecord {
  editorId: string;
  workspacePath: string;
  filePath?: string;
  line?: number;
  column?: number;
}

function requireE2EEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set.`);
  }
  return value;
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Expected RGB color: ${color}`);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

async function readEditorOpenRecords(recordPath: string): Promise<EditorOpenRecord[]> {
  try {
    const contents = await readFile(recordPath, "utf8");
    return contents
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as EditorOpenRecord);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function chooseEditorTarget(page: Page, targetId: "vscode"): Promise<void> {
  await expect(page.getByTestId("workspace-open-in-editor-primary")).toBeVisible({
    timeout: 30_000,
  });
  await page.getByTestId("workspace-open-in-editor-caret").click();
  await expect(page.getByTestId("workspace-open-in-editor-menu")).toBeVisible();
  await page.getByTestId(`workspace-open-in-editor-item-${targetId}`).click();
}

async function expectEditorOpened(input: {
  recordPath: string;
  editorId: string;
  path: string;
  afterCount: number;
}): Promise<void> {
  await expect
    .poll(
      async () => {
        const records = await readEditorOpenRecords(input.recordPath);
        return records
          .slice(input.afterCount)
          .some(
            (record) => record.editorId === input.editorId && record.workspacePath === input.path,
          );
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

test.describe("Workspace open in editor", () => {
  test("shows Choose editor help for the header caret", async ({
    page,
    withWorkspace,
  }, testInfo) => {
    test.setTimeout(150_000);

    const serverId = requireE2EEnv("E2E_SERVER_ID");
    await installDesktopRuntime(page, {
      serverId,
      editorTargets: [
        {
          id: "cursor",
          label: "Cursor",
          kind: "editor",
          icon: { kind: "symbol", name: "terminal" },
        },
        {
          id: "vscode",
          label: "VS Code",
          kind: "editor",
          icon: { kind: "symbol", name: "terminal" },
        },
      ],
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    const workspace = await withWorkspace({ prefix: "workspace-editor-help-" });
    await workspace.navigateTo();
    const caret = page.getByTestId("workspace-open-in-editor-caret");
    const tooltip = page.locator("#overlay-root").getByText("Choose editor", { exact: true });
    const menu = page.getByTestId("workspace-open-in-editor-menu");

    for (const { theme, fontSize } of [
      { theme: "light", fontSize: 14 },
      { theme: "dark", fontSize: 14 },
      { theme: "light", fontSize: 21 },
      { theme: "dark", fontSize: 21 },
    ] as const) {
      await page.evaluate(
        ({ nextTheme, nextFontSize }) => {
          const key = "@openkals:app-settings";
          const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
          localStorage.setItem(
            key,
            JSON.stringify({ ...saved, theme: nextTheme, uiBaseFontSize: nextFontSize }),
          );
        },
        { nextTheme: theme, nextFontSize: fontSize },
      );
      await page.reload();
      await expect(caret).toBeVisible();
      await expect(caret).toHaveAccessibleName("Choose editor");
      await page.mouse.move(1, 1);
      await expect(tooltip).toHaveCount(0);

      const beforeHover = await caret.boundingBox();
      if (!beforeHover) throw new Error("Choose editor caret has no bounds");
      await caret.hover();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toBeInViewport({ ratio: 1 });
      expect(await caret.boundingBox()).toEqual(beforeHover);
      const tooltipPaint = await tooltip.evaluate((element) => {
        let surface: Element | null = element;
        while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
          surface = surface.parentElement;
        }
        if (!surface) throw new Error("Choose editor tooltip has no painted surface");
        const rect = surface.getBoundingClientRect();
        return {
          foreground: getComputedStyle(element).color,
          background: getComputedStyle(surface).backgroundColor,
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        };
      });
      expect(
        contrastRatio(tooltipPaint.foreground, tooltipPaint.background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(tooltipPaint.rect.left).toBeGreaterThanOrEqual(0);
      expect(tooltipPaint.rect.top).toBeGreaterThanOrEqual(0);
      expect(tooltipPaint.rect.right).toBeLessThanOrEqual(1280);
      expect(tooltipPaint.rect.bottom).toBeLessThanOrEqual(800);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${fontSize}-hover.png`) });

      await page.mouse.move(1, 1);
      await expect(tooltip).toHaveCount(0);
      let focusedByTab = false;
      for (let step = 0; step < 100; step += 1) {
        await page.keyboard.press("Tab");
        if (await caret.evaluate((element) => document.activeElement === element)) {
          focusedByTab = true;
          break;
        }
      }
      expect(focusedByTab).toBe(true);
      await expect(tooltip).toBeVisible();
      await caret.click();
      await expect(menu).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(caret).toHaveCount(0);
    await expect(tooltip).toHaveCount(0);
  });

  test("keeps the selected editor target after leaving and returning to the workspace", async ({
    page,
    withWorkspace,
  }) => {
    test.setTimeout(90_000);

    const serverId = requireE2EEnv("E2E_SERVER_ID");
    const recordPath = requireE2EEnv("E2E_EDITOR_RECORD_PATH");
    await rm(recordPath, { force: true });
    await installDesktopRuntime(page, {
      serverId,
      editorTargets: [
        {
          id: "cursor",
          label: "Cursor",
          kind: "editor",
          icon: { kind: "symbol", name: "terminal" },
        },
        {
          id: "vscode",
          label: "VS Code",
          kind: "editor",
          icon: { kind: "symbol", name: "terminal" },
        },
      ],
      editorRecordPath: recordPath,
    });

    const workspace = await withWorkspace({ prefix: "workspace-editor-target-" });
    await workspace.navigateTo();

    await chooseEditorTarget(page, "vscode");
    await expectEditorOpened({
      recordPath,
      editorId: "vscode",
      path: workspace.repoPath,
      afterCount: 0,
    });
    const recordsAfterSelection = (await readEditorOpenRecords(recordPath)).length;

    await openSettings(page);
    await clickSettingsBackToWorkspace(page);
    await expect(page).toHaveURL(/\/workspace\//, { timeout: 30_000 });

    await page.getByTestId("workspace-open-in-editor-primary").click();
    await expectEditorOpened({
      recordPath,
      editorId: "vscode",
      path: workspace.repoPath,
      afterCount: recordsAfterSelection,
    });
    const recordsAfterReturnOpen = (await readEditorOpenRecords(recordPath)).length;

    await gotoAppShell(page);
    await workspace.navigateTo();
    await page.getByTestId("workspace-open-in-editor-primary").click();
    await expectEditorOpened({
      recordPath,
      editorId: "vscode",
      path: workspace.repoPath,
      afterCount: recordsAfterReturnOpen,
    });
  });
});
