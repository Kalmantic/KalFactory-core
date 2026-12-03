import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";

const SETTINGS_KEY = "@openkals:app-settings";
const INVALID_USAGE = { max: 1e-308, used: 1e308 };
const VALID_95 = { max: 100_000, used: 95_000, percentage: 95 };
const VALID_0 = { max: 100_000, used: 0, percentage: 0 };
const VALID_120 = { max: 100_000, used: 120_000, percentage: 120 };
const CELLS = [
  { name: "wide-light", width: 1280, height: 900, theme: "light", fontSize: 14 },
  { name: "wide-dark", width: 1280, height: 900, theme: "dark", fontSize: 14 },
  { name: "compact-light", width: 390, height: 844, theme: "light", fontSize: 14 },
  { name: "compact-dark", width: 390, height: 844, theme: "dark", fontSize: 14 },
  {
    name: "compact-dark-high-text-grayscale",
    width: 390,
    height: 844,
    theme: "dark",
    fontSize: 21,
  },
] as const;
type Cell = (typeof CELLS)[number];
interface Usage {
  max: number;
  used: number;
}
interface DeliveredRewrite {
  connectionId: number;
  type: string;
  count: number;
  usage: Usage;
}
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rewriteAgentUsage(message: string | Buffer, agentId: string, usage: Usage) {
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
      contextWindowMaxTokens: usage.max,
      contextWindowUsedTokens: usage.used,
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
  let usage: Usage = VALID_95;
  let connectionCount = 0;
  const rewrites: Record<string, number> = {};
  const deliveries: DeliveredRewrite[] = [];
  await page.routeWebSocket(daemonWsRoutePattern(), (browserSocket) => {
    const connectionId = ++connectionCount;
    const daemonSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => daemonSocket.send(message));
    daemonSocket.onMessage((message) => {
      const transformed = rewriteAgentUsage(message, agentId, usage);
      if (transformed.count > 0) {
        const parsed = JSON.parse(String(transformed.value)) as { message: { type: string } };
        rewrites[parsed.message.type] = (rewrites[parsed.message.type] ?? 0) + transformed.count;
        deliveries.push({
          connectionId,
          type: parsed.message.type,
          count: transformed.count,
          usage,
        });
      }
      browserSocket.send(transformed.value);
    });
  });
  return {
    setUsage(next: Usage) {
      usage = next;
    },
    get connectionCount() {
      return connectionCount;
    },
    get rewriteCount() {
      return Object.values(rewrites).reduce((sum, count) => sum + count, 0);
    },
    rewrites,
    deliveries,
  };
}

async function reloadAppearance(page: Page, cell: Cell): Promise<void> {
  await page.setViewportSize({ width: cell.width, height: cell.height });
  await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
  await page.evaluate(
    ({ key, fontSize }) => {
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(
        key,
        JSON.stringify({ ...saved, theme: "auto", uiBaseFontSize: fontSize }),
      );
    },
    { key: SETTINGS_KEY, fontSize: cell.fontSize },
  );
  await page.reload();
  await expectComposerVisible(page);
}

async function capture(page: Page, directory: string, name: string) {
  const file = path.join(directory, `${name}.png`);
  const bytes = await page.screenshot({ path: file, fullPage: true });
  return { file, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function sourceHash(relativePath: string): Promise<string> {
  const bytes = await readFile(path.join(process.cwd(), relativePath));
  return createHash("sha256").update(bytes).digest("hex");
}

async function reloadWithUsage(
  page: Page,
  cell: Cell,
  boundary: Awaited<ReturnType<typeof installUsageBoundary>>,
  usage: Usage,
): Promise<void> {
  const previousConnectionCount = boundary.connectionCount;
  boundary.setUsage(usage);
  await reloadAppearance(page, cell);
  await expect(page).toHaveURL(/\/workspace\//);
  await expect(
    page
      .getByText("Context meter finite result boundary", { exact: true })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await expect
    .poll(
      () =>
        boundary.deliveries.filter(
          (delivery) =>
            delivery.connectionId > previousConnectionCount &&
            delivery.usage.max === usage.max &&
            delivery.usage.used === usage.used,
        ).length,
    )
    .toBeGreaterThan(0);
}

test("overflowing finite token inputs never render an Infinity meter", async ({ page }) => {
  test.setTimeout(240_000);
  const evidenceRoot = path.join(homedir(), "OpenkTest", "context-meter-invalid");
  await mkdir(evidenceRoot, { recursive: true });
  const phase = process.env.CONTEXT_METER_EVIDENCE_PHASE ?? "run";
  const directory = await mkdtemp(path.join(evidenceRoot, `${phase}-`));
  const session = await seedMockAgentWorkspace({
    repoPrefix: "context-meter-invalid-",
    title: "Context meter finite result boundary",
    initialPrompt: "emit 1 coalesced agent stream update for context meter validation.",
  });
  const boundary = await installUsageBoundary(page, session.agentId);
  const browserArithmetic = await page.evaluate(({ max, used }) => {
    const percentage = (used / max) * 100;
    return { finite: Number.isFinite(percentage), text: String(percentage) };
  }, INVALID_USAGE);
  expect(browserArithmetic).toEqual({ finite: false, text: "Infinity" });
  const evidence = {
    requirement: "bounded TC-123 public renderer proof",
    boundary: "test-gated agent usage rewrite over real isolated daemon WebSocket and Chromium",
    pendingTrackOnly: "untested; the mock stream may complete during the viewport matrix",
    runtime: { daemonPort: getE2EDaemonPort(), daemonHome: process.env.E2E_OPENKALS_HOME },
    agentId: session.agentId,
    inputs: { invalid: INVALID_USAGE, valid95: VALID_95, valid0: VALID_0, valid120: VALID_120 },
    browserArithmetic,
    sourceHashes: {
      meter: await sourceHash("src/components/context-window-meter.tsx"),
      spec: await sourceHash("e2e/browser/context-window-meter-invalid.spec.ts"),
    },
    observations: [] as Array<Record<string, unknown>>,
    rewrites: boundary.rewrites,
    deliveries: boundary.deliveries,
    daemonLog: null as null | { file: string; sha256: string },
    failure: null as string | null,
    completed: false,
    cleanup: { attempted: false, succeeded: false, error: null as string | null },
  };

  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAgentRoute(page, session);

    for (const cell of CELLS) {
      await reloadWithUsage(page, cell, boundary, VALID_95);
      const grayscale = cell.name.endsWith("grayscale");
      if (grayscale) {
        await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
        await expect(page.locator("html")).toHaveCSS("filter", "grayscale(1)");
      }
      const meter = page.getByTestId("context-window-meter");
      await expect(meter).toBeVisible({ timeout: 30_000 });
      await expect(meter).toHaveAttribute("aria-label", /95%/);
      await expect(meter.locator("svg circle")).toHaveCount(2);
      const stroke = await meter
        .locator("svg circle")
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).stroke));
      expect(stroke).toEqual([
        cell.theme === "light" ? "rgb(241, 244, 235)" : "rgb(42, 37, 25)",
        cell.theme === "light" ? "rgb(157, 67, 59)" : "rgb(216, 132, 123)",
      ]);
      const bounds = await meter.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(-1);
      expect(bounds!.y).toBeGreaterThanOrEqual(-1);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(cell.width + 1);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(cell.height + 1);
      await meter.hover();
      await expect(page.getByText("95% used", { exact: true })).toBeVisible();
      if (cell.fontSize === 21) {
        expect(
          await page.evaluate((key) => {
            const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as {
              uiBaseFontSize?: number;
            };
            return saved.uiBaseFontSize;
          }, SETTINGS_KEY),
        ).toBe(21);
        await expect(page.getByText("95% used", { exact: true })).toHaveCSS("font-size", "21px");
      }
      const validBudget = await auditQuietFactoryColorBudget(page);
      expect(validBudget.lemon.length).toBeLessThanOrEqual(1);
      expect(validBudget.tangerine).toEqual([]);
      evidence.observations.push({
        cell: cell.name,
        scenario: "valid95",
        grayscale,
        aria: await meter.getAttribute("aria-label"),
        stroke,
        bounds,
        colorBudget: validBudget,
        screenshot: await capture(page, directory, `${cell.name}-valid95`),
      });

      await reloadWithUsage(page, cell, boundary, INVALID_USAGE);
      if (grayscale) {
        await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
        await expect(page.locator("html")).toHaveCSS("filter", "grayscale(1)");
      }
      await page.evaluate(async () => {
        await new Promise<number>(requestAnimationFrame);
        await new Promise<number>(requestAnimationFrame);
      });
      const invalidMeter = page.getByTestId("context-window-meter");
      const meterCount = await invalidMeter.count();
      const observedAria = meterCount > 0 ? await invalidMeter.getAttribute("aria-label") : null;
      let observedTooltip: string | null = null;
      if (meterCount > 0 && (await invalidMeter.isVisible())) {
        await invalidMeter.hover();
        observedTooltip = await page
          .getByText(/Infinity% used/)
          .first()
          .textContent()
          .catch(() => null);
      }
      const invalidBudget = await auditQuietFactoryColorBudget(page);
      expect(invalidBudget.lemon.length).toBeLessThanOrEqual(1);
      expect(invalidBudget.tangerine).toEqual([]);
      evidence.observations.push({
        cell: cell.name,
        scenario: "finite-input-overflow",
        grayscale,
        usage: INVALID_USAGE,
        computedPercentage: browserArithmetic.text,
        rewriteCount: boundary.rewriteCount,
        meterCount,
        observedAria,
        observedTooltip,
        colorBudget: invalidBudget,
        screenshot: await capture(page, directory, `${cell.name}-invalid`),
      });
      await expect(invalidMeter).toHaveCount(0);
      await expect(page.getByText(/Infinity% used/)).toHaveCount(0);
    }

    for (const control of [VALID_0, VALID_120]) {
      await reloadWithUsage(page, CELLS[0], boundary, control);
      const meter = page.getByTestId("context-window-meter");
      await expect(meter).toBeVisible();
      await expect(meter).toHaveAttribute("aria-label", new RegExp(`${control.percentage}%`));
      const stroke = await meter
        .locator("svg circle")
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).stroke));
      expect(stroke).toEqual([
        "rgb(241, 244, 235)",
        control.percentage === 0 ? "rgb(65, 68, 59)" : "rgb(157, 67, 59)",
      ]);
      await meter.hover();
      await expect(page.getByText(`${control.percentage}% used`, { exact: true })).toBeVisible();
      evidence.observations.push({
        cell: "wide-light",
        scenario: `valid${control.percentage}`,
        usage: control,
        aria: await meter.getAttribute("aria-label"),
        stroke,
        screenshot: await capture(page, directory, `wide-light-valid${control.percentage}`),
      });
    }
    expect(boundary.rewriteCount).toBeGreaterThan(0);
    evidence.completed = true;
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    evidence.cleanup.attempted = true;
    try {
      await session.cleanup();
      evidence.cleanup.succeeded = true;
    } catch (error) {
      evidence.cleanup.error = error instanceof Error ? error.message : String(error);
    }
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome) {
      const log = await readFile(path.join(daemonHome, "daemon.log")).catch(() => null);
      if (log) {
        const file = path.join(directory, "daemon.log");
        await writeFile(file, log);
        evidence.daemonLog = { file, sha256: createHash("sha256").update(log).digest("hex") };
      }
    }
    await writeFile(
      path.join(directory, "manifest.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
    console.log(`CONTEXT_METER_EVIDENCE=${directory}`);
  }
});
