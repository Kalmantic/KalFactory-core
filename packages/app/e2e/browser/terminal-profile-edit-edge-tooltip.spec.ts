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

const VIEWPORT = { width: 751, height: 320 };
const OFFSET = 8;
const CLAMP_PADDING = 8;

interface TooltipPaint {
  rect: { x: number; y: number; right: number; bottom: number };
  color: string;
  background: string;
  opacity: number;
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

async function paintedTooltip(label: Locator): Promise<TooltipPaint> {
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

async function settledTooltip(label: Locator): Promise<TooltipPaint> {
  await expect
    .poll(async () => {
      const paint = await paintedTooltip(label);
      return (
        paint.opacity >= 0.999 &&
        paint.rect.x >= 0 &&
        paint.rect.y >= 0 &&
        paint.rect.right <= VIEWPORT.width &&
        paint.rect.bottom <= VIEWPORT.height
      );
    })
    .toBe(true);
  const paint = await paintedTooltip(label);
  expect(contrastRatio(paint.color, paint.background)).toBeGreaterThanOrEqual(4.5);
  return paint;
}

async function positionForBottomEdgePressure(page: Page, trigger: Locator, tooltipHeight: number) {
  const targetTriggerBottom = VIEWPORT.height - tooltipHeight - 4;
  const detailPane = page.getByTestId("settings-detail-pane");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const triggerRect = await trigger.boundingBox();
    if (!triggerRect) throw new Error("Terminal profile Edit profile has no edge-test geometry");
    const scrollDelta = triggerRect.y + triggerRect.height - targetTriggerBottom;
    if (Math.abs(scrollDelta) <= 1) return triggerRect;
    await detailPane.hover();
    await page.mouse.wheel(0, scrollDelta);
    await page.waitForTimeout(100);
  }

  const triggerRect = await trigger.boundingBox();
  if (!triggerRect) throw new Error("Terminal profile Edit profile lost edge-test geometry");
  throw new Error(
    `Terminal profile Edit profile could not reach bottom edge pressure: trigger bottom ${triggerRect.y + triggerRect.height}, target ${targetTriggerBottom}`,
  );
}

test("Terminal profile Edit profile flips above a pressured bottom viewport edge", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "terminal-profile-edit-edge-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const sourcePaths = [
    "src/components/ui/tooltip.tsx",
    "src/screens/settings-screen.tsx",
    "src/screens/settings/host-page.tsx",
    "e2e/browser/terminal-profile-edit-edge-tooltip.spec.ts",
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
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let observation: Record<string, unknown> | null = null;
  let profilesUnchanged: boolean | null = null;
  let daemonLogRetained = false;

  try {
    await page.setViewportSize(VIEWPORT);
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, getServerId());
    await openHostSection(page, getServerId(), "terminals");

    const trigger = page.getByTestId("terminal-profile-edit-agy");
    const tooltip = page.locator("#overlay-root").getByText("Edit profile", { exact: true });
    await expect(trigger).toBeVisible({ timeout: 30_000 });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.hover();
    await expect(tooltip).toBeVisible();
    const baselinePaint = await settledTooltip(tooltip);
    await page.mouse.move(700, 100);
    await expect(tooltip).toHaveCount(0);

    const tooltipHeight = baselinePaint.rect.bottom - baselinePaint.rect.y;
    const triggerRect = await positionForBottomEdgePressure(page, trigger, tooltipHeight);
    const bottomSpace = VIEWPORT.height - (triggerRect.y + triggerRect.height);
    const topSpace = triggerRect.y;
    expect(bottomSpace).toBeGreaterThanOrEqual(tooltipHeight);
    expect(bottomSpace).toBeLessThan(tooltipHeight + OFFSET + CLAMP_PADDING);
    expect(topSpace).toBeGreaterThanOrEqual(tooltipHeight + OFFSET + CLAMP_PADDING);

    await trigger.hover();
    await expect(tooltip).toBeVisible();
    const edgePaint = await settledTooltip(tooltip);
    expect(edgePaint.rect.bottom).toBeLessThanOrEqual(triggerRect.y - OFFSET + 0.5);
    const screenshot = await page.screenshot({
      path: path.join(artifactRoot, "bottom-edge-hover.png"),
    });
    screenshots.push({
      file: "bottom-edge-hover.png",
      sha256: createHash("sha256").update(screenshot).digest("hex"),
    });
    observation = { triggerRect, tooltipHeight, bottomSpace, topSpace, edgePaint };
  } finally {
    try {
      const profiles = (await client.getDaemonConfig()).config.terminalProfiles ?? null;
      profilesUnchanged =
        createHash("sha256").update(JSON.stringify(profiles)).digest("hex") ===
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
          boundary: "real Chrome Host Terminals Edit profile tooltip bottom-edge flip",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256,
          daemonPort,
          daemonHome: daemonHome ?? null,
          baselineProfilesSha256,
          profilesUnchanged,
          observation,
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
