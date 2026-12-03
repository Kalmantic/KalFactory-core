import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import { openHostSection, openSettingsHost } from "../support/helpers/settings";

const LABEL = "Add terminal profile";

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
  throw new Error("Add terminal profile was not reachable by natural Tab");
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

async function paintedTooltip(label: Locator) {
  return label.evaluate((element) => {
    let surface: Element | null = element;
    let opacity = 1;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
    }
    while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    if (!surface) throw new Error("Add terminal profile tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
    };
  });
}

async function settledTooltip(label: Locator, trigger: Locator) {
  await expect
    .poll(async () => {
      const paint = await paintedTooltip(label);
      return (
        paint.opacity >= 0.999 &&
        paint.rect.x >= 0 &&
        paint.rect.y >= 0 &&
        paint.rect.right <= 1280 &&
        paint.rect.bottom <= 800
      );
    })
    .toBe(true);
  const paint = await paintedTooltip(label);
  const triggerRect = await trigger.boundingBox();
  if (!triggerRect) throw new Error("Add terminal profile trigger has no geometry");
  expect(paint.rect.y).toBeGreaterThanOrEqual(triggerRect.y + triggerRect.height - 1);
  expect(contrastRatio(paint.color, paint.background)).toBeGreaterThanOrEqual(4.5);
  return paint;
}

async function tooltipVisible(label: Locator): Promise<boolean> {
  return label
    .waitFor({ state: "visible", timeout: 1_500 })
    .then(() => true)
    .catch(() => false);
}

test("Terminal profiles Add has named hover/focus help and preserves config until Save", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "terminal-profile-add-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const sourcePaths = [
    "src/screens/settings/host-page.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/terminal-profile-add-tooltip.spec.ts",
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
  let profilesUnchanged: boolean | null = null;
  let daemonLogSha256: string | null = null;
  let clientClosed = false;

  async function capture(file: string) {
    const image = await page.screenshot({ path: path.join(artifactRoot, file) });
    screenshots.push({ file, sha256: createHash("sha256").update(image).digest("hex") });
  }

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const theme of ["light", "dark"] as const) {
      step = `${theme}-wide`;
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

      const section = page.getByTestId("terminal-profiles-section");
      const add = page.getByTestId("terminal-profiles-add-button");
      const modal = page.getByTestId("terminal-profile-edit-modal");
      const tooltip = page.locator("#overlay-root").getByText(LABEL, { exact: true });
      await expect(section).toBeVisible({ timeout: 30_000 });
      await expect(add).toBeVisible();
      await expect(add).toBeEnabled();
      await expect(modal).not.toBeVisible();
      await add.scrollIntoViewIfNeeded();
      const sectionRect = await section.boundingBox();
      const triggerRect = await add.boundingBox();
      if (!sectionRect || !triggerRect) throw new Error("Terminal profile Add has no geometry");

      step = `${theme}-hover`;
      await add.hover();
      const hoverVisible = await tooltipVisible(tooltip);
      const accessibleName = await add.getAttribute("aria-label");
      observations.push({
        theme,
        stage: "hover",
        accessibleName,
        hoverVisible,
        sectionRect,
        triggerRect,
      });
      expect(accessibleName).toBe(LABEL);
      expect(hoverVisible).toBe(true);
      const hoverPaint = await settledTooltip(tooltip, add);
      await capture(`${theme}-hover.png`);
      expect(await section.boundingBox()).toEqual(sectionRect);
      expect(await add.boundingBox()).toEqual(triggerRect);
      await expect(modal).not.toBeVisible();

      await page.mouse.move(1200, 700);
      await expect(tooltip).toHaveCount(0);
      step = `${theme}-focus`;
      const tabSteps = await tabTo(page, add);
      await expect(tooltip).toBeVisible();
      const focusPaint = await settledTooltip(tooltip, add);
      expect(await add.boundingBox()).toEqual(triggerRect);
      await capture(`${theme}-focus.png`);
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      await expect(add).toBeFocused();
      await expect(modal).not.toBeVisible();

      step = `${theme}-activation`;
      const activation = theme === "dark" ? "Enter" : "pointer";
      if (activation === "Enter") await page.keyboard.press("Enter");
      else await add.click();
      await expect(modal).toBeVisible();
      await expect(modal.getByText(LABEL, { exact: true })).toBeVisible();
      await capture(`${theme}-modal.png`);
      await page.mouse.move(1200, 700);
      await page.getByTestId("terminal-profile-cancel-button").click();
      await expect(modal).not.toBeVisible();
      observations.push({
        theme,
        stage: "activation",
        tabSteps,
        activation,
        hoverPaint,
        focusPaint,
      });
    }

    step = "compact";
    await page.setViewportSize({ width: 390, height: 844 });
    const compactAdd = page.getByTestId("terminal-profiles-add-button");
    const compactModal = page.getByTestId("terminal-profile-edit-modal");
    await expect(compactAdd).toBeVisible();
    await expect(compactAdd).toHaveAttribute("aria-label", LABEL);
    await compactAdd.scrollIntoViewIfNeeded();
    await compactAdd.hover();
    await expect(page.locator("#overlay-root").getByText(LABEL, { exact: true })).toHaveCount(0);
    await capture("compact-action.png");
    await compactAdd.click();
    await expect(compactModal).toBeVisible();
    await expect(compactModal.getByText(LABEL, { exact: true })).toBeVisible();
    await capture("compact-modal.png");
    await page.getByTestId("terminal-profile-cancel-button").click();
    await expect(compactModal).not.toBeVisible();
    behaviorObserved = true;
  } finally {
    try {
      const currentProfiles = (await client.getDaemonConfig()).config.terminalProfiles ?? null;
      profilesUnchanged =
        createHash("sha256").update(JSON.stringify(currentProfiles)).digest("hex") ===
        baselineProfilesSha256;
    } catch {
      profilesUnchanged = null;
    }
    try {
      await client.close();
      clientClosed = true;
    } catch {
      clientClosed = false;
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
    const completed =
      behaviorObserved && profilesUnchanged === true && clientClosed && daemonLogSha256 !== null;
    await writeFile(
      path.join(artifactRoot, "audit.json"),
      `${JSON.stringify(
        {
          boundary: "real Chrome Host Terminals Add profile tooltip and activation",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256,
          daemonPort,
          daemonHome: daemonHome ?? null,
          step,
          baselineProfilesSha256,
          profilesUnchanged,
          clientClosed,
          behaviorObserved,
          completed,
          observations,
          screenshots,
          daemonLogSha256,
        },
        null,
        2,
      )}\n`,
    );
    if (behaviorObserved) expect(completed).toBe(true);
  }
});
