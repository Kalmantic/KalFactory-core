import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  readScrollMetrics,
  scrollChatAwayFromBottom,
} from "../support/helpers/agent-bottom-anchor";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  expectTimelinePromptVisible,
  openAgentTimeline,
  seedLongMockAgentTimeline,
} from "../support/helpers/timeline-pagination";

const LABEL = "Scroll to bottom";
const WIDE_VIEWPORT = { width: 1440, height: 900 };

async function paintedTooltip(label: Locator) {
  return label.evaluate((element) => {
    let opacity = 1;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(ancestor).opacity);
    }
    const surface = element.closest('[data-testid="scroll-to-bottom-tooltip"]');
    if (!surface) throw new Error("Scroll-to-bottom tooltip has no painted surface");
    const rect = surface.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      color: getComputedStyle(element).color,
      background: getComputedStyle(surface).backgroundColor,
      opacity,
    };
  });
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

test("Scroll to bottom names its desktop hover and keyboard action without changing its return-to-tail behavior", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).not.toBe(6767);
  const artifactRoot = path.join(
    process.env.OPENKALS_E2E_TEMP_ROOT?.trim() || testInfo.outputDir,
    "agent-scroll-to-bottom-tooltip",
  );
  await mkdir(artifactRoot, { recursive: true });
  const sourcePaths = [
    "src/agent-stream/view.tsx",
    "src/i18n/resources/en.ts",
    "e2e/browser/agent-scroll-to-bottom-tooltip.spec.ts",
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
  const agent = await seedLongMockAgentTimeline({ turns: 12 });
  const observations: Array<Record<string, unknown>> = [];
  const screenshots: Array<{ file: string; sha256: string }> = [];
  let behaviorObserved = false;
  let cleanupReturned = false;
  let repoPathPresentAfterCleanup: boolean | null = null;
  let daemonLogRetained = false;
  try {
    await page.setViewportSize(WIDE_VIEWPORT);
    await openAgentTimeline(page, agent);
    await expectTimelinePromptVisible(page, agent.newestPrompt);

    for (const theme of ["light", "dark"] as const) {
      const expectedForeground = theme === "light" ? "rgb(20, 18, 13)" : "rgb(250, 253, 247)";
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme: nextTheme }));
      }, theme);
      await page.reload();
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      await scrollChatAwayFromBottom(page, { deltaY: -900, minDistanceFromBottom: 300 });

      const button = page.getByTestId("scroll-to-bottom-button").filter({ visible: true });
      const tooltip = page
        .locator("#overlay-root")
        .getByTestId("scroll-to-bottom-tooltip")
        .getByText(LABEL, { exact: true });
      await expect(button).toHaveCount(1);
      await expect(button).toHaveAttribute("aria-label", LABEL);
      const buttonRect = await button.boundingBox();
      if (!buttonRect) throw new Error("Scroll-to-bottom button has no bounds");
      expect(buttonRect.width).toBe(48);
      expect(buttonRect.height).toBe(48);
      await expect(tooltip).toHaveCount(0);

      await button.hover();
      await page.waitForTimeout(750);
      const hoverFile = `${theme}-hover.png`;
      const hoverImage = await page.screenshot({ path: path.join(artifactRoot, hoverFile) });
      screenshots.push({
        file: hoverFile,
        sha256: createHash("sha256").update(hoverImage).digest("hex"),
      });
      await expect(tooltip).toBeVisible();
      const hoverPaint = await paintedTooltip(tooltip);
      expect(hoverPaint.opacity).toBe(1);
      expect(hoverPaint.color).toBe(expectedForeground);
      expect(contrastRatio(hoverPaint.color, hoverPaint.background)).toBeGreaterThanOrEqual(4.5);
      expect(hoverPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.right).toBeLessThanOrEqual(WIDE_VIEWPORT.width);
      expect(hoverPaint.rect.bottom).toBeLessThanOrEqual(buttonRect.y);
      expect(await button.boundingBox()).toEqual(buttonRect);

      const lastOutlineTick = page.locator('[data-testid^="chat-outline-tick-"]').last();
      await lastOutlineTick.click();
      await expect(lastOutlineTick).toBeFocused();
      await scrollChatAwayFromBottom(page, { deltaY: -900, minDistanceFromBottom: 300 });
      await expect(button).toHaveCount(1);
      await expect(button).toBeVisible();
      await expect(lastOutlineTick).toBeFocused();
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Tab");
      const focusedButton = await page.evaluate(
        () => document.activeElement?.getAttribute("data-testid") === "scroll-to-bottom-button",
      );
      expect(focusedButton, "Tab from the adjacent outline tick focuses the scroll button").toBe(
        true,
      );
      await expect(button).toBeVisible();
      await page.waitForTimeout(750);
      await expect(tooltip).toBeVisible();
      const focusPaint = await paintedTooltip(tooltip);
      expect(focusPaint.opacity).toBe(1);
      expect(focusPaint.color).toBe(expectedForeground);
      expect(contrastRatio(focusPaint.color, focusPaint.background)).toBeGreaterThanOrEqual(4.5);
      expect(focusPaint.rect.bottom).toBeLessThanOrEqual(buttonRect.y);
      const outline = await button.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          width: style.outlineWidth,
          offset: style.outlineOffset,
          color: style.outlineColor,
          style: style.outlineStyle,
        };
      });
      expect(outline.width).toBe("2px");
      expect(outline.offset).toBe("2px");
      expect(outline.style).toBe("solid");
      expect(outline.color).toBe(expectedForeground);
      expect(await button.boundingBox()).toEqual(buttonRect);
      const focusFile = `${theme}-focus.png`;
      const focusImage = await page.screenshot({ path: path.join(artifactRoot, focusFile) });
      screenshots.push({
        file: focusFile,
        sha256: createHash("sha256").update(focusImage).digest("hex"),
      });
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect
        .poll(async () => (await readScrollMetrics(page)).distanceFromBottom)
        .toBeLessThanOrEqual(72);
      await expect(button).toHaveCount(0);
      observations.push({ theme, buttonRect, hoverPaint, focusPaint, outline, focusedButton });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await scrollChatAwayFromBottom(page, { deltaY: -900, minDistanceFromBottom: 300 });
    const compactButton = page.getByTestId("scroll-to-bottom-button").filter({ visible: true });
    await expect(compactButton).toHaveAttribute("aria-label", LABEL);
    await compactButton.hover();
    await expect(page.locator("#overlay-root").getByTestId("scroll-to-bottom-tooltip")).toHaveCount(
      0,
    );
    const compactFile = "compact.png";
    const compactImage = await page.screenshot({ path: path.join(artifactRoot, compactFile) });
    screenshots.push({
      file: compactFile,
      sha256: createHash("sha256").update(compactImage).digest("hex"),
    });
    await compactButton.click();
    await expect
      .poll(async () => (await readScrollMetrics(page)).distanceFromBottom)
      .toBeLessThanOrEqual(72);
    behaviorObserved = true;
  } finally {
    await agent.cleanup();
    cleanupReturned = true;
    repoPathPresentAfterCleanup = existsSync(agent.cwd);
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
          boundary: "real Chrome, public agent route, isolated daemon and seeded mock timeline",
          sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim(),
          sourceSha256,
          daemonPort,
          agentId: agent.agentId,
          workspaceId: agent.workspaceId,
          behaviorObserved,
          cleanupReturned,
          repoPathPresentAfterCleanup,
          daemonLogRetained,
          screenshots,
          observations,
        },
        null,
        2,
      )}\n`,
    );
  }
});
