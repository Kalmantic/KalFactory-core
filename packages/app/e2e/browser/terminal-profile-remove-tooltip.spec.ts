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

async function tabTo(page: Page, target: Locator, limit = 100): Promise<number> {
  for (let step = 1; step <= limit; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return step;
  }
  throw new Error("Remove profile was not reachable by natural Tab");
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
  await expect
    .poll(async () => {
      const paint = await label.evaluate((element) => {
        let surface: Element | null = element;
        let opacity = 1;
        for (let current: Element | null = element; current; current = current.parentElement) {
          opacity *= Number.parseFloat(getComputedStyle(current).opacity);
        }
        while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
          surface = surface.parentElement;
        }
        if (!surface) throw new Error("Remove tooltip has no painted surface");
        const rect = surface.getBoundingClientRect();
        return {
          rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
          color: getComputedStyle(element).color,
          background: getComputedStyle(surface).backgroundColor,
          opacity,
        };
      });
      return paint.opacity >= 0.999 &&
        paint.rect.x >= 0 &&
        paint.rect.y >= 0 &&
        paint.rect.right <= width &&
        paint.rect.bottom <= height &&
        contrastRatio(paint.color, paint.background) >= 4.5
        ? paint
        : null;
    })
    .not.toBeNull();
  return label.evaluate((element) => {
    let surface: Element | null = element;
    let opacity = 1;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
    }
    while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    if (!surface) throw new Error("Remove tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
    };
  });
}

async function dismissProfileConfirmation(page: Page, activate: () => Promise<void>) {
  const confirmation = new Promise<{ type: string; message: string }>((resolve) => {
    page.once("dialog", async (dialog) => {
      const details = { type: dialog.type(), message: dialog.message() };
      await dialog.dismiss();
      resolve(details);
    });
  });
  await activate();
  const details = await confirmation;
  expect(details.type).toBe("confirm");
  expect(details.message).toContain("Remove profile?");
  expect(details.message).toContain('Remove "Codex"?');
  return details;
}

test("Terminal profile Remove exposes desktop hover and keyboard help without deleting", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "terminal-profile-remove-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const sourcePaths = [
    "src/screens/settings/host-page.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/terminal-profile-remove-tooltip.spec.ts",
  ];
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      sourcePaths.map(async (file) => [
        file,
        createHash("sha256")
          .update(await readFile(path.join(process.cwd(), file)))
          .digest("hex"),
      ]),
    ),
  );
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const baselineProfiles = (await client.getDaemonConfig()).config.terminalProfiles ?? null;
  const baselineProfilesSha256 = createHash("sha256")
    .update(JSON.stringify(baselineProfiles))
    .digest("hex");
  const observations: Array<Record<string, unknown>> = [];
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let behaviorObserved = false;
  let profilesUnchanged: boolean | null = null;
  let daemonLogRetained = false;

  async function capture(file: string) {
    const image = await page.screenshot({ path: path.join(artifactRoot, file) });
    screenshots.push({ file, sha256: createHash("sha256").update(image).digest("hex") });
  }

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await gotoAppShell(page);
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme: nextTheme }));
      }, theme);
      await page.reload();
      await openSettings(page);
      await openSettingsHost(page, getServerId());
      await openHostSection(page, getServerId(), "terminals");

      const row = page.getByTestId("terminal-profile-row-codex");
      const remove = page.getByTestId("terminal-profile-remove-codex");
      const tooltip = page.locator("#overlay-root").getByText("Remove", { exact: true });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(remove).toBeVisible();
      await expect(remove).toHaveAttribute("aria-label", "Remove");
      await remove.scrollIntoViewIfNeeded();
      const rowRect = await row.boundingBox();
      const removeRect = await remove.boundingBox();
      if (!rowRect || !removeRect) throw new Error("Terminal profile row has no bounds");

      await remove.hover();
      const hoverVisible = await tooltipVisible(tooltip);
      const hoverPaint = hoverVisible ? await settledTooltip(tooltip, 1280, 800) : null;
      expect(await row.boundingBox()).toEqual(rowRect);
      expect(await remove.boundingBox()).toEqual(removeRect);
      await capture(`${theme}-hover.png`);

      await page.mouse.move(1100, 700);
      await expect(tooltip).toHaveCount(0);
      const tabSteps = await tabTo(page, remove);
      const focusVisible = await tooltipVisible(tooltip);
      const focusPaint = focusVisible ? await settledTooltip(tooltip, 1280, 800) : null;
      expect(await row.boundingBox()).toEqual(rowRect);
      expect(await remove.boundingBox()).toEqual(removeRect);
      await capture(`${theme}-focus.png`);

      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      const activation = theme === "dark" ? "Enter" : "pointer";
      const confirmation = await dismissProfileConfirmation(page, async () => {
        if (activation === "Enter") {
          await expect(remove).toBeFocused();
          await page.keyboard.press("Enter");
        } else {
          await remove.click();
        }
      });
      await expect(row).toBeVisible();
      await expect(remove).toBeEnabled();
      await page.mouse.move(1200, 700);
      await page.waitForTimeout(500);
      const tooltipAfterConfirmation = await tooltip.count();
      observations.push({
        theme,
        rowRect,
        removeRect,
        tabSteps,
        activation,
        confirmation,
        hoverVisible,
        focusVisible,
        hoverPaint,
        focusPaint,
        tooltipAfterConfirmation,
      });
      expect(tooltipAfterConfirmation).toBe(0);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const compactRemove = page.getByTestId("terminal-profile-remove-codex");
    await expect(compactRemove).toBeVisible();
    await expect(compactRemove).toHaveAttribute("aria-label", "Remove");
    await compactRemove.scrollIntoViewIfNeeded();
    await compactRemove.hover();
    await expect(page.locator("#overlay-root").getByText("Remove", { exact: true })).toHaveCount(0);
    const compactConfirmation = await dismissProfileConfirmation(page, () => compactRemove.click());
    await expect(page.getByTestId("terminal-profile-row-codex")).toBeVisible();
    await expect(compactRemove).toBeEnabled();
    observations.push({ compactConfirmation });
    await capture("compact-after-confirmation.png");

    behaviorObserved = observations
      .filter((observation) => observation.theme)
      .every(
        (observation) => observation.hoverVisible === true && observation.focusVisible === true,
      );
    expect(behaviorObserved).toBe(true);
  } finally {
    try {
      const currentProfiles = (await client.getDaemonConfig()).config.terminalProfiles ?? null;
      profilesUnchanged =
        createHash("sha256").update(JSON.stringify(currentProfiles)).digest("hex") ===
        baselineProfilesSha256;
    } finally {
      await client.close();
    }
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome) {
      try {
        await copyFile(path.join(daemonHome, "daemon.log"), path.join(artifactRoot, "daemon.log"));
        daemonLogRetained = true;
      } catch {
        daemonLogRetained = false;
      }
    }
    await writeFile(
      path.join(artifactRoot, "audit.json"),
      `${JSON.stringify(
        {
          boundary: "real Chrome Host Terminals Remove tooltip and dismissed confirmation",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256,
          daemonPort,
          daemonHome: daemonHome ?? null,
          baselineProfilesSha256,
          profilesUnchanged,
          behaviorObserved,
          observations,
          screenshots,
          daemonLogRetained,
        },
        null,
        2,
      )}\n`,
    );
    expect(profilesUnchanged).toBe(true);
    expect(daemonLogRetained).toBe(true);
  }
});
