import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { installProviderUsageFixture } from "../support/helpers/provider-usage";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsHostSection } from "../support/helpers/settings";

function inspectProviderUsageChart(card: Locator) {
  return card.evaluate((root) => {
    const labels = ["Default range", "Healthy range", "Warning range", "Danger range"];
    const bars = labels.map((name) => {
      const label = Array.from(root.querySelectorAll<HTMLElement>("*")).find(
        (element) => element.childElementCount === 0 && element.textContent?.trim() === name,
      );
      const row = label?.parentElement;
      const container = row?.parentElement;
      const track = container?.children.item(1);
      const fill = track?.firstElementChild;
      if (
        !(label instanceof HTMLElement) ||
        !(track instanceof HTMLElement) ||
        !(fill instanceof HTMLElement)
      ) {
        throw new Error(`Missing rendered provider usage bar: ${name}`);
      }
      const trackWidth = track.getBoundingClientRect().width;
      if (trackWidth <= 0) throw new Error(`Provider usage track has no width: ${name}`);
      let panel: Element | null = container ?? null;
      let panelColor = "transparent";
      while (panel) {
        panelColor = getComputedStyle(panel).backgroundColor;
        if (panelColor !== "transparent" && panelColor !== "rgba(0, 0, 0, 0)") break;
        panel = panel.parentElement;
      }
      return {
        name,
        fill: getComputedStyle(fill).backgroundColor,
        track: getComputedStyle(track).backgroundColor,
        label: getComputedStyle(label).color,
        panel: panelColor,
        usedPct: Math.round((fill.getBoundingClientRect().width / trackWidth) * 100),
      };
    });
    const brandFills = Array.from(root.querySelectorAll<HTMLElement>("*"))
      .map((element) => getComputedStyle(element).backgroundColor)
      .filter((color) => color === "rgb(245, 197, 24)" || color === "rgb(255, 90, 31)");
    return { bars, brandFills };
  });
}

async function readProviderUsageFillColors(card: Locator): Promise<string[]> {
  const result = await inspectProviderUsageChart(card);
  return result.bars.map((bar) => bar.fill);
}

function inspectAtRiskUsage(card: Locator) {
  return card.evaluate((root) => {
    const leaf = (text: string): HTMLElement => {
      const element = Array.from(root.querySelectorAll<HTMLElement>("*")).find(
        (candidate) => candidate.childElementCount === 0 && candidate.textContent?.trim() === text,
      );
      if (!element) throw new Error(`Missing rendered provider usage text: ${text}`);
      return element;
    };
    const style = (element: HTMLElement) => getComputedStyle(element);
    const bounds = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        unobscured: hit === element || element.contains(hit),
      };
    };
    const bar = (label: string) => {
      const text = leaf(label);
      const container = text.parentElement?.parentElement;
      const track = container?.children.item(1);
      const fill = track?.firstElementChild;
      if (!(track instanceof HTMLElement) || !(fill instanceof HTMLElement)) {
        throw new Error(`Missing rendered provider usage bar: ${label}`);
      }
      let panel: Element | null = container ?? null;
      let panelColor = "transparent";
      while (panel) {
        panelColor = getComputedStyle(panel).backgroundColor;
        if (panelColor !== "transparent" && panelColor !== "rgba(0, 0, 0, 0)") break;
        panel = panel.parentElement;
      }
      return {
        label: style(text).color,
        track: style(track).backgroundColor,
        fill: style(fill).backgroundColor,
        panel: panelColor,
      };
    };
    const risk = leaf("· runs out 6h");
    const reset = leaf("· resets 6h");
    const name = leaf("At-risk usage");
    return {
      name: { color: style(name).color, bounds: bounds(name) },
      risk: { text: risk.textContent?.trim(), color: style(risk).color, bounds: bounds(risk) },
      reset: { text: reset.textContent?.trim(), color: style(reset).color, bounds: bounds(reset) },
      riskPercent: style(risk.parentElement ?? risk).color,
      resetPercent: style(reset.parentElement ?? reset).color,
      atRiskBar: bar("At-risk window"),
      resetBar: bar("Reset-only window"),
      viewportWidth: window.innerWidth,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    };
  });
}

function inspectProviderUsageBalances(card: Locator) {
  return card.evaluate((root) => {
    const leaf = (text: string): HTMLElement => {
      const element = Array.from(root.querySelectorAll<HTMLElement>("*")).find(
        (candidate) => candidate.childElementCount === 0 && candidate.textContent?.trim() === text,
      );
      if (!element) throw new Error(`Missing rendered balance text: ${text}`);
      return element;
    };
    const bounds = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const point = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        unobscured: point === element || element.contains(point),
      };
    };
    const solidPanelColor = (element: HTMLElement): string => {
      let current: Element | null = element;
      while (current) {
        const color = getComputedStyle(current).backgroundColor;
        if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
        current = current.parentElement;
      }
      throw new Error("Balance has no painted panel");
    };
    const trackSample = (container: HTMLElement, name: string) => {
      const track = container.children.item(1);
      if (!track) return null;
      const fill = track.firstElementChild;
      if (!(track instanceof HTMLElement) || !(fill instanceof HTMLElement)) {
        throw new Error(`Invalid rendered balance track: ${name}`);
      }
      const trackWidth = track.getBoundingClientRect().width;
      if (trackWidth <= 0) throw new Error(`Balance track has no width: ${name}`);
      return {
        color: getComputedStyle(track).backgroundColor,
        height: track.getBoundingClientRect().height,
        fill: getComputedStyle(fill).backgroundColor,
        fillHeight: fill.getBoundingClientRect().height,
        usedPct: Math.round((fill.getBoundingClientRect().width / trackWidth) * 100),
      };
    };
    const rows = [
      "Default balance",
      "Healthy balance",
      "Warning balance",
      "Danger balance",
      "Remaining-only balance",
    ].map((name) => {
      const label = leaf(name);
      const row = label.parentElement;
      const container = row?.parentElement;
      const value = row?.children.item(1);
      if (
        !(row instanceof HTMLElement) ||
        !(container instanceof HTMLElement) ||
        !(value instanceof HTMLElement)
      ) {
        throw new Error(`Missing rendered balance row: ${name}`);
      }
      const reset = Array.from(value.querySelectorAll<HTMLElement>("*")).find(
        (element) =>
          element.childElementCount === 0 && element.textContent?.trim() === "· resets 6h",
      );
      return {
        name,
        label: { color: getComputedStyle(label).color, bounds: bounds(label) },
        value: {
          text: value.textContent?.trim(),
          color: getComputedStyle(value).color,
          bounds: bounds(value),
        },
        reset: reset
          ? {
              text: reset.textContent?.trim(),
              color: getComputedStyle(reset).color,
              bounds: bounds(reset),
            }
          : null,
        panel: solidPanelColor(container),
        track: trackSample(container, name),
      };
    });
    return {
      providerNameColor: getComputedStyle(leaf("Balance usage")).color,
      rows,
      viewportWidth: window.innerWidth,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    };
  });
}

test.describe("provider usage settings", () => {
  test("contains balance tones to four-pixel tracks while amounts stay neutral", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.clock.setFixedTime(new Date("2026-10-04T12:00:00.000Z"));
    const serverId = getServerId();
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-10-04T11:59:00.000Z",
        providers: [
          {
            providerId: "mock",
            displayName: "Balance usage",
            status: "available",
            planLabel: null,
            windows: [],
            balances: [
              {
                id: "default",
                label: "Default balance",
                used: 42,
                limit: 100,
                unit: "requests",
                resetsAt: "2026-10-04T18:00:00.000Z",
              },
              {
                id: "ok",
                label: "Healthy balance",
                used: 42,
                limit: 100,
                unit: "requests",
                tone: "ok",
              },
              {
                id: "warning",
                label: "Warning balance",
                remaining: 29,
                limit: 100,
                unit: "requests",
                tone: "warning",
              },
              {
                id: "danger",
                label: "Danger balance",
                used: 95,
                limit: 100,
                unit: "requests",
                tone: "danger",
              },
              {
                id: "remaining",
                label: "Remaining-only balance",
                remaining: 30,
                unit: "credits",
                resetsAt: "2026-10-04T18:00:00.000Z",
              },
            ],
          },
        ],
      },
    ]);

    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHostSection(page, serverId, "usage");
    await usageFixture.waitForRequestCount(1);

    const card = page.getByTestId("provider-usage-card");
    const observations = [];
    for (const [theme, width, height, fills, muted, foreground, panel] of [
      [
        "light",
        1280,
        800,
        ["rgb(65, 68, 59)", "rgb(62, 112, 74)", "rgb(123, 93, 57)", "rgb(157, 67, 59)"],
        "rgb(65, 68, 59)",
        "rgb(20, 18, 13)",
        "rgb(241, 244, 235)",
      ],
      [
        "light",
        390,
        844,
        ["rgb(65, 68, 59)", "rgb(62, 112, 74)", "rgb(123, 93, 57)", "rgb(157, 67, 59)"],
        "rgb(65, 68, 59)",
        "rgb(20, 18, 13)",
        "rgb(241, 244, 235)",
      ],
      [
        "dark",
        390,
        844,
        ["rgb(210, 205, 189)", "rgb(108, 177, 123)", "rgb(192, 150, 100)", "rgb(216, 132, 123)"],
        "rgb(210, 205, 189)",
        "rgb(250, 253, 247)",
        "rgb(42, 37, 25)",
      ],
      [
        "dark",
        1280,
        800,
        ["rgb(210, 205, 189)", "rgb(108, 177, 123)", "rgb(192, 150, 100)", "rgb(216, 132, 123)"],
        "rgb(210, 205, 189)",
        "rgb(250, 253, 247)",
        "rgb(42, 37, 25)",
      ],
    ] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height });
      await page.reload();
      await expect(card.getByText("Balance usage", { exact: true })).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      const result = await inspectProviderUsageBalances(card);
      expect(result.providerNameColor).toBe(foreground);
      expect(result.documentWidth).toBeLessThanOrEqual(result.viewportWidth + 1);
      expect(result.rows.map((row) => row.value.text)).toEqual([
        "42 / 100 · resets 6h",
        "42 / 100",
        "71 / 100",
        "95 / 100",
        "30 left · resets 6h",
      ]);
      expect(result.rows.map((row) => row.track?.usedPct ?? null)).toEqual([42, 42, 71, 95, null]);
      expect(result.rows.map((row) => row.track?.fill ?? null)).toEqual([...fills, null]);
      for (const row of result.rows) {
        expect(row.label.color).toBe(muted);
        expect(row.value.color).toBe(foreground);
        expect(row.panel).toBe(panel);
        expect(row.reset?.color ?? null).toBe(
          row.name === "Default balance" || row.name === "Remaining-only balance" ? muted : null,
        );
        if (row.track) {
          expect(row.track.color).toBe(panel);
          expect(row.track.height).toBe(4);
          expect(row.track.fillHeight).toBe(4);
        } else {
          expect(row.name).toBe("Remaining-only balance");
        }
        for (const item of [row.label, row.value, row.reset].filter((value) => value !== null)) {
          expect(item.bounds.width).toBeGreaterThan(0);
          expect(item.bounds.top).toBeGreaterThanOrEqual(0);
          expect(item.bounds.right).toBeLessThanOrEqual(width + 1);
          expect(item.bounds.bottom).toBeLessThanOrEqual(height + 1);
          expect(item.bounds.unobscured).toBe(true);
        }
      }
      const colorBudget = await auditQuietFactoryColorBudget(page);
      expect(colorBudget.lemon).toEqual([]);
      expect(colorBudget.tangerine).toEqual([]);
      const name = `provider-usage-balances-${theme}-${width}.png`;
      const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
      await testInfo.attach(name, { body: bytes, contentType: "image/png" });
      observations.push({
        theme,
        width,
        height,
        result,
        colorBudget,
        screenshot: {
          name,
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      });
    }
    const artifact = testInfo.outputPath("provider-usage-balance-boundary.json");
    await writeFile(artifact, `${JSON.stringify({ observations }, null, 2)}\n`);
    await testInfo.attach("provider-usage-balance-boundary.json", {
      path: artifact,
      contentType: "application/json",
    });
  });

  test("keeps at-risk forecast text semantic while usage chrome stays neutral", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.clock.setFixedTime(new Date("2026-10-04T12:00:00.000Z"));
    const serverId = getServerId();
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-10-04T11:59:00.000Z",
        providers: [
          {
            providerId: "mock",
            displayName: "At-risk usage",
            status: "available",
            planLabel: null,
            windows: [
              {
                id: "risk",
                label: "At-risk window",
                usedPct: 42,
                runsOutAt: "2026-10-04T18:00:00.000Z",
                shortfallPct: 18,
              },
              {
                id: "reset",
                label: "Reset-only window",
                usedPct: 42,
                resetsAt: "2026-10-04T18:00:00.000Z",
              },
            ],
          },
        ],
      },
    ]);

    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHostSection(page, serverId, "usage");
    await usageFixture.waitForRequestCount(1);

    const card = page.getByTestId("provider-usage-card");
    const observations = [];
    for (const [theme, width, height, danger, muted, foreground, panel] of [
      [
        "light",
        1280,
        800,
        "rgb(157, 67, 59)",
        "rgb(65, 68, 59)",
        "rgb(20, 18, 13)",
        "rgb(241, 244, 235)",
      ],
      [
        "light",
        390,
        844,
        "rgb(157, 67, 59)",
        "rgb(65, 68, 59)",
        "rgb(20, 18, 13)",
        "rgb(241, 244, 235)",
      ],
      [
        "dark",
        390,
        844,
        "rgb(216, 132, 123)",
        "rgb(210, 205, 189)",
        "rgb(250, 253, 247)",
        "rgb(42, 37, 25)",
      ],
      [
        "dark",
        1280,
        800,
        "rgb(216, 132, 123)",
        "rgb(210, 205, 189)",
        "rgb(250, 253, 247)",
        "rgb(42, 37, 25)",
      ],
    ] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height });
      await page.reload();
      await expect(card.getByText("At-risk usage", { exact: true })).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await expect(card.getByText("runs out 6h", { exact: false })).toBeVisible();
      await expect(card.getByText("resets 6h", { exact: false })).toBeVisible();
      const result = await inspectAtRiskUsage(card);
      expect(result.risk.text).toBe("· runs out 6h");
      expect(result.reset.text).toBe("· resets 6h");
      expect(result.risk.color).toBe(danger);
      expect(result.reset.color).toBe(muted);
      expect(result.riskPercent).toBe(foreground);
      expect(result.resetPercent).toBe(foreground);
      expect(result.name.color).toBe(foreground);
      expect(result.atRiskBar).toEqual({ label: muted, track: panel, fill: muted, panel });
      expect(result.resetBar).toEqual({ label: muted, track: panel, fill: muted, panel });
      expect(result.documentWidth).toBeLessThanOrEqual(result.viewportWidth + 1);
      for (const label of [result.risk, result.reset]) {
        expect(label.bounds.width).toBeGreaterThan(0);
        expect(label.bounds.top).toBeGreaterThanOrEqual(0);
        expect(label.bounds.right).toBeLessThanOrEqual(width + 1);
        expect(label.bounds.bottom).toBeLessThanOrEqual(height + 1);
        expect(label.bounds.unobscured).toBe(true);
      }
      const colorBudget = await auditQuietFactoryColorBudget(page);
      expect(colorBudget.lemon).toEqual([]);
      expect(colorBudget.tangerine).toEqual([]);

      const name = `provider-usage-at-risk-${theme}-${width}.png`;
      const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
      await testInfo.attach(name, { body: bytes, contentType: "image/png" });
      observations.push({
        theme,
        width,
        height,
        result,
        colorBudget,
        screenshot: {
          name,
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      });
    }
    const artifact = testInfo.outputPath("provider-usage-at-risk-boundary.json");
    await writeFile(artifact, `${JSON.stringify({ observations }, null, 2)}\n`);
    await testInfo.attach("provider-usage-at-risk-boundary.json", {
      path: artifact,
      contentType: "application/json",
    });
  });

  test("keeps measured usage colors inside neutral chart cards across appearance and width", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const serverId = getServerId();
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "mock",
            displayName: "Measured usage",
            status: "available",
            planLabel: null,
            windows: [
              { id: "default", label: "Default range", usedPct: 42 },
              { id: "healthy", label: "Healthy range", usedPct: 42, tone: "ok" },
              { id: "warning", label: "Warning range", usedPct: 71 },
              { id: "danger", label: "Danger range", usedPct: 95 },
            ],
          },
        ],
      },
    ]);

    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHostSection(page, serverId, "usage");
    await usageFixture.waitForRequestCount(1);

    const card = page.getByTestId("provider-usage-card");
    await expect(card.getByText("Measured usage", { exact: true })).toBeVisible();

    const observations = [];
    for (const [theme, width, height, fills, label, panel] of [
      [
        "light",
        1280,
        800,
        ["rgb(65, 68, 59)", "rgb(62, 112, 74)", "rgb(123, 93, 57)", "rgb(157, 67, 59)"],
        "rgb(65, 68, 59)",
        "rgb(241, 244, 235)",
      ],
      [
        "light",
        390,
        844,
        ["rgb(65, 68, 59)", "rgb(62, 112, 74)", "rgb(123, 93, 57)", "rgb(157, 67, 59)"],
        "rgb(65, 68, 59)",
        "rgb(241, 244, 235)",
      ],
      [
        "dark",
        390,
        844,
        ["rgb(210, 205, 189)", "rgb(108, 177, 123)", "rgb(192, 150, 100)", "rgb(216, 132, 123)"],
        "rgb(210, 205, 189)",
        "rgb(42, 37, 25)",
      ],
      [
        "dark",
        1280,
        800,
        ["rgb(210, 205, 189)", "rgb(108, 177, 123)", "rgb(192, 150, 100)", "rgb(216, 132, 123)"],
        "rgb(210, 205, 189)",
        "rgb(42, 37, 25)",
      ],
    ] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height });
      await page.reload();
      await expect(card.getByText("Measured usage", { exact: true })).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await expect.poll(() => readProviderUsageFillColors(card)).toEqual(fills);
      const result = await inspectProviderUsageChart(card);
      expect(result.bars.map((bar) => bar.usedPct)).toEqual([42, 42, 71, 95]);
      expect(result.bars.map((bar) => bar.track)).toEqual(Array(4).fill(panel));
      expect(result.bars.map((bar) => bar.panel)).toEqual(Array(4).fill(panel));
      expect(result.bars.map((bar) => bar.label)).toEqual(Array(4).fill(label));
      expect(result.brandFills).toEqual([]);

      const screenshot = testInfo.outputPath(`provider-usage-chart-${theme}-${width}.png`);
      await page.screenshot({ path: screenshot });
      await testInfo.attach(`provider-usage-chart-${theme}-${width}`, {
        path: screenshot,
        contentType: "image/png",
      });
      observations.push({ theme, width, height, ...result, screenshot });
    }

    const artifact = testInfo.outputPath("provider-usage-chart-boundary.json");
    await writeFile(artifact, `${JSON.stringify({ observations }, null, 2)}\n`);
    await testInfo.attach("provider-usage-chart-boundary", {
      path: artifact,
      contentType: "application/json",
    });
  });

  test("renders every provider returned by the daemon usage RPC", async ({ page }) => {
    test.setTimeout(120_000);
    const serverId = getServerId();
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "claude",
            displayName: "Claude",
            status: "available",
            planLabel: "Max 20x",
            windows: [{ id: "session", label: "Session", usedPct: 7 }],
          },
          {
            providerId: "codex",
            displayName: "Codex",
            status: "available",
            planLabel: "Pro 20x",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 29 }],
          },
          {
            providerId: "glm",
            displayName: "GLM coding plan",
            status: "available",
            planLabel: "GLM coding plan",
            sourceLabel: "OpenUsage 0.6.27",
            windows: [
              { id: "biweekly", label: "Biweekly", usedPct: 23 },
              { id: "daily", label: "Daily", remainingPct: 30 },
            ],
            balances: [
              { id: "credits", label: "Credits", remaining: 1234, unit: "credits" },
              { id: "extra", label: "Extra usage", used: 5, limit: 20, unit: "usd" },
            ],
            details: [{ id: "valid", label: "Valid until", value: "2026-12-31" }],
          },
        ],
      },
    ]);

    await gotoAppShell(page);
    await openSettings(page);
    expect(usageFixture.requestCount()).toBe(0);
    await openSettingsHostSection(page, serverId, "usage");
    await usageFixture.waitForRequestCount(1);

    const card = page.getByTestId("provider-usage-card");
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card.getByText("Claude", { exact: true })).toBeVisible();
    await expect(card.getByText("Codex", { exact: true })).toBeVisible();
    await expect(card.getByText("GLM coding plan", { exact: true }).first()).toBeVisible();
    await expect(card.getByText("Biweekly", { exact: true })).toBeVisible();
    await expect(card.getByText("Daily", { exact: true })).toBeVisible();
    await expect(card.getByText("70%")).toBeVisible();
    await expect(card.getByText("Credits", { exact: true })).toBeVisible();
    await expect(card.getByText("1,234 left", { exact: true })).toBeVisible();
    await expect(card.getByText("Extra usage", { exact: true })).toBeVisible();
    await expect(card.getByText("$5.00 / $20.00", { exact: true })).toBeVisible();
    await expect(card.getByText("Valid until", { exact: true })).toBeVisible();
    await expect(card.getByText("2026-12-31", { exact: true })).toBeVisible();
    await expect(card.getByText(/OpenUsage 0\.6\.27/)).toBeVisible();
  });

  test("refresh invalidates and refetches usage", async ({ page }) => {
    test.setTimeout(120_000);
    const serverId = getServerId();
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "glm",
            displayName: "GLM coding plan",
            status: "available",
            planLabel: "GLM coding plan",
            windows: [{ id: "biweekly", label: "Biweekly", usedPct: 23 }],
          },
        ],
      },
      {
        fetchedAt: "2026-06-19T00:01:00.000Z",
        providers: [
          {
            providerId: "glm",
            displayName: "GLM coding plan",
            status: "available",
            planLabel: "GLM coding plan",
            windows: [{ id: "biweekly", label: "Biweekly", usedPct: 64 }],
          },
        ],
      },
    ]);

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHostSection(page, serverId, "usage");
    await usageFixture.waitForRequestCount(1);
    await expect(page.getByText("23%")).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await usageFixture.waitForRequestCount(2);

    expect(usageFixture.requestCount()).toBe(2);
    await expect(page.getByText("64%")).toBeVisible();
  });

  test("one provider error does not collapse the usage list", async ({ page }) => {
    test.setTimeout(120_000);
    const serverId = getServerId();
    await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "claude",
            displayName: "Claude",
            status: "error",
            planLabel: null,
            windows: [],
            error: "Claude auth expired",
          },
          {
            providerId: "codex",
            displayName: "Codex",
            status: "available",
            planLabel: "Pro 20x",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 71 }],
          },
        ],
      },
    ]);

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHostSection(page, serverId, "usage");

    const card = page.getByTestId("provider-usage-card");
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card.getByText("Error", { exact: true })).toBeVisible();
    await expect(card.getByText("Claude auth expired", { exact: true })).toBeVisible();
    await expect(card.getByText("Codex", { exact: true })).toBeVisible();
    await expect(card.getByText("71%")).toBeVisible();
  });
});
