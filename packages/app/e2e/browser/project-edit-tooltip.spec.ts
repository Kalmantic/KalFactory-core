import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openProjectSettings, openProjects } from "../support/helpers/project-settings";
import { gotoAppShell } from "../support/helpers/app";
import { openCompactSettings } from "../support/helpers/settings";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

async function scriptAddSourceHashes() {
  const hash = async (file: string) =>
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
  return {
    hostHead: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    productSha256: await hash(
      path.resolve(__dirname, "../../src/screens/project-settings-screen.tsx"),
    ),
    settingsGroupSha256: await hash(
      path.resolve(__dirname, "../../src/screens/settings/settings-group.tsx"),
    ),
    specSha256: await hash(__filename),
  };
}

interface ScriptAddEvidence {
  workspace: Awaited<ReturnType<typeof seedWorkspace>>;
  configPath: string;
  configBefore: string;
  observations: Record<string, unknown>;
  capture(page: Page, file: string): Promise<void>;
}

async function withScriptAddEvidence(
  testInfo: TestInfo,
  scenario: string,
  run: (evidence: ScriptAddEvidence) => Promise<void>,
) {
  const workspace = await seedWorkspace({
    repoPrefix: "scripts-add-tooltip-",
    repo: { openkalsConfig: { scripts: {} } },
  });
  const evidenceDir = testInfo.outputPath("scripts-add-evidence");
  await mkdir(evidenceDir, { recursive: true });
  const configPath = path.join(workspace.repoPath, "openkals.json");
  const observations: Record<string, unknown> = {
    scenario,
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
  };
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let error: unknown = null;
  let cleanupError: unknown = null;
  let cleanupConfirmed = false;
  try {
    expect(observations.daemonPort).not.toBe(6767);
    await run({
      workspace,
      configPath,
      configBefore: await readFile(configPath, "utf8"),
      observations,
      capture: async (page, file) => {
        const image = await page.screenshot({ path: path.join(evidenceDir, file) });
        screenshots.push({ file, sha256: createHash("sha256").update(image).digest("hex") });
      },
    });
  } catch (caught) {
    error = caught;
    throw caught;
  } finally {
    try {
      await workspace.cleanup();
      cleanupConfirmed = true;
    } catch (caught) {
      cleanupError = caught;
    }
    await writeFile(
      path.join(evidenceDir, "manifest.json"),
      JSON.stringify(
        {
          result: error || cleanupError ? "RED" : "GREEN",
          error: error ? String(error) : null,
          cleanupError: cleanupError ? String(cleanupError) : null,
          source: await scriptAddSourceHashes(),
          observations,
          screenshots,
          cleanupConfirmed,
        },
        null,
        2,
      ),
    );
  }
  if (cleanupError) throw cleanupError;
}

async function scriptAddTooltipPaint(tooltip: Locator) {
  return tooltip.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const text = element.querySelector("span") ?? element;
    let opacity = 1;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
    }
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      background: getComputedStyle(element).backgroundColor,
      textColor: getComputedStyle(text).color,
      opacity,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  });
}

async function expectPaintedScriptAddTooltip(tooltip: Locator, neutralText: string) {
  await expect(tooltip).toHaveText("Add script", { timeout: 5_000 });
  await expect.poll(async () => (await scriptAddTooltipPaint(tooltip)).opacity).toBe(1);
  const paint = await scriptAddTooltipPaint(tooltip);
  expect(paint.textColor).toBe(neutralText);
  expect(paint.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(paint.rect.x).toBeGreaterThanOrEqual(0);
  expect(paint.rect.y).toBeGreaterThanOrEqual(0);
  expect(paint.rect.right).toBeLessThanOrEqual(paint.viewport.width);
  expect(paint.rect.bottom).toBeLessThanOrEqual(paint.viewport.height);
  return paint;
}

async function expectOneCanceledScriptEditor(page: Page, evidence: ScriptAddEvidence) {
  const editor = page.getByTestId("script-edit-modal");
  await expect(editor).toHaveCount(1);
  await expect(page.getByTestId("script-edit-name")).toHaveValue("");
  await page.getByTestId("script-edit-cancel").click();
  await expect(editor).toHaveCount(0);
  expect(await readFile(evidence.configPath, "utf8")).toBe(evidence.configBefore);
}

async function tabToTarget(page: Page, target: Locator, label: string): Promise<number> {
  for (let step = 1; step <= 30; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return step;
  }
  throw new Error(`${label} was not reachable by natural Tab order`);
}

for (const theme of ["light", "dark"] as const) {
  test(`the Project Settings Add script icon explains itself on ${theme} hover and keyboard focus`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(100_000);
    await withScriptAddEvidence(testInfo, theme, async (evidence) => {
      const { workspace, observations } = evidence;
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.addInitScript((nextTheme) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: nextTheme }));
      }, theme);
      await openProjects(page);
      await openProjectSettings(page, workspace.projectDisplayName);

      const add = page.getByTestId("scripts-add-button");
      const tooltip = page.getByTestId("scripts-add-tooltip");
      const group = page.getByTestId("scripts-group");
      await expect(add).toHaveAttribute("role", "button");
      await expect(add).toHaveAttribute("aria-label", "Add script");
      const beforeBox = await add.boundingBox();
      await add.hover();
      const neutralText = await group
        .getByText("Scripts", { exact: true })
        .evaluate((element) => getComputedStyle(element).color);
      const hoverPaint = await expectPaintedScriptAddTooltip(tooltip, neutralText);
      expect(await add.boundingBox()).toEqual(beforeBox);
      await evidence.capture(page, "hover.png");
      observations.hoverPaint = hoverPaint;

      await add.click();
      await expect(tooltip).toHaveCount(0);
      await expectOneCanceledScriptEditor(page, evidence);
      observations.pointerEditorVisibleAndCanceledWithoutWrite = true;

      await page.mouse.move(0, 0);
      await group.getByTestId("scripts-group-info").click();
      await page.mouse.move(0, 0);
      const tabSteps = await tabToTarget(page, add, "Add script");
      await expect(add).toBeFocused();
      const focusPaint = await expectPaintedScriptAddTooltip(tooltip, neutralText);
      const focusOutline = await add.evaluate((element) => ({
        color: getComputedStyle(element).outlineColor,
        style: getComputedStyle(element).outlineStyle,
        width: getComputedStyle(element).outlineWidth,
        offset: getComputedStyle(element).outlineOffset,
      }));
      await evidence.capture(page, "focus.png");
      observations.keyboardFocus = { tabSteps, focusPaint, focusOutline, neutralText };
      expect(focusOutline).toEqual({
        color: neutralText,
        style: "solid",
        width: "2px",
        offset: "2px",
      });

      await page.keyboard.press("Shift+Tab");
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Tab");
      await expect(add).toBeFocused();
      await expect(tooltip).toHaveText("Add script");
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      await expect(add).toBeFocused();
      observations.blurAndEscapeDismissed = true;

      await page.keyboard.press("Enter");
      await expectOneCanceledScriptEditor(page, evidence);
      observations.enterEditorVisibleAndCanceledWithoutWrite = true;
    });
  });
}

test("the compact Project Settings Add script icon keeps its named action without a tooltip", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await withScriptAddEvidence(testInfo, "compact", async (evidence) => {
    const { workspace } = evidence;
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());
    await page.getByRole("button", { name: "Projects", exact: true }).click();
    await openProjectSettings(page, workspace.projectDisplayName);

    const add = page.getByTestId("scripts-add-button");
    const tooltip = page.getByTestId("scripts-add-tooltip");
    await expect(add).toBeVisible();
    await expect(add).toHaveAttribute("role", "button");
    await expect(add).toHaveAttribute("aria-label", "Add script");
    await add.hover();
    await expect(tooltip).toHaveCount(0);
    const group = page.getByTestId("scripts-group");
    const neutralText = await group
      .getByText("Scripts", { exact: true })
      .evaluate((element) => getComputedStyle(element).color);
    await group.getByTestId("scripts-group-info").click();
    await page.mouse.move(0, 0);
    const tabSteps = await tabToTarget(page, add, "Add script");
    await expect(add).toBeFocused();
    const focusOutline = await add.evaluate((element) => ({
      color: getComputedStyle(element).outlineColor,
      style: getComputedStyle(element).outlineStyle,
      width: getComputedStyle(element).outlineWidth,
      offset: getComputedStyle(element).outlineOffset,
    }));
    expect(focusOutline).toEqual({
      color: neutralText,
      style: "solid",
      width: "2px",
      offset: "2px",
    });
    await page.keyboard.press("Escape");
    await expect(
      page.getByText(
        "Long-running services and one-off commands you can launch from any agent in this project",
      ),
    ).toHaveCount(0);
    await expect(add).toBeFocused();
    await expect(tooltip).toHaveCount(0);
    evidence.observations.keyboardFocus = { tabSteps, focusOutline, neutralText };
    await evidence.capture(page, "compact.png");
    await add.click();
    await expectOneCanceledScriptEditor(page, evidence);
    evidence.observations.compactEditorVisibleAndCanceledWithoutWrite = true;
  });
});

for (const scenario of ["light", "dark", "compact"] as const) {
  test(`the Project Settings group info buttons have neutral keyboard focus on ${scenario}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(100_000);
    await withScriptAddEvidence(testInfo, `group-info-${scenario}`, async (evidence) => {
      const { workspace, observations } = evidence;
      if (scenario === "compact") {
        await page.setViewportSize({ width: 390, height: 844 });
        await gotoAppShell(page);
        await openCompactSettings(page, buildNewWorkspaceRoute());
        await page.getByRole("button", { name: "Projects", exact: true }).click();
      } else {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.emulateMedia({ colorScheme: scenario, reducedMotion: "reduce" });
        await page.addInitScript((nextTheme) => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: nextTheme }));
        }, scenario);
        await openProjects(page);
      }
      await openProjectSettings(page, workspace.projectDisplayName);

      await page.mouse.move(0, 0);
      await page.getByTestId("worktree-group-info").focus();
      await page.keyboard.press("Shift+Tab");
      const groupFocus: Record<string, unknown> = {};
      observations.groupFocus = groupFocus;
      const groups = [
        {
          id: "worktree-group",
          title: "Worktree lifecycle hooks",
          description: "Commands that run when a worktree is created or torn down for this project",
        },
        {
          id: "scripts-group",
          title: "Scripts",
          description:
            "Long-running services and one-off commands you can launch from any agent in this project",
        },
        {
          id: "metadata-group",
          title: "Metadata generation",
          description:
            "Project-specific instructions injected into the AI prompts used to generate names — use them to enforce your team's conventions like branch naming, commit style, or PR format",
        },
      ];
      for (const { id, title, description } of groups) {
        const group = page.getByTestId(id);
        const info = group.getByTestId(`${id}-info`);
        const tooltip = page.getByText(description, { exact: true });
        await expect(info).toHaveAttribute("aria-label", `About ${title}`);
        const neutralText = await group
          .getByText(title, { exact: true })
          .evaluate((element) => getComputedStyle(element).color);
        const beforeBox = await info.boundingBox();
        const tabSteps = await tabToTarget(page, info, `${title} info`);
        await expect(info).toBeFocused();
        await expect(tooltip).toBeVisible();
        await expect.poll(async () => (await scriptAddTooltipPaint(tooltip)).opacity).toBe(1);
        for (const other of groups) {
          if (other.id !== id) {
            await expect(page.getByText(other.description, { exact: true })).toHaveCount(0);
          }
        }
        await expect(
          page.getByText(
            "See docs for more details and the environment variables available to these commands",
            { exact: true },
          ),
        ).toHaveCount(0);
        const tooltipPaint = await scriptAddTooltipPaint(tooltip);
        expect(tooltipPaint.rect.x).toBeGreaterThanOrEqual(0);
        expect(tooltipPaint.rect.y).toBeGreaterThanOrEqual(0);
        expect(tooltipPaint.rect.right).toBeLessThanOrEqual(tooltipPaint.viewport.width);
        expect(tooltipPaint.rect.bottom).toBeLessThanOrEqual(tooltipPaint.viewport.height);
        const outline = await info.evaluate((element) => ({
          color: getComputedStyle(element).outlineColor,
          style: getComputedStyle(element).outlineStyle,
          width: getComputedStyle(element).outlineWidth,
          offset: getComputedStyle(element).outlineOffset,
        }));
        groupFocus[id] = { tabSteps, outline, neutralText, beforeBox, tooltipPaint };
        await evidence.capture(page, `${id}-focus.png`);
        expect(outline).toEqual({
          color: neutralText,
          style: "solid",
          width: "2px",
          offset: "2px",
        });
        expect(await info.boundingBox()).toEqual(beforeBox);
        await page.keyboard.press("Escape");
        await expect(tooltip).toHaveCount(0);
        await expect(info).toBeFocused();
      }
    });
  });
}

test("the Project Settings edit icon explains itself on hover and keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const workspace = await seedWorkspace({ repoPrefix: "project-edit-tooltip-" });

  try {
    await openProjects(page);
    await openProjectSettings(page, workspace.projectDisplayName);

    const edit = page.getByTestId("project-edit-button");
    const tooltip = page.getByTestId("project-edit-tooltip");
    await expect(edit).toHaveAttribute("role", "button");
    await expect(edit).toHaveAttribute("aria-label", "Edit project");

    await edit.hover();
    await expect(tooltip).toHaveText("Edit project", { timeout: 5_000 });
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);

    await edit.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(edit).toBeFocused();
    await expect(edit).toHaveCSS("outline-style", "solid");
    await expect(edit).toHaveCSS("outline-width", "2px");
    await expect(edit).toHaveCSS("outline-offset", "2px");
    await expect(tooltip).toHaveText("Edit project", { timeout: 5_000 });
    await page.screenshot({ path: testInfo.outputPath("project-edit-keyboard-focus.png") });

    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(edit).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible();
    await expect(tooltip).toHaveCount(0);
  } finally {
    await workspace.cleanup();
  }
});

test("the compact Project Settings edit icon keeps its accessible action without a tooltip", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const workspace = await seedWorkspace({ repoPrefix: "project-edit-compact-" });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());
    await page.getByRole("button", { name: "Projects", exact: true }).click();
    await openProjectSettings(page, workspace.projectDisplayName);

    const edit = page.getByTestId("project-edit-button");
    const tooltip = page.getByTestId("project-edit-tooltip");
    await expect(edit).toBeVisible();
    await expect(edit).toHaveAttribute("role", "button");
    await expect(edit).toHaveAttribute("aria-label", "Edit project");
    await edit.hover();
    await expect(tooltip).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("project-edit-compact.png") });

    await edit.click();
    await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible();
  } finally {
    await workspace.cleanup();
  }
});
