import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { DEFAULT_TERMINAL_PROFILES } from "@openkals/protocol/terminal-profiles";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import { openHostSection, openSettingsHost } from "../support/helpers/settings";

async function hashFile(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function tabTo(page: Page, target: Locator): Promise<number> {
  for (let step = 1; step <= 100; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return step;
  }
  throw new Error("Terminal profile move action was not reachable by natural Tab");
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

async function tooltipVisible(label: Locator): Promise<boolean> {
  return label
    .waitFor({ state: "visible", timeout: 1_200 })
    .then(() => true)
    .catch(() => false);
}

async function settledTooltip(label: Locator, width: number, height: number) {
  const measure = () =>
    label.evaluate((element) => {
      let surface: Element | null = element;
      let opacity = 1;
      for (let current: Element | null = element; current; current = current.parentElement) {
        opacity *= Number.parseFloat(getComputedStyle(current).opacity);
      }
      while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
        surface = surface.parentElement;
      }
      if (!surface) throw new Error("Move tooltip has no painted surface");
      const rect = surface.getBoundingClientRect();
      return {
        rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
        color: getComputedStyle(element).color,
        background: getComputedStyle(surface).backgroundColor,
        fontSize: getComputedStyle(element).fontSize,
        opacity,
      };
    });
  await expect
    .poll(async () => {
      const paint = await measure();
      return (
        paint.opacity >= 0.999 &&
        paint.rect.x >= 0 &&
        paint.rect.y >= 0 &&
        paint.rect.right <= width &&
        paint.rect.bottom <= height &&
        contrastRatio(paint.color, paint.background) >= 4.5
      );
    })
    .toBe(true);
  return measure();
}

// One isolated browser session binds both visual modes to the same public reorder and reversal.
// eslint-disable-next-line complexity
test("Terminal profile Move up/down exposes positional desktop help and preserves reorder", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "terminal-profile-move-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const sourcePaths = [
    "src/screens/settings/host-page.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/terminal-profile-move-tooltip.spec.ts",
  ];
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      sourcePaths.map(async (file) => [file, await hashFile(path.join(process.cwd(), file))]),
    ),
  );
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const baselineProfiles = (await client.getDaemonConfig()).config.terminalProfiles ?? null;
  const baselineProfilesSha256 = createHash("sha256")
    .update(JSON.stringify(baselineProfiles))
    .digest("hex");
  const observations: Array<Record<string, unknown>> = [];
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let step = "setup";
  let behaviorObserved = false;
  let profilesUnchangedBeforeActivation: boolean | null = null;
  let finalProfilesMatchDefaults: boolean | null = null;
  let daemonLogSha256: string | null = null;

  async function capture(file: string) {
    const image = await page.screenshot({ path: path.join(artifactRoot, file) });
    screenshots.push({ file, sha256: createHash("sha256").update(image).digest("hex") });
  }

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const theme of ["light", "dark"] as const) {
      step = `${theme}-setup`;
      await page.emulateMedia({ colorScheme: theme });
      await gotoAppShell(page);
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(
          key,
          JSON.stringify({
            ...saved,
            theme: nextTheme,
            uiBaseFontSize: nextTheme === "dark" ? 21 : 14,
          }),
        );
      }, theme);
      await page.reload();
      await openSettings(page);
      await openSettingsHost(page, getServerId());
      await openHostSection(page, getServerId(), "terminals");

      const row = page.getByTestId("terminal-profile-row-codex");
      await expect(row).toBeVisible({ timeout: 30_000 });
      for (const move of ["up", "down"] as const) {
        step = `${theme}-${move}`;
        const label = move === "up" ? "Move up" : "Move down";
        const action = page.getByTestId(`terminal-profile-move-${move}-codex`);
        const tooltip = page.locator("#overlay-root").getByText(label, { exact: true });
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
        await expect(action).toHaveAttribute("aria-label", label);
        await action.scrollIntoViewIfNeeded();
        const rowRect = await row.boundingBox();
        const actionRect = await action.boundingBox();
        if (!rowRect || !actionRect) throw new Error(`${label} row or action has no bounds`);

        await action.hover();
        const hoverVisible = await tooltipVisible(tooltip);
        const hoverPaint = hoverVisible ? await settledTooltip(tooltip, 1280, 800) : null;
        await capture(`${theme}-${move}-hover.png`);
        expect(await row.boundingBox()).toEqual(rowRect);
        expect(await action.boundingBox()).toEqual(actionRect);
        await page.mouse.move(1200, 700);
        await expect(tooltip).toHaveCount(0);

        const tabSteps = await tabTo(page, action);
        const focusVisible = await tooltipVisible(tooltip);
        const focusPaint = focusVisible ? await settledTooltip(tooltip, 1280, 800) : null;
        await capture(`${theme}-${move}-focus.png`);
        expect(await action.boundingBox()).toEqual(actionRect);
        await page.keyboard.press("Escape");
        await expect(tooltip).toHaveCount(0);
        await expect(action).toBeFocused();
        observations.push({
          theme,
          move,
          rowRect,
          actionRect,
          tabSteps,
          hoverVisible,
          focusVisible,
          hoverPaint,
          focusPaint,
        });
      }

      const disabled = [
        { action: page.getByTestId("terminal-profile-move-up-claude"), label: "Move up" },
        { action: page.getByTestId("terminal-profile-move-down-agy"), label: "Move down" },
      ];
      for (const boundary of disabled) {
        await expect(boundary.action).toBeDisabled();
        await boundary.action.scrollIntoViewIfNeeded();
        const rect = await boundary.action.boundingBox();
        if (!rect) throw new Error("Disabled positional action has no bounds");
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await page.waitForTimeout(550);
        await expect(
          page.locator("#overlay-root").getByText(boundary.label, { exact: true }),
        ).toHaveCount(0);
      }
      observations.push({ theme, boundariesDisabledWithoutDelayedTooltip: true });
    }

    step = "desktop-reorder";
    profilesUnchangedBeforeActivation =
      JSON.stringify((await client.getDaemonConfig()).config.terminalProfiles ?? null) ===
      JSON.stringify(baselineProfiles);
    expect(profilesUnchangedBeforeActivation).toBe(true);
    const hoverAndFocusObserved = observations
      .filter((observation) => observation.move)
      .every(
        (observation) => observation.hoverVisible === true && observation.focusVisible === true,
      );
    expect(hoverAndFocusObserved).toBe(true);
    expect((await client.getDaemonConfig()).config.terminalProfiles ?? null).toEqual(
      baselineProfiles,
    );
    const movedUp = [
      DEFAULT_TERMINAL_PROFILES[1]!,
      DEFAULT_TERMINAL_PROFILES[0]!,
      ...DEFAULT_TERMINAL_PROFILES.slice(2),
    ];
    const desktopUp = page.getByTestId("terminal-profile-move-up-codex");
    const desktopUpTabSteps = await tabTo(page, desktopUp);
    await expect(desktopUp).toBeFocused();
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await client.getDaemonConfig()).config.terminalProfiles)
      .toEqual(movedUp);
    const nowFirstUp = page.getByTestId("terminal-profile-move-up-codex");
    await expect(nowFirstUp).toBeDisabled();
    await nowFirstUp.scrollIntoViewIfNeeded();
    const nowFirstRect = await nowFirstUp.boundingBox();
    if (!nowFirstRect) throw new Error("Reordered disabled Move up has no bounds");
    await page.mouse.move(
      nowFirstRect.x + nowFirstRect.width / 2,
      nowFirstRect.y + nowFirstRect.height / 2,
    );
    await page.waitForTimeout(550);
    await expect(page.locator("#overlay-root").getByText("Move up", { exact: true })).toHaveCount(
      0,
    );
    await page.getByTestId("terminal-profile-move-down-codex").click();
    await expect
      .poll(async () => (await client.getDaemonConfig()).config.terminalProfiles)
      .toEqual(DEFAULT_TERMINAL_PROFILES);
    observations.push({
      stage: "desktop-reorder",
      activation: "natural Tab then Enter",
      desktopUpTabSteps,
      movedUpIds: movedUp.map((p) => p.id),
    });
    await capture("dark-reordered-back.png");

    step = "compact";
    await page.setViewportSize({ width: 390, height: 844 });
    const compactUp = page.getByTestId("terminal-profile-move-up-codex");
    const compactDown = page.getByTestId("terminal-profile-move-down-codex");
    await expect(compactUp).toBeVisible();
    await expect(compactDown).toBeVisible();
    await expect(compactUp).toHaveAttribute("aria-label", "Move up");
    await expect(compactDown).toHaveAttribute("aria-label", "Move down");
    await compactDown.scrollIntoViewIfNeeded();
    await compactDown.hover();
    await page.waitForTimeout(550);
    await expect(page.locator("#overlay-root").getByText("Move down", { exact: true })).toHaveCount(
      0,
    );
    await compactDown.click();
    const movedDown = [
      DEFAULT_TERMINAL_PROFILES[0]!,
      DEFAULT_TERMINAL_PROFILES[2]!,
      DEFAULT_TERMINAL_PROFILES[1]!,
      ...DEFAULT_TERMINAL_PROFILES.slice(3),
    ];
    await expect
      .poll(async () => (await client.getDaemonConfig()).config.terminalProfiles)
      .toEqual(movedDown);
    await compactUp.click();
    await expect
      .poll(async () => (await client.getDaemonConfig()).config.terminalProfiles)
      .toEqual(DEFAULT_TERMINAL_PROFILES);
    observations.push({ stage: "compact", movedDownIds: movedDown.map((p) => p.id) });
    await capture("compact-reordered-back.png");
    behaviorObserved = true;
  } finally {
    try {
      finalProfilesMatchDefaults =
        JSON.stringify((await client.getDaemonConfig()).config.terminalProfiles) ===
        JSON.stringify(DEFAULT_TERMINAL_PROFILES);
    } finally {
      await client.close();
    }
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome) {
      try {
        const retainedLog = path.join(artifactRoot, "daemon.log");
        await copyFile(path.join(daemonHome, "daemon.log"), retainedLog);
        daemonLogSha256 = await hashFile(retainedLog);
      } catch {
        daemonLogSha256 = null;
      }
    }
    await writeFile(
      path.join(artifactRoot, "audit.json"),
      `${JSON.stringify(
        {
          boundary: "real Chrome Host Terminals positional Move tooltips and public reorder",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256,
          daemonPort,
          daemonHome: daemonHome ?? null,
          baselineProfilesSha256,
          baselineProfileIds: (baselineProfiles ?? DEFAULT_TERMINAL_PROFILES).map((p) => p.id),
          profilesUnchangedBeforeActivation,
          finalProfilesMatchDefaults,
          behaviorObserved,
          completed:
            behaviorObserved && finalProfilesMatchDefaults === true && daemonLogSha256 !== null,
          step,
          observations,
          screenshots,
          daemonLogSha256,
        },
        null,
        2,
      )}\n`,
    );
    expect(daemonLogSha256).not.toBeNull();
    if (behaviorObserved) expect(finalProfilesMatchDefaults).toBe(true);
  }
});
