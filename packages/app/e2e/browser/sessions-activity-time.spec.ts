import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { createIdleAgent, openSessions } from "../support/helpers/archive-tab";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";

const SOURCE = "packages/app/e2e/browser/sessions-activity-time.spec.ts";
const ROW_SOURCE = "packages/app/src/components/agent-list.tsx";
const CELLS = [
  { theme: "light", width: 1280, fontSize: 14 },
  { theme: "dark", width: 1280, fontSize: 14 },
  { theme: "light", width: 1280, fontSize: 21 },
  { theme: "dark", width: 1280, fontSize: 21 },
  { theme: "light", width: 390, fontSize: 14 },
  { theme: "dark", width: 390, fontSize: 14 },
  { theme: "light", width: 390, fontSize: 21 },
  { theme: "dark", width: 390, fontSize: 21 },
] as const;

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function trimmedText(locator: Locator): Promise<string> {
  return (await locator.textContent())?.trim() ?? "";
}

async function assertTimeGeometry(time: Locator, fontSize: number, width: number) {
  const geometry = await time.evaluate((node) => {
    const text = node.getBoundingClientRect();
    const glyphRange = document.createRange();
    glyphRange.selectNodeContents(node);
    const glyphs = Array.from(glyphRange.getClientRects()).map((rect) => ({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    }));
    return {
      text: { left: text.left, right: text.right, top: text.top, bottom: text.bottom },
      glyphs,
      fontSize: Number.parseFloat(getComputedStyle(node).fontSize),
      viewport: { width: innerWidth, height: innerHeight },
    };
  });
  expect(geometry.fontSize).toBe(fontSize);
  expect(geometry.glyphs.length).toBeGreaterThan(0);
  for (const glyph of geometry.glyphs) {
    expect(glyph.left).toBeGreaterThanOrEqual(-1);
    expect(glyph.right).toBeLessThanOrEqual(width + 1);
    expect(glyph.top).toBeGreaterThanOrEqual(-1);
    expect(glyph.bottom).toBeLessThanOrEqual(801);
    if (width > 719) {
      expect(glyph.left).toBeGreaterThanOrEqual(geometry.text.left - 1);
      expect(glyph.right).toBeLessThanOrEqual(geometry.text.right + 1);
    }
  }
  return geometry;
}

test("History activity time stays current and reveals the daemon timestamp accessibly", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const repo = path.resolve(process.cwd(), "../..");
  const audit: Record<string, unknown> = {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim(),
    testSourceSha256: await sha256(path.join(repo, SOURCE)),
    rowSourceSha256: await sha256(path.join(repo, ROW_SOURCE)),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    cells: [] as Array<Record<string, unknown>>,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const workspace = await seedWorkspace({ repoPrefix: "sessions-time-" });
  const title = `Activity time ${randomUUID().slice(0, 8)}`;
  try {
    const agent = await createIdleAgent(workspace.client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title,
    });
    const history = await workspace.client.fetchAgentHistory();
    const publicAgent = history.entries.find((entry) => entry.agent.id === agent.id)?.agent as
      | { id: string; updatedAt?: string }
      | undefined;
    expect(publicAgent?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    audit.publicUpdatedAt = publicAgent?.updatedAt;

    await gotoAppShell(page);
    await openSessions(page);
    const row = page.getByTestId(`agent-row-${getServerId()}-${agent.id}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    for (const [index, cell] of CELLS.entries()) {
      await page.setViewportSize({ width: cell.width, height: 800 });
      await page.emulateMedia({ colorScheme: cell.theme });
      await page.evaluate(({ theme, fontSize }) => {
        localStorage.setItem(
          "@openkals:app-settings",
          JSON.stringify({ theme, uiBaseFontSize: fontSize }),
        );
      }, cell);
      await gotoAppShell(page);
      if (cell.width <= 719) {
        await page.getByRole("button", { name: "Open menu" }).click();
      }
      await openSessions(page);
      await expect(page.getByText("History", { exact: true }).last()).toBeVisible({
        timeout: 30_000,
      });
      await expect(row).toBeVisible({ timeout: 30_000 });
      const time = row.getByTestId("session-activity-time");
      await expect(time).toBeVisible();
      const expectedAbsolute = await page.evaluate(
        (iso) =>
          new Intl.DateTimeFormat(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
            timeZoneName: "short",
          }).format(new Date(iso)),
        publicAgent!.updatedAt!,
      );
      const relative = await trimmedText(time);
      expect(relative.length).toBeGreaterThan(0);
      const geometry = await assertTimeGeometry(time, cell.fontSize, cell.width);

      const cellAudit: Record<string, unknown> = { ...cell, relative, expectedAbsolute, geometry };
      if (cell.width > 719) {
        const trigger = row.getByTestId("session-activity-trigger");
        await expect(trigger).toHaveAttribute("tabindex", "0");
        await trigger.hover();
        const tooltip = page.getByTestId("session-activity-tooltip");
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText(expectedAbsolute);
        const hoverScreenshot = testInfo.outputPath(`${index}-desktop-hover.png`);
        await page.screenshot({ path: hoverScreenshot });
        cellAudit.hoverSha256 = await sha256(hoverScreenshot);
        await page.mouse.move(cell.width - 8, 790);
        await expect(tooltip).not.toBeVisible();
        await trigger.focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(trigger).toBeFocused();
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText(expectedAbsolute);
        await expect(trigger).toHaveCSS("outline-width", "2px");
        const focusScreenshot = testInfo.outputPath(`${index}-desktop-focus.png`);
        await page.screenshot({ path: focusScreenshot });
        cellAudit.focusSha256 = await sha256(focusScreenshot);
        (audit.cells as Array<Record<string, unknown>>).push(cellAudit);
        await page.keyboard.press("Escape");
        await expect(tooltip).not.toBeVisible();
        if (index === 0) {
          await page.keyboard.press("Enter");
          await expect(page).toHaveURL(/\/sessions(?:\?.*)?$/);
          await page.keyboard.press("Space");
          await expect(page).toHaveURL(/\/sessions(?:\?.*)?$/);
          audit.desktopTimestampKeyboardStayedInHistory = true;
          await trigger.click();
          await expect(page).toHaveURL(/\/workspace\//, { timeout: 30_000 });
          audit.desktopTimestampPointerActivatedRow = true;
          await gotoAppShell(page);
          await openSessions(page);
          await expect(row).toBeVisible({ timeout: 30_000 });
          const mountedTime = row.getByTestId("session-activity-time");
          const before = await trimmedText(mountedTime);
          const publicMillis = Date.parse(publicAgent!.updatedAt!);
          const nextThreshold =
            publicMillis + (Math.floor((Date.now() - publicMillis) / 60_000) + 1) * 60_000;
          const nextEligibleWallTick = Math.ceil(nextThreshold / 60_000) * 60_000;
          const waitMs = Math.min(
            130_000,
            Math.max(10_000, nextEligibleWallTick - Date.now() + 10_000),
          );
          audit.minuteTickContract = {
            before,
            nextEligibleWallTick: new Date(nextEligibleWallTick).toISOString(),
            waitMs,
          };
          await expect
            .poll(async () => trimmedText(mountedTime), { timeout: waitMs })
            .not.toBe(before);
          const after = await trimmedText(mountedTime);
          const publicAfter = await workspace.client.fetchAgentHistory();
          const sameAgent = publicAfter.entries.find((entry) => entry.agent.id === agent.id)
            ?.agent as { updatedAt?: string } | undefined;
          expect(sameAgent?.updatedAt).toBe(publicAgent?.updatedAt);
          audit.minuteTransition = { before, after, publicUpdatedAt: sameAgent?.updatedAt };
        }
      } else {
        await expect(time).toHaveAttribute("aria-label", `${relative}, ${expectedAbsolute}`);
        await time.hover();
        await expect(page.getByTestId("session-activity-tooltip")).toHaveCount(0);
        const screenshot = testInfo.outputPath(`${index}-compact.png`);
        await page.screenshot({ path: screenshot });
        cellAudit.screenshotSha256 = await sha256(screenshot);
        (audit.cells as Array<Record<string, unknown>>).push(cellAudit);
      }
    }

    // Compact keeps the row's own action and has no competing tooltip.
    await row.click();
    await expect(page).toHaveURL(/\/workspace\//, { timeout: 30_000 });
    audit.compactRowActivated = true;
    audit.completed = true;
  } finally {
    await workspace.cleanup().catch((error: unknown) => {
      audit.cleanupError = String(error);
    });
    const home = process.env.E2E_OPENKALS_HOME;
    if (home) {
      await copyFile(path.join(home, "daemon.log"), testInfo.outputPath("daemon.log")).catch(
        (error: unknown) => {
          audit.logCopyError = String(error);
        },
      );
    }
    await writeFile(testInfo.outputPath("audit.json"), JSON.stringify(audit, null, 2));
  }
});

const SETTLED_CELLS = [
  { theme: "light", width: 390, fontSize: 14 },
  { theme: "dark", width: 390, fontSize: 14 },
  { theme: "light", width: 390, fontSize: 21 },
  { theme: "dark", width: 390, fontSize: 21 },
  { theme: "light", width: 751, fontSize: 21 },
  { theme: "light", width: 1280, fontSize: 21 },
] as const;

async function measureTextGlyphs(locator: Locator) {
  return locator.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    return {
      bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
      glyphs: Array.from(range.getClientRects()).map((rect) => ({
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      })),
      fontSize: Number.parseFloat(getComputedStyle(node).fontSize),
      hitByPointer: (() => {
        const top = document.elementFromPoint(
          (bounds.left + bounds.right) / 2,
          (bounds.top + bounds.bottom) / 2,
        );
        return top === node || node.contains(top) || top?.contains(node) === true;
      })(),
    };
  });
}

async function assertTokenGlyphsInViewport(locator: Locator, width: number) {
  await expect(locator).toBeVisible();
  const geometry = await measureTextGlyphs(locator);
  expect(geometry.glyphs.length).toBeGreaterThan(0);
  expect(geometry.hitByPointer).toBe(true);
  for (const glyph of geometry.glyphs) {
    expect(glyph.left).toBeGreaterThanOrEqual(-1);
    expect(glyph.right).toBeLessThanOrEqual(width + 1);
  }
  return geometry;
}

test("History timestamp is unobscured after compact navigation and fits narrow desktop", async ({
  page,
}, testInfo) => {
  test.setTimeout(160_000);
  const repo = path.resolve(process.cwd(), "../..");
  const audit: Record<string, unknown> = {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim(),
    testSourceSha256: await sha256(path.join(repo, SOURCE)),
    rowSourceSha256: await sha256(path.join(repo, ROW_SOURCE)),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    cells: [] as Array<Record<string, unknown>>,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const workspace = await seedWorkspace({ repoPrefix: "sessions-time-settled-" });
  const title = `Settled activity ${randomUUID().slice(0, 8)}`;
  try {
    const agent = await createIdleAgent(workspace.client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title,
    });
    const history = await workspace.client.fetchAgentHistory();
    const publicAgent = history.entries.find((entry) => entry.agent.id === agent.id)?.agent as
      | { updatedAt?: string }
      | undefined;
    expect(publicAgent?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    audit.publicUpdatedAt = publicAgent?.updatedAt;

    await gotoAppShell(page);
    for (const [index, cell] of SETTLED_CELLS.entries()) {
      await page.setViewportSize({ width: cell.width, height: 800 });
      await page.emulateMedia({ colorScheme: cell.theme });
      await page.evaluate(({ theme, fontSize }) => {
        localStorage.setItem(
          "@openkals:app-settings",
          JSON.stringify({ theme, uiBaseFontSize: fontSize }),
        );
      }, cell);
      await gotoAppShell(page);
      if (cell.width === 390) await page.getByRole("button", { name: "Open menu" }).click();
      await openSessions(page);
      const row = page.getByTestId(`agent-row-${getServerId()}-${agent.id}`);
      await expect(row).toBeVisible({ timeout: 30_000 });
      if (cell.width === 390) {
        await expect(page.getByTestId("sidebar-close")).toBeHidden({ timeout: 15_000 });
        await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
      }

      const time = row.getByTestId("session-activity-time");
      const titleText = row.getByText(title, { exact: true });
      await expect(time).toBeAttached();
      await expect(titleText).toBeAttached();
      const timeGeometry = await measureTextGlyphs(time);
      const titleGeometry = await measureTextGlyphs(titleText);
      const rowGeometry = await row.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          documentClientWidth: document.documentElement.clientWidth,
        };
      });
      const screenshot = testInfo.outputPath(
        `${index}-${cell.theme}-${cell.width}-${cell.fontSize}.png`,
      );
      await page.screenshot({ path: screenshot });
      const cellAudit: Record<string, unknown> = {
        ...cell,
        screenshotSha256: await sha256(screenshot),
        timeGeometry,
        titleGeometry,
        rowGeometry,
      };
      (audit.cells as Array<Record<string, unknown>>).push(cellAudit);

      await expect(time).toBeVisible();
      await expect(titleText).toBeVisible();
      expect(timeGeometry.fontSize).toBe(cell.fontSize);
      expect(titleGeometry.fontSize).toBe(cell.fontSize);
      expect(timeGeometry.hitByPointer).toBe(true);
      expect(titleGeometry.hitByPointer).toBe(true);
      expect(titleGeometry.glyphs.length).toBeGreaterThan(0);
      expect(timeGeometry.glyphs.length).toBeGreaterThan(0);
      expect(rowGeometry.right).toBeLessThanOrEqual(cell.width + 1);
      expect(rowGeometry.scrollWidth).toBeLessThanOrEqual(rowGeometry.clientWidth + 1);
      expect(rowGeometry.documentScrollWidth).toBeLessThanOrEqual(cell.width + 1);
      for (const glyph of [...timeGeometry.glyphs, ...titleGeometry.glyphs]) {
        expect(glyph.left).toBeGreaterThanOrEqual(-1);
        expect(glyph.right).toBeLessThanOrEqual(cell.width + 1);
      }
      for (const glyph of timeGeometry.glyphs) {
        expect(glyph.left).toBeGreaterThanOrEqual(timeGeometry.bounds.left - 1);
        expect(glyph.right).toBeLessThanOrEqual(timeGeometry.bounds.right + 1);
      }

      if (cell.width === 390) {
        await expect(page.getByTestId("session-activity-trigger")).toHaveCount(0);
        if (index === 0) {
          await row.click();
        } else {
          await row.focus();
          await expect(row).toBeFocused();
          await page.keyboard.press("Enter");
        }
        await expect(page).toHaveURL(/\/workspace\//, { timeout: 30_000 });
      } else {
        const project = row.getByTestId(`agent-row-project-${getServerId()}-${agent.id}`);
        const branch = row.getByTestId(`agent-row-branch-${getServerId()}-${agent.id}`);
        const host = row.getByText("localhost", { exact: true });
        for (const token of [project, host, branch, time]) {
          await assertTokenGlyphsInViewport(token, cell.width);
        }
        if (cell.width === 751) {
          const stacked = row.getByTestId("session-activity-stacked-meta");
          await expect(stacked).toBeVisible();
          const metadataText = (await stacked.textContent()) ?? "";
          const labels = [
            await project.textContent(),
            await host.textContent(),
            await branch.textContent(),
            await time.textContent(),
          ];
          const positions = labels.map((label) => metadataText.indexOf(label ?? ""));
          expect(positions).toEqual([...positions].sort((left, right) => left - right));
          expect(positions.every((position) => position >= 0)).toBe(true);
          cellAudit.stackedMetadataOrder = labels;
        } else {
          await expect(row.getByTestId("session-activity-columns")).toBeVisible();
        }
        const trigger = row.getByTestId("session-activity-trigger");
        await trigger.focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(trigger).toBeFocused();
        await expect(page.getByTestId("session-activity-tooltip")).toBeVisible();
      }
    }
    audit.completed = true;
  } finally {
    await workspace.cleanup().catch((error: unknown) => {
      audit.cleanupError = String(error);
    });
    const home = process.env.E2E_OPENKALS_HOME;
    if (home) {
      await copyFile(path.join(home, "daemon.log"), testInfo.outputPath("daemon.log")).catch(
        (error: unknown) => {
          audit.logCopyError = String(error);
        },
      );
    }
    await writeFile(testInfo.outputPath("audit.json"), JSON.stringify(audit, null, 2));
  }
});
