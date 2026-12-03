import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { awaitAssistantMessage } from "../support/helpers/agent-stream";
import { scrollAgentChatToBottom } from "../support/helpers/agent-bottom-anchor";
import { expectInFlightForkAvailable } from "../support/helpers/assistant-fork";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const FORK_LABEL = "Fork chat from here";
const CELLS = [
  { theme: "light", fontSize: 14 },
  { theme: "dark", fontSize: 14 },
  { theme: "light", fontSize: 21 },
  { theme: "dark", fontSize: 21 },
] as const;
const EXACT_COMPOSITION_CELLS = [
  ...CELLS.map((cell) => ({ ...cell, viewportWidth: 1280 })),
  ...CELLS.map((cell) => ({ ...cell, viewportWidth: 751 })),
] as const;
const OTHER_TOOLS_LABEL = "Used 2 other tools";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Expected RGB color: ${color}`);
    const [red, green, blue] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return (light + 0.05) / (dark + 0.05);
}

async function sourceBinding(root: string) {
  const sourcePaths = [
    "packages/app/e2e/browser/assistant-fork-tooltip.spec.ts",
    "packages/app/src/components/assistant-fork-menu.tsx",
    "packages/app/src/components/ui/tooltip.tsx",
    "packages/app/src/components/message.tsx",
    "packages/server/src/server/agent/providers/mock-load-test-agent.ts",
  ];
  return {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (sourcePath) => [
          sourcePath,
          createHash("sha256")
            .update(await readFile(path.join(root, sourcePath)))
            .digest("hex"),
        ]),
      ),
    ),
  };
}

async function setAppearance(page: Page, cell: (typeof CELLS)[number]) {
  await page.evaluate(({ theme, fontSize }) => {
    const current = JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}") as Record<
      string,
      unknown
    >;
    localStorage.setItem(
      "@openkals:app-settings",
      JSON.stringify({
        ...current,
        theme,
        uiBaseFontSize: fontSize,
        toolCallDetailLevel: "overview",
      }),
    );
  }, cell);
  await page.reload();
}

async function measureForkTooltip(label: Locator, trigger: Locator) {
  return label.evaluate(
    (element, triggerTestId) => {
      const rect = (box: DOMRect): Rect => ({
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      });
      let surface: Element | null = element;
      while (surface) {
        const color = getComputedStyle(surface).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") break;
        surface = surface.parentElement;
      }
      if (!surface) throw new Error("Fork tooltip has no painted surface");
      const triggerElement = document.querySelector(`[data-testid="${triggerTestId}"]`);
      if (!triggerElement) throw new Error("Fork trigger is absent during measurement");
      const range = document.createRange();
      range.selectNodeContents(element);
      const glyphRects = Array.from(range.getClientRects(), rect);
      let opacity = 1;
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        opacity *= Number.parseFloat(getComputedStyle(ancestor).opacity);
      }
      return {
        labelText: element.textContent?.trim() ?? "",
        surfaceText: surface.textContent?.trim() ?? "",
        surface: rect(surface.getBoundingClientRect()),
        label: rect(element.getBoundingClientRect()),
        glyphRects,
        trigger: rect(triggerElement.getBoundingClientRect()),
        foreground: getComputedStyle(element).color,
        background: getComputedStyle(surface).backgroundColor,
        fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
        opacity,
        surfaceScroll: {
          scrollWidth: surface.scrollWidth,
          clientWidth: surface.clientWidth,
          scrollHeight: surface.scrollHeight,
          clientHeight: surface.clientHeight,
        },
        viewport: { width: innerWidth, height: innerHeight },
      };
    },
    await trigger.getAttribute("data-testid"),
  );
}

function expectWithin(inner: Rect, outer: Rect, context: string) {
  expect(inner.width, `${context} width`).toBeGreaterThan(0);
  expect(inner.height, `${context} height`).toBeGreaterThan(0);
  expect(inner.x, `${context} left`).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.y, `${context} top`).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.x + inner.width, `${context} right`).toBeLessThanOrEqual(
    outer.x + outer.width + 0.5,
  );
  expect(inner.y + inner.height, `${context} bottom`).toBeLessThanOrEqual(
    outer.y + outer.height + 0.5,
  );
}

function rectanglesOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function rectangleDistance(a: Rect, b: Rect): number {
  const gapX = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const gapY = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(gapX, gapY);
}

function horizontalClearance(a: Rect, b: Rect): number {
  return Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width));
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
  return {
    name,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function startInFlightHoverDiagnostic(page: Page) {
  await page.evaluate(() => {
    const selector =
      '[data-testid="turn-working-indicator"] [data-testid="assistant-fork-menu-trigger"]';
    const initialTrigger = document.querySelector(selector);
    if (!initialTrigger) throw new Error("Missing in-flight fork trigger for hover diagnostic");
    const slot = initialTrigger.parentElement;
    const events: Array<{ kind: string; atMs: number }> = [];
    const samples: Array<Record<string, unknown>> = [];
    const startedAt = performance.now();
    let pointer = { x: -1, y: -1 };
    const onPointerMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    const listen = (element: Element | null, kind: string) => {
      element?.addEventListener(
        "pointerenter",
        () => events.push({ kind: `${kind}:enter`, atMs: performance.now() - startedAt }),
        true,
      );
      element?.addEventListener(
        "pointerleave",
        () => events.push({ kind: `${kind}:leave`, atMs: performance.now() - startedAt }),
        true,
      );
    };
    document.addEventListener("pointermove", onPointerMove, true);
    listen(initialTrigger, "trigger");
    listen(slot, "slot");
    const scrollMetrics = (element: Element | null) => {
      let ancestor = element?.parentElement;
      while (ancestor && ancestor.scrollHeight <= ancestor.clientHeight) {
        ancestor = ancestor.parentElement;
      }
      return {
        scrollTop: ancestor?.scrollTop ?? null,
        scrollHeight: ancestor?.scrollHeight ?? null,
      };
    };
    const geometry = (element: Element | null) => {
      const box = element?.getBoundingClientRect();
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    };
    const sample = () => {
      const current = document.querySelector(selector);
      const hit = pointer.x >= 0 ? document.elementFromPoint(pointer.x, pointer.y) : null;
      samples.push({
        atMs: performance.now() - startedAt,
        initialConnected: initialTrigger.isConnected,
        sameTrigger: initialTrigger === current,
        currentBox: geometry(current),
        pointer,
        hitTestId: hit?.getAttribute("data-testid") ?? null,
        hitInsideTrigger: Boolean(current?.contains(hit)),
        triggerHovered: current?.matches(":hover") ?? false,
        slotHovered: slot?.matches(":hover") ?? false,
        tooltipPresent: Boolean(
          document.querySelector("#overlay-root")?.textContent?.includes("Fork chat from here"),
        ),
        ...scrollMetrics(current),
        workingBox: geometry(document.querySelector('[data-testid="turn-working-indicator"]')),
      });
    };
    sample();
    const timer = window.setInterval(sample, 50);
    Object.assign(window, {
      __forkTooltipHoverDiagnostic: {
        take: () => {
          window.clearInterval(timer);
          document.removeEventListener("pointermove", onPointerMove, true);
          sample();
          return { events, samples };
        },
      },
    });
  });
}

async function takeInFlightHoverDiagnostic(page: Page) {
  return page.evaluate(() => {
    const diagnostic = (
      window as Window & {
        __forkTooltipHoverDiagnostic?: { take: () => Record<string, unknown> };
      }
    ).__forkTooltipHoverDiagnostic;
    return diagnostic?.take() ?? null;
  });
}

async function expectInFlightTooltipVisible(
  page: Page,
  tooltipLabel: Locator,
  diagnose: boolean,
  recordDiagnostic: (diagnostic: Awaited<ReturnType<typeof takeInFlightHoverDiagnostic>>) => void,
) {
  try {
    await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
  } finally {
    if (diagnose) recordDiagnostic(await takeInFlightHoverDiagnostic(page));
  }
}

async function hoverCurrentInFlightTrigger(page: Page, trigger: Locator): Promise<boolean> {
  await trigger.hover();
  // A streamed row can grow while the pointer is entering; if it moves out from
  // under the pointer before the tooltip delay, hover the same visible control again.
  await page.waitForTimeout(300);
  const pointerStillOnTrigger = await trigger.evaluate((element) => element.matches(":hover"));
  if (pointerStillOnTrigger) return false;
  await trigger.hover();
  return true;
}

test("assistant fork tooltip is legible and anchored to the fork glyph", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript((key) => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(
        key,
        JSON.stringify({ theme: "light", uiBaseFontSize: 14, toolCallDetailLevel: "overview" }),
      );
    }
  }, APP_SETTINGS_KEY);
  const root = path.resolve(process.cwd(), "../..");
  const session = await seedMockAgentWorkspace({
    repoPrefix: "assistant-fork-tooltip-",
    title: "Fork tooltip source",
    model: "ten-second-stream",
    initialPrompt: "Walk me through the scroll anchor behavior.",
  });
  const audit = {
    schemaVersion: 1,
    boundary: "public mock agent → real isolated daemon → Chrome assistant fork tooltip",
    ...(await sourceBinding(root)),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: session.agentId,
    workspaceId: session.workspaceId,
    finalStatus: null as string | null,
    observations: [] as Array<{
      cell: (typeof CELLS)[number];
      interaction: "hover" | "focus";
      measurement: Awaited<ReturnType<typeof measureForkTooltip>>;
      contrast: number;
      toolGroup: { count: number; text: string | null; rect: Rect | null };
      screenshot: Awaited<ReturnType<typeof capture>>;
    }>,
    completed: false,
    failure: null as string | null,
    cleanupAttemptCompleted: false,
    cleanupError: null as string | null,
    daemonLogCopyError: null as string | null,
  };

  try {
    expect(audit.daemonPort).toBeGreaterThan(0);
    expect(audit.daemonPort).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAgentRoute(page, session);
    await awaitAssistantMessage(page);
    const finished = await session.client.waitForFinish(session.agentId, 45_000);
    audit.finalStatus = finished.status;
    expect(finished.status).toBe("idle");

    for (const cell of CELLS) {
      await setAppearance(page, cell);
      await awaitAssistantMessage(page);
      await scrollAgentChatToBottom(page);
      const trigger = page.getByTestId("assistant-fork-menu-trigger").last();
      await expect(trigger).toBeVisible({ timeout: 30_000 });
      await expect(trigger).toHaveAttribute("aria-label", FORK_LABEL);
      await expect(trigger).toHaveAttribute("role", "button");
      const tooltipLabel = page.locator("#overlay-root").getByText(FORK_LABEL, { exact: true });
      const toolGroup = page.getByTestId("tool-call-group").first();
      const toolGroupCount = await toolGroup.count();
      const toolGroupContext = {
        count: toolGroupCount,
        text: toolGroupCount ? await toolGroup.textContent() : null,
        rect: toolGroupCount ? await toolGroup.boundingBox() : null,
      };

      for (const interaction of ["hover", "focus"] as const) {
        await page.mouse.move(0, 0);
        await expect(tooltipLabel).toHaveCount(0);
        if (interaction === "hover") {
          await trigger.hover();
        } else {
          await trigger.focus();
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          await expect(trigger).toBeFocused();
        }
        await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(async () => (await measureForkTooltip(tooltipLabel, trigger)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const measurement = await measureForkTooltip(tooltipLabel, trigger);
        const context = `${cell.theme}/${cell.fontSize}/${interaction}`;
        const contrast = contrastRatio(measurement.foreground, measurement.background);
        expect(measurement.labelText, `${context} exact label`).toBe(FORK_LABEL);
        expect(measurement.surfaceText, `${context} no badge copy`).toBe(FORK_LABEL);
        expect(contrast, `${context} contrast`).toBeGreaterThanOrEqual(7);
        const viewport: Rect = {
          x: 8,
          y: 8,
          width: measurement.viewport.width - 16,
          height: measurement.viewport.height - 16,
        };
        expectWithin(measurement.surface, viewport, `${context} surface`);
        expectWithin(measurement.label, measurement.surface, `${context} label`);
        expect(measurement.glyphRects.length, `${context} glyphs`).toBeGreaterThan(0);
        for (const [index, glyph] of measurement.glyphRects.entries()) {
          expectWithin(glyph, measurement.surface, `${context} glyph ${index}`);
        }
        expect(
          horizontalClearance(measurement.surface, measurement.trigger),
          `${context} clears fork trigger horizontally`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          Math.abs(
            measurement.surface.y +
              measurement.surface.height / 2 -
              (measurement.trigger.y + measurement.trigger.height / 2),
          ),
          `${context} vertically centered on fork trigger`,
        ).toBeLessThanOrEqual(3);
        expect(
          measurement.surfaceScroll.scrollWidth,
          `${context} horizontal overflow`,
        ).toBeLessThanOrEqual(measurement.surfaceScroll.clientWidth + 1);
        expect(
          measurement.surfaceScroll.scrollHeight,
          `${context} vertical overflow`,
        ).toBeLessThanOrEqual(measurement.surfaceScroll.clientHeight + 1);
        const screenshot = await capture(
          page,
          testInfo,
          `assistant-fork-tooltip-${cell.theme}-${cell.fontSize}-${interaction}.png`,
        );
        audit.observations.push({
          cell,
          interaction,
          measurement,
          contrast,
          toolGroup: toolGroupContext,
          screenshot,
        });
        if (interaction === "focus") {
          await page.keyboard.press("Escape");
          await expect(tooltipLabel).toHaveCount(0);
          await expect(trigger).toBeFocused();
        }
      }
    }
    expect(audit.observations).toHaveLength(8);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await capture(page, testInfo, "assistant-fork-tooltip-diagnostic.png");
    } catch {
      // Keep the original failure if the page is no longer capturable.
    }
    throw error;
  } finally {
    await session.cleanup().catch((error) => {
      audit.cleanupError = String(error);
    });
    audit.cleanupAttemptCompleted = true;
    if (audit.daemonHome) {
      try {
        await copyFile(
          path.join(audit.daemonHome, "daemon.log"),
          testInfo.outputPath("isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    await writeFile(
      testInfo.outputPath("assistant-fork-tooltip-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});

test("Working fork tooltip clears Used 2 other tools and stays legible", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  await page.addInitScript((key) => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(
        key,
        JSON.stringify({ theme: "light", uiBaseFontSize: 14, toolCallDetailLevel: "overview" }),
      );
    }
  }, APP_SETTINGS_KEY);
  const root = path.resolve(process.cwd(), "../..");
  const session = await seedMockAgentWorkspace({
    repoPrefix: "assistant-fork-other-tools-",
    title: "Fork tooltip beside two other tools",
    model: "two-other-tools-stream",
    initialPrompt: "Check two sources before continuing.",
  });
  const audit = {
    schemaVersion: 1,
    boundary:
      "public mock fetch-tool pair → isolated daemon → Chrome Working/Used 2 other tools/fork tooltip",
    ...(await sourceBinding(root)),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: session.agentId,
    workspaceId: session.workspaceId,
    model: "two-other-tools-stream",
    initialPublicStatus: null as string | null,
    finalPublicStatus: null as string | null,
    observations: [] as Array<{
      cell: (typeof EXACT_COMPOSITION_CELLS)[number];
      interaction: "hover" | "focus";
      workingText: string | null;
      groupText: string | null;
      groupRect: Rect;
      workingLabelRect: Rect;
      measurement: Awaited<ReturnType<typeof measureForkTooltip>>;
      contrast: number;
      tooltipOverlapsGroup: boolean;
      tooltipGroupDistancePx: number;
      tooltipOverlapsWorkingLabel: boolean;
      tooltipWorkingLabelDistancePx: number;
      horizontalTriggerClearancePx: number;
      screenshot: Awaited<ReturnType<typeof capture>>;
    }>,
    compact: null as null | {
      viewportWidth: number;
      triggerName: string | null;
      menuVisible: boolean;
      screenshot: Awaited<ReturnType<typeof capture>>;
    },
    completed: false,
    failure: null as string | null,
    cleanupAttemptCompleted: false,
    cleanupError: null as string | null,
    daemonLogCopyError: null as string | null,
  };

  try {
    expect(audit.daemonPort).toBeGreaterThan(0);
    expect(audit.daemonPort).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAgentRoute(page, session);
    const running = await session.client.waitForAgentUpsert(
      session.agentId,
      (snapshot) => snapshot.status === "running",
      30_000,
    );
    audit.initialPublicStatus = running.status;
    await expectInFlightForkAvailable(page);
    await expect(page.getByTestId("tool-call-group")).toHaveCount(1, { timeout: 30_000 });
    await expect(
      page.getByTestId("tool-call-group").getByText(OTHER_TOOLS_LABEL, { exact: true }).first(),
    ).toBeVisible();

    for (const cell of EXACT_COMPOSITION_CELLS) {
      await page.setViewportSize({ width: cell.viewportWidth, height: 800 });
      await setAppearance(page, cell);
      await scrollAgentChatToBottom(page);
      const working = page.getByTestId("turn-working-indicator");
      const trigger = working.getByTestId("assistant-fork-menu-trigger");
      const group = page.getByTestId("tool-call-group");
      await expect(working.getByText("Working", { exact: true })).toBeVisible();
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-label", FORK_LABEL);
      await expect(trigger).toBeInViewport();
      await expect(group).toHaveCount(1);
      await expect(group.getByText(OTHER_TOOLS_LABEL, { exact: true }).first()).toBeVisible();
      await expect(group).toBeInViewport();
      const groupText = await group.textContent();
      expect(groupText).toContain(OTHER_TOOLS_LABEL);
      const workingText = await working.textContent();
      const tooltipLabel = page.locator("#overlay-root").getByText(FORK_LABEL, { exact: true });

      for (const interaction of ["hover", "focus"] as const) {
        await page.mouse.move(0, 0);
        await expect(tooltipLabel).toHaveCount(0);
        if (interaction === "hover") {
          await trigger.hover();
        } else {
          await group.getByRole("button").first().focus();
          await page.keyboard.press("Tab");
          await expect(trigger).toBeFocused();
        }
        await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(async () => (await measureForkTooltip(tooltipLabel, trigger)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const measurement = await measureForkTooltip(tooltipLabel, trigger);
        const context = `two-other-tools/${cell.viewportWidth}/${cell.theme}/${cell.fontSize}/${interaction}`;
        const contrast = contrastRatio(measurement.foreground, measurement.background);
        expect(measurement.labelText, `${context} exact tooltip`).toBe(FORK_LABEL);
        expect(measurement.surfaceText, `${context} tooltip only`).toBe(FORK_LABEL);
        expect(measurement.fontSize, `${context} tooltip font size`).toBe(
          cell.fontSize === 14 ? 12 : 18,
        );
        expect(contrast, `${context} contrast`).toBeGreaterThanOrEqual(7);
        const viewport: Rect = {
          x: 8,
          y: 8,
          width: measurement.viewport.width - 16,
          height: measurement.viewport.height - 16,
        };
        expectWithin(measurement.surface, viewport, `${context} surface`);
        expectWithin(measurement.label, measurement.surface, `${context} label`);
        expect(measurement.glyphRects.length, `${context} glyphs`).toBeGreaterThan(0);
        for (const [index, glyph] of measurement.glyphRects.entries()) {
          expectWithin(glyph, measurement.surface, `${context} glyph ${index}`);
        }
        expect(
          measurement.surfaceScroll.scrollWidth,
          `${context} horizontal overflow`,
        ).toBeLessThanOrEqual(measurement.surfaceScroll.clientWidth + 1);
        expect(
          measurement.surfaceScroll.scrollHeight,
          `${context} vertical overflow`,
        ).toBeLessThanOrEqual(measurement.surfaceScroll.clientHeight + 1);
        const groupRect = await group.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        });
        const workingLabelRect = await working
          .getByTestId("turn-working-label")
          .evaluate((element) => {
            const box = element.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height };
          });
        const horizontalTriggerClearancePx = horizontalClearance(
          measurement.surface,
          measurement.trigger,
        );
        const screenshot = await capture(
          page,
          testInfo,
          `assistant-fork-two-other-tools-${cell.viewportWidth}-${cell.theme}-${cell.fontSize}-${interaction}.png`,
        );
        audit.observations.push({
          cell,
          interaction,
          workingText,
          groupText,
          groupRect,
          measurement,
          contrast,
          tooltipOverlapsGroup: rectanglesOverlap(measurement.surface, groupRect),
          tooltipGroupDistancePx: rectangleDistance(measurement.surface, groupRect),
          workingLabelRect,
          tooltipOverlapsWorkingLabel: rectanglesOverlap(measurement.surface, workingLabelRect),
          tooltipWorkingLabelDistancePx: rectangleDistance(measurement.surface, workingLabelRect),
          horizontalTriggerClearancePx,
          screenshot,
        });
        expect(
          rectanglesOverlap(measurement.surface, groupRect),
          `${context} tooltip must not cover the full tool group row`,
        ).toBe(false);
        expect(
          rectangleDistance(measurement.surface, groupRect),
          `${context} tool group clearance`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          rectanglesOverlap(measurement.surface, workingLabelRect),
          `${context} tooltip must not cover Working label`,
        ).toBe(false);
        expect(
          rectangleDistance(measurement.surface, workingLabelRect),
          `${context} Working label clearance`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          horizontalTriggerClearancePx,
          `${context} horizontal trigger clearance`,
        ).toBeGreaterThanOrEqual(4);
        if (interaction === "focus") {
          await page.keyboard.press("Tab");
          await expect(tooltipLabel).toHaveCount(0);
          await expect(trigger).not.toBeFocused();
        } else {
          await page.mouse.move(0, 0);
          await expect(tooltipLabel).toHaveCount(0);
        }
        await expect(group.getByText(OTHER_TOOLS_LABEL, { exact: true }).first()).toBeVisible();
        await expect(working.getByText("Working", { exact: true })).toBeVisible();
      }
    }
    await page.setViewportSize({ width: 700, height: 800 });
    await scrollAgentChatToBottom(page);
    const compactWorking = page.getByTestId("turn-working-indicator");
    const compactTrigger = compactWorking.getByTestId("assistant-fork-menu-trigger");
    const compactTooltip = page.locator("#overlay-root").getByText(FORK_LABEL, { exact: true });
    await expect(compactWorking.getByText("Working", { exact: true })).toBeVisible();
    await expect(compactTrigger).toBeVisible();
    await expect(compactTrigger).toHaveAttribute("aria-label", FORK_LABEL);
    await compactTrigger.hover();
    await expect(compactTooltip).toHaveCount(0);
    await compactTrigger.click();
    const compactMenu = page.getByRole("menuitem", { name: "Fork in a new tab" });
    await expect(compactMenu).toBeVisible();
    audit.compact = {
      viewportWidth: 700,
      triggerName: await compactTrigger.getAttribute("aria-label"),
      menuVisible: true,
      screenshot: await capture(page, testInfo, "assistant-fork-two-other-tools-compact-menu.png"),
    };
    const finalAgent = (await session.client.fetchAgents()).entries.find(
      (entry) => entry.agent.id === session.agentId,
    );
    audit.finalPublicStatus = finalAgent?.agent.status ?? null;
    expect(audit.finalPublicStatus).toBe("running");
    expect(audit.observations).toHaveLength(16);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await capture(page, testInfo, "assistant-fork-two-other-tools-diagnostic.png");
    } catch {
      // Preserve the original failure when the page cannot be captured.
    }
    throw error;
  } finally {
    await session.cleanup().catch((error) => {
      audit.cleanupError = String(error);
    });
    audit.cleanupAttemptCompleted = true;
    if (audit.daemonHome) {
      try {
        await copyFile(
          path.join(audit.daemonHome, "daemon.log"),
          testInfo.outputPath("isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    await writeFile(
      testInfo.outputPath("assistant-fork-two-other-tools-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});

test("in-flight assistant fork tooltip stays legible beside Working and tool calls", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await page.addInitScript((key) => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(
        key,
        JSON.stringify({ theme: "light", uiBaseFontSize: 14, toolCallDetailLevel: "overview" }),
      );
    }
  }, APP_SETTINGS_KEY);
  const root = path.resolve(process.cwd(), "../..");
  const session = await seedMockAgentWorkspace({
    repoPrefix: "assistant-fork-tooltip-in-flight-",
    title: "Fork tooltip in flight",
    model: "thirty-minute-stream",
    initialPrompt: "Walk me through the scroll anchor behavior.",
  });
  const audit = {
    schemaVersion: 1,
    boundary:
      "public running mock agent → real isolated daemon → Chrome Working/tool group/fork tooltip",
    ...(await sourceBinding(root)),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    agentId: session.agentId,
    workspaceId: session.workspaceId,
    initialPublicStatus: null as string | null,
    finalPublicStatus: null as string | null,
    firstHoverDiagnostic: null as Awaited<ReturnType<typeof takeInFlightHoverDiagnostic>>,
    observations: [] as Array<{
      cell: (typeof CELLS)[number];
      interaction: "hover" | "focus";
      rehoveredAfterStreamShift: boolean;
      workingText: string | null;
      group: { text: string | null; rect: Rect };
      measurement: Awaited<ReturnType<typeof measureForkTooltip>>;
      contrast: number;
      tooltipOverlapsGroup: boolean;
      tooltipGroupDistancePx: number;
      screenshot: Awaited<ReturnType<typeof capture>>;
    }>,
    completed: false,
    failure: null as string | null,
    cleanupAttemptCompleted: false,
    cleanupError: null as string | null,
    daemonLogCopyError: null as string | null,
  };

  try {
    expect(audit.daemonPort).toBeGreaterThan(0);
    expect(audit.daemonPort).not.toBe(6767);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAgentRoute(page, session);
    const running = await session.client.waitForAgentUpsert(
      session.agentId,
      (snapshot) => snapshot.status === "running",
      30_000,
    );
    audit.initialPublicStatus = running.status;
    await expectInFlightForkAvailable(page);
    await expect(page.getByTestId("tool-call-group").last()).toBeVisible({ timeout: 60_000 });

    for (const cell of CELLS) {
      await setAppearance(page, cell);
      await scrollAgentChatToBottom(page);
      const working = page.getByTestId("turn-working-indicator");
      const trigger = working.getByTestId("assistant-fork-menu-trigger");
      const group = page.getByTestId("tool-call-group").last();
      await expect(working, `${cell.theme}/${cell.fontSize} Working`).toBeVisible({
        timeout: 30_000,
      });
      await expect(working.getByText("Working", { exact: true })).toBeVisible();
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-label", FORK_LABEL);
      await expect(trigger).toBeInViewport();
      await expect(group).toBeVisible();
      await expect(group).toBeInViewport();
      const groupRect = await group.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      });
      expect(groupRect.width, `${cell.theme}/${cell.fontSize} tool group width`).toBeGreaterThan(0);
      const groupText = await group.textContent();
      expect(groupText?.trim().length ?? 0, "tool summary text").toBeGreaterThan(0);
      const workingText = await working.textContent();
      const tooltipLabel = page.locator("#overlay-root").getByText(FORK_LABEL, { exact: true });

      for (const interaction of ["hover", "focus"] as const) {
        await page.mouse.move(0, 0);
        await expect(tooltipLabel).toHaveCount(0);
        const diagnoseFirstHover = audit.observations.length === 0 && interaction === "hover";
        if (diagnoseFirstHover) await startInFlightHoverDiagnostic(page);
        let rehoveredAfterStreamShift = false;
        if (interaction === "hover") {
          rehoveredAfterStreamShift = await hoverCurrentInFlightTrigger(page, trigger);
        } else {
          await trigger.focus();
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          await expect(trigger).toBeFocused();
        }
        await expectInFlightTooltipVisible(page, tooltipLabel, diagnoseFirstHover, (diagnostic) => {
          audit.firstHoverDiagnostic = diagnostic;
        });
        await expect
          .poll(async () => (await measureForkTooltip(tooltipLabel, trigger)).opacity)
          .toBeGreaterThanOrEqual(0.99);
        const measurement = await measureForkTooltip(tooltipLabel, trigger);
        const context = `in-flight/${cell.theme}/${cell.fontSize}/${interaction}`;
        const contrast = contrastRatio(measurement.foreground, measurement.background);
        expect(measurement.labelText, `${context} exact label`).toBe(FORK_LABEL);
        expect(measurement.surfaceText, `${context} no tool-badge copy`).toBe(FORK_LABEL);
        expect(measurement.fontSize, `${context} tooltip font size`).toBe(
          cell.fontSize === 14 ? 12 : 18,
        );
        expect(contrast, `${context} contrast`).toBeGreaterThanOrEqual(7);
        const viewport: Rect = {
          x: 8,
          y: 8,
          width: measurement.viewport.width - 16,
          height: measurement.viewport.height - 16,
        };
        expectWithin(measurement.surface, viewport, `${context} surface`);
        expectWithin(measurement.label, measurement.surface, `${context} label`);
        expect(measurement.glyphRects.length, `${context} glyphs`).toBeGreaterThan(0);
        for (const [index, glyph] of measurement.glyphRects.entries()) {
          expectWithin(glyph, measurement.surface, `${context} glyph ${index}`);
        }
        expect(
          horizontalClearance(measurement.surface, measurement.trigger),
          `${context} clears fork trigger horizontally`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          measurement.surfaceScroll.scrollWidth,
          `${context} horizontal overflow`,
        ).toBeLessThanOrEqual(measurement.surfaceScroll.clientWidth + 1);
        expect(
          measurement.surfaceScroll.scrollHeight,
          `${context} vertical overflow`,
        ).toBeLessThanOrEqual(measurement.surfaceScroll.clientHeight + 1);
        const screenshot = await capture(
          page,
          testInfo,
          `assistant-fork-tooltip-in-flight-${cell.theme}-${cell.fontSize}-${interaction}.png`,
        );
        audit.observations.push({
          cell,
          interaction,
          rehoveredAfterStreamShift,
          workingText,
          group: { text: groupText, rect: groupRect },
          measurement,
          contrast,
          tooltipOverlapsGroup: rectanglesOverlap(measurement.surface, groupRect),
          tooltipGroupDistancePx: rectangleDistance(measurement.surface, groupRect),
          screenshot,
        });
        if (interaction === "focus") {
          // Escape is the live agent-interrupt shortcut, so leave by keyboard focus.
          await page.keyboard.press("Tab");
          await expect(tooltipLabel).toHaveCount(0);
          await expect(trigger).not.toBeFocused();
          await expect(working).toBeVisible();
        } else {
          await page.mouse.move(0, 0);
          await expect(tooltipLabel).toHaveCount(0);
          await expect(group).toBeVisible();
        }
      }
    }
    const finalAgent = (await session.client.fetchAgents()).entries.find(
      (entry) => entry.agent.id === session.agentId,
    );
    audit.finalPublicStatus = finalAgent?.agent.status ?? null;
    expect(audit.finalPublicStatus).toBe("running");
    expect(audit.observations).toHaveLength(8);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await capture(page, testInfo, "assistant-fork-tooltip-in-flight-diagnostic.png");
    } catch {
      // Keep the original failure if the page is no longer capturable.
    }
    throw error;
  } finally {
    await session.cleanup().catch((error) => {
      audit.cleanupError = String(error);
    });
    audit.cleanupAttemptCompleted = true;
    if (audit.daemonHome) {
      try {
        await copyFile(
          path.join(audit.daemonHome, "daemon.log"),
          testInfo.outputPath("isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    await writeFile(
      testInfo.outputPath("assistant-fork-tooltip-in-flight-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
