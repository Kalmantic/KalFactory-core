import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { openHostSection, openSettingsHost } from "../support/helpers/settings";

async function tabTo(page: Page, target: Locator, limit = 100): Promise<number> {
  for (let step = 1; step <= limit; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return step;
  }
  throw new Error("Edit profile was not reachable by natural Tab");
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
    if (!surface) throw new Error("Edit profile tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
    };
  });
}

async function settledTooltip(label: Locator, width: number, height: number) {
  await expect
    .poll(async () => {
      const paint = await paintedTooltip(label);
      return (
        paint.opacity >= 0.999 &&
        paint.rect.x >= 0 &&
        paint.rect.y >= 0 &&
        paint.rect.right <= width &&
        paint.rect.bottom <= height
      );
    })
    .toBe(true);
  const paint = await paintedTooltip(label);
  expect(contrastRatio(paint.color, paint.background)).toBeGreaterThanOrEqual(4.5);
  return paint;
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

test("Terminal profile Edit profile exposes desktop hover and keyboard help without changing config", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "terminal-profile-edit-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const sourcePaths = [
    "src/screens/settings/host-page.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/terminal-profile-edit-tooltip.spec.ts",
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
  let daemonLogRetained = false;
  let profilesUnchanged: boolean | null = null;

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
      const edit = page.getByTestId("terminal-profile-edit-codex");
      const tooltip = page.locator("#overlay-root").getByText("Edit profile", { exact: true });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(edit).toBeVisible();
      await expect(edit).toHaveAttribute("aria-label", "Edit profile");
      await edit.scrollIntoViewIfNeeded();
      const rowRect = await row.boundingBox();
      const editRect = await edit.boundingBox();
      if (!rowRect || !editRect) throw new Error("Terminal profile row has no bounds");

      await edit.hover();
      const hoverVisible = await tooltipVisible(tooltip);
      const hoverPaint = hoverVisible ? await settledTooltip(tooltip, 1280, 800) : null;
      expect(await row.boundingBox()).toEqual(rowRect);
      expect(await edit.boundingBox()).toEqual(editRect);
      const hoverFile = `${theme}-hover.png`;
      const hoverImage = await page.screenshot({ path: path.join(artifactRoot, hoverFile) });
      screenshots.push({
        file: hoverFile,
        sha256: createHash("sha256").update(hoverImage).digest("hex"),
      });

      await page.mouse.move(1100, 700);
      await expect(tooltip).toHaveCount(0);
      const tabSteps = await tabTo(page, edit);
      const focusVisible = await tooltipVisible(tooltip);
      const focusPaint = focusVisible ? await settledTooltip(tooltip, 1280, 800) : null;
      expect(await row.boundingBox()).toEqual(rowRect);
      expect(await edit.boundingBox()).toEqual(editRect);
      const focusFile = `${theme}-focus.png`;
      const focusImage = await page.screenshot({ path: path.join(artifactRoot, focusFile) });
      screenshots.push({
        file: focusFile,
        sha256: createHash("sha256").update(focusImage).digest("hex"),
      });

      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      const activation = theme === "dark" ? "Enter" : "pointer";
      if (activation === "Enter") {
        await expect(edit).toBeFocused();
        await page.keyboard.press("Enter");
      } else {
        await edit.click();
      }
      const editTitle = page.getByText("Edit terminal profile", { exact: true });
      await expect(editTitle).toBeVisible();
      await expect(page.getByTestId("terminal-profile-name-input")).toHaveValue("Codex");
      const modalFile = `${theme}-edit-modal.png`;
      const modalImage = await page.screenshot({ path: path.join(artifactRoot, modalFile) });
      screenshots.push({
        file: modalFile,
        sha256: createHash("sha256").update(modalImage).digest("hex"),
      });
      await page.mouse.move(1200, 700);
      await page.keyboard.press("Escape");
      await expect(editTitle).not.toBeVisible();
      await page.waitForTimeout(500);
      const tooltipAfterModal = await tooltip.count();
      const focusAfterModal = await page.evaluate(() =>
        document.activeElement?.getAttribute("data-testid"),
      );
      observations.push({
        theme,
        rowRect,
        editRect,
        tabSteps,
        activation,
        focusAfterModal,
        tooltipAfterModal,
        hoverVisible,
        focusVisible,
        hoverPaint,
        focusPaint,
      });
      expect(tooltipAfterModal).toBe(0);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const compactEdit = page.getByTestId("terminal-profile-edit-codex");
    await expect(compactEdit).toBeVisible();
    await expect(compactEdit).toHaveAttribute("aria-label", "Edit profile");
    await compactEdit.scrollIntoViewIfNeeded();
    await compactEdit.hover();
    await expect(
      page.locator("#overlay-root").getByText("Edit profile", { exact: true }),
    ).toHaveCount(0);
    await compactEdit.click();
    await expect(page.getByText("Edit terminal profile", { exact: true })).toBeVisible();
    const compactFile = "compact-edit-modal.png";
    const compactImage = await page.screenshot({ path: path.join(artifactRoot, compactFile) });
    screenshots.push({
      file: compactFile,
      sha256: createHash("sha256").update(compactImage).digest("hex"),
    });
    await page.getByTestId("terminal-profile-cancel-button").click();
    await expect(page.getByText("Edit terminal profile", { exact: true })).not.toBeVisible();
    behaviorObserved = observations.every(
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
          boundary: "real Chrome Host Terminals Edit profile tooltip and activation",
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
