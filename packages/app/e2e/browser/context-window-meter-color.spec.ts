import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";

const SETTINGS_KEY = "@openkals:app-settings";
const MAX_TOKENS = 100_000;
const USED_TOKENS = 95_000;
const TANGERINE = "rgb(255, 90, 31)";
const CELLS = [
  {
    name: "wide-light",
    theme: "light",
    viewport: { width: 1280, height: 900 },
    progress: "rgb(157, 67, 59)",
    track: "rgb(241, 244, 235)",
  },
  {
    name: "wide-dark",
    theme: "dark",
    viewport: { width: 1280, height: 900 },
    progress: "rgb(216, 132, 123)",
    track: "rgb(42, 37, 25)",
  },
  {
    name: "compact-light",
    theme: "light",
    viewport: { width: 390, height: 844 },
    progress: "rgb(157, 67, 59)",
    track: "rgb(241, 244, 235)",
  },
  {
    name: "compact-dark",
    theme: "dark",
    viewport: { width: 390, height: 844 },
    progress: "rgb(216, 132, 123)",
    track: "rgb(42, 37, 25)",
  },
] as const;

type WireMessage = string | Buffer;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rewriteAgentUsage(
  message: WireMessage,
  agentId: string,
): { value: WireMessage; count: number } {
  const raw = typeof message === "string" ? message : message.toString("utf8");
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return { value: message, count: 0 };
  }
  if (!isRecord(envelope) || envelope.type !== "session" || !isRecord(envelope.message)) {
    return { value: message, count: 0 };
  }
  const session = envelope.message;
  if (!isRecord(session.payload)) return { value: message, count: 0 };
  const payload = session.payload;
  let count = 0;

  function rewrite(agent: unknown): void {
    if (!isRecord(agent) || agent.id !== agentId) return;
    agent.lastUsage = {
      ...(isRecord(agent.lastUsage) ? agent.lastUsage : {}),
      contextWindowMaxTokens: MAX_TOKENS,
      contextWindowUsedTokens: USED_TOKENS,
    };
    count += 1;
  }

  switch (session.type) {
    case "fetch_agents_response":
      if (Array.isArray(payload.entries)) {
        for (const entry of payload.entries) {
          if (isRecord(entry)) rewrite(entry.agent);
        }
      }
      break;
    case "fetch_agent_response":
    case "fetch_agent_timeline_response":
    case "agent_update":
      rewrite(payload.agent);
      break;
    case "agent_status":
      rewrite(payload.info);
      break;
    case "agent_list":
      if (Array.isArray(payload.agents)) {
        for (const agent of payload.agents) rewrite(agent);
      }
      break;
  }
  return { value: count > 0 ? JSON.stringify(envelope) : message, count };
}

async function installUsageBoundary(page: Page, agentId: string) {
  const rewrites: Record<string, number> = {};
  await page.routeWebSocket(daemonWsRoutePattern(), (browserSocket) => {
    const daemonSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => daemonSocket.send(message));
    daemonSocket.onMessage((message) => {
      const transformed = rewriteAgentUsage(message, agentId);
      if (transformed.count > 0) {
        const parsed = JSON.parse(String(transformed.value)) as { message: { type: string } };
        rewrites[parsed.message.type] = (rewrites[parsed.message.type] ?? 0) + transformed.count;
      }
      browserSocket.send(transformed.value);
    });
  });
  return rewrites;
}

async function setAppearance(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.evaluate(
    ({ key, value }) => {
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...saved, theme: value }));
    },
    { key: SETTINGS_KEY, value: theme },
  );
  await page.reload();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return {
    name: `${name}.png`,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function measureTooltipText(text: Locator) {
  return text.evaluate((element) => {
    const foreground = getComputedStyle(element).color;
    let backgroundNode: Element | null = element;
    let background = "transparent";
    let bounds: DOMRect | null = null;
    while (backgroundNode) {
      const candidate = getComputedStyle(backgroundNode).backgroundColor;
      if (candidate !== "transparent" && candidate !== "rgba(0, 0, 0, 0)") {
        background = candidate;
        bounds = backgroundNode.getBoundingClientRect();
        break;
      }
      backgroundNode = backgroundNode.parentElement;
    }
    if (!bounds) throw new Error("Tooltip text has no painted background ancestor");

    function luminance(value: string): number {
      const channels = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!channels) throw new Error(`Expected computed RGB color, got ${value}`);
      const normalized = channels.slice(1, 4).map((channel) => {
        const c = Number(channel) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return normalized[0] * 0.2126 + normalized[1] * 0.7152 + normalized[2] * 0.0722;
    }

    const foregroundLuminance = luminance(foreground);
    const backgroundLuminance = luminance(background);
    return {
      text: element.textContent?.trim() ?? "",
      foreground,
      background,
      contrastRatio:
        (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
        (Math.min(foregroundLuminance, backgroundLuminance) + 0.05),
      backgroundBounds: {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
    };
  });
}

test("95% context-window ring uses quiet danger status, not Tangerine action color", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const session = await seedMockAgentWorkspace({
    repoPrefix: "context-meter-color-",
    title: "Context meter color boundary",
    initialPrompt: "emit 1 coalesced agent stream update for context meter color.",
  });
  const rewrites = await installUsageBoundary(page, session.agentId);
  const evidence = {
    schemaVersion: 1,
    requirement: "TC-123",
    surface: "Host composer ContextWindowMeter >90% ring",
    boundary:
      "Test-gated public daemon WebSocket agent snapshots; real isolated daemon and Chromium renderer",
    agentId: session.agentId,
    usage: { contextWindowMaxTokens: MAX_TOKENS, contextWindowUsedTokens: USED_TOKENS },
    runtime: { daemonPort: getE2EDaemonPort(), daemonHome: process.env.E2E_OPENKALS_HOME ?? null },
    rewrites,
    cells: [] as Array<Record<string, unknown>>,
    failure: null as string | null,
  };
  try {
    await page.setViewportSize(CELLS[0].viewport);
    await openAgentRoute(page, session);
    for (const cell of CELLS) {
      await page.setViewportSize(cell.viewport);
      await setAppearance(page, cell.theme);
      await expectComposerVisible(page);
      const meter = page.getByTestId("context-window-meter");
      await expect(meter).toBeVisible({ timeout: 30_000 });
      await expect(meter).toHaveAttribute("aria-label", /95%/);
      const circles = meter.locator("svg circle");
      await expect(circles).toHaveCount(2);
      const stroke = await circles.evaluateAll((nodes) =>
        nodes.map((node) => getComputedStyle(node).stroke),
      );
      expect(stroke).toEqual([cell.track, cell.progress]);
      expect(stroke[1]).not.toBe(TANGERINE);

      const meterBounds = await meter.boundingBox();
      expect(meterBounds).not.toBeNull();
      expect(meterBounds!.x).toBeGreaterThanOrEqual(-1);
      expect(meterBounds!.y).toBeGreaterThanOrEqual(-1);
      expect(meterBounds!.x + meterBounds!.width).toBeLessThanOrEqual(cell.viewport.width + 1);
      expect(meterBounds!.y + meterBounds!.height).toBeLessThanOrEqual(cell.viewport.height + 1);

      await meter.hover();
      const usageText = page.getByText("95% used", { exact: true });
      await expect(usageText).toBeVisible();
      const tooltipLabels = [
        page.getByText("Context window", { exact: true }),
        usageText,
        page.getByText("95k / 100k tokens", { exact: true }),
      ];
      const loadingLabels = await page.getByText("Loading plan usage…", { exact: true }).all();
      const tooltipReadability = [];
      for (const label of [...tooltipLabels, ...loadingLabels]) {
        await expect(label).toBeVisible();
        const measurement = await measureTooltipText(label);
        expect(measurement.background).toBe(cell.track);
        expect(measurement.contrastRatio).toBeGreaterThanOrEqual(4.5);
        expect(measurement.backgroundBounds.x).toBeGreaterThanOrEqual(-1);
        expect(measurement.backgroundBounds.y).toBeGreaterThanOrEqual(-1);
        expect(
          measurement.backgroundBounds.x + measurement.backgroundBounds.width,
        ).toBeLessThanOrEqual(cell.viewport.width + 1);
        expect(
          measurement.backgroundBounds.y + measurement.backgroundBounds.height,
        ).toBeLessThanOrEqual(cell.viewport.height + 1);
        tooltipReadability.push(measurement);
      }
      const colorBudget = await auditQuietFactoryColorBudget(page);
      expect(colorBudget.lemon.length).toBeLessThanOrEqual(1);
      expect(colorBudget.tangerine).toEqual([]);

      const screenshot = await capture(page, testInfo, `context-meter-${cell.name}`);
      evidence.cells.push({
        name: cell.name,
        theme: cell.theme,
        viewport: cell.viewport,
        stroke,
        meterBounds,
        tooltipReadability,
        providerUsageLoadingLineCount: loadingLabels.length,
        colorBudget,
        screenshot,
      });
    }
    expect(Object.values(rewrites).reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0);
    expect(evidence.cells).toHaveLength(CELLS.length);
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    const path = testInfo.outputPath("context-meter-color-audit.json");
    await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`);
    await testInfo.attach("context-meter-color-audit", { path, contentType: "application/json" });
    await session.cleanup();
  }
});
