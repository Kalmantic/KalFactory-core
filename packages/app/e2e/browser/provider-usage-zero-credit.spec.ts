import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { installProviderUsageFixture } from "../support/helpers/provider-usage";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsHostSection } from "../support/helpers/settings";

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const SOURCE_FILES = [
  "packages/app/e2e/browser/provider-usage-zero-credit.spec.ts",
  "packages/app/e2e/support/helpers/provider-usage.ts",
  "packages/app/src/provider-usage/balance-bar.tsx",
  "packages/app/src/styles/quiet-factory-color-budget.test.ts",
] as const;

async function sourceBinding() {
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      SOURCE_FILES.map(async (file) => [
        file,
        createHash("sha256")
          .update(await readFile(path.join(REPO_ROOT, file)))
          .digest("hex"),
      ]),
    ),
  );
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim(),
    sourceSha256,
  };
}

function inspectBalances(card: Locator) {
  return card.evaluate((root) => {
    const labels = [
      "Exhausted credits",
      "Healthy credits",
      "Untoned zero credits",
      "Positive danger credits",
      "Limited danger credits",
    ];
    const leaf = (text: string): HTMLElement => {
      const element = Array.from(root.querySelectorAll<HTMLElement>("*")).find(
        (candidate) => candidate.childElementCount === 0 && candidate.textContent?.trim() === text,
      );
      if (!element) throw new Error(`Missing balance label: ${text}`);
      return element;
    };
    const bounds = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        unobscured: hit === element || element.contains(hit),
      };
    };
    const panelColor = (element: HTMLElement): string => {
      let node: Element | null = element;
      while (node) {
        const color = getComputedStyle(node).backgroundColor;
        if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
        node = node.parentElement;
      }
      throw new Error("Balance has no painted panel");
    };
    const rows = labels.map((name) => {
      const label = leaf(name);
      const row = label.parentElement;
      const container = row?.parentElement;
      const amount = row?.children.item(1);
      if (
        !(row instanceof HTMLElement) ||
        !(container instanceof HTMLElement) ||
        !(amount instanceof HTMLElement)
      ) {
        throw new Error(`Missing balance amount: ${name}`);
      }
      const reset = Array.from(amount.querySelectorAll<HTMLElement>("*")).find(
        (candidate) =>
          candidate.childElementCount === 0 && candidate.textContent?.trim() === "· resets 6h",
      );
      const track = container.children.item(1);
      const fill = track?.firstElementChild;
      if (track && (!(track instanceof HTMLElement) || !(fill instanceof HTMLElement))) {
        throw new Error(`Invalid balance track: ${name}`);
      }
      return {
        name,
        label: { color: getComputedStyle(label).color, bounds: bounds(label) },
        amount: {
          text: amount.textContent?.trim(),
          color: getComputedStyle(amount).color,
          bounds: bounds(amount),
        },
        reset: reset ? { color: getComputedStyle(reset).color, bounds: bounds(reset) } : null,
        panel: panelColor(container),
        track:
          track && fill
            ? {
                color: getComputedStyle(track).backgroundColor,
                fill: getComputedStyle(fill).backgroundColor,
                usedPct: Math.round(
                  (fill.getBoundingClientRect().width / track.getBoundingClientRect().width) * 100,
                ),
              }
            : null,
      };
    });
    return {
      rows,
      providerNameColor: getComputedStyle(leaf("Zero-credit usage")).color,
      viewportWidth: window.innerWidth,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    };
  });
}

test("signals an exhausted remaining-only credit amount without coloring usage chrome", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.clock.setFixedTime(new Date("2026-10-04T12:00:00.000Z"));
  const serverId = getServerId();
  const fixture = await installProviderUsageFixture(page, [
    {
      fetchedAt: "2026-10-04T11:59:00.000Z",
      providers: [
        {
          providerId: "codex",
          displayName: "Zero-credit usage",
          status: "available",
          planLabel: null,
          windows: [],
          balances: [
            {
              id: "exhausted",
              label: "Exhausted credits",
              remaining: 0,
              unit: "usd",
              tone: "danger",
              resetsAt: "2026-10-04T18:00:00.000Z",
            },
            { id: "healthy", label: "Healthy credits", remaining: 3, unit: "usd", tone: "ok" },
            { id: "untoned", label: "Untoned zero credits", remaining: 0, unit: "usd" },
            {
              id: "positive-danger",
              label: "Positive danger credits",
              remaining: 3,
              unit: "usd",
              tone: "danger",
            },
            {
              id: "limited-danger",
              label: "Limited danger credits",
              used: 95,
              limit: 100,
              unit: "usd",
              tone: "danger",
            },
          ],
        },
      ],
    },
  ]);

  const audit = {
    schemaVersion: 1,
    boundary: "provider.usage.list.response remaining-only exhausted credits",
    ...(await sourceBinding()),
    daemonPort: process.env.E2E_DAEMON_PORT ?? null,
    metroPort: process.env.E2E_METRO_PORT ?? null,
    daemonHome: process.env.OPENKALS_HOME ?? null,
    observations: [] as Array<{
      theme: string;
      width: number;
      height: number;
      result: Awaited<ReturnType<typeof inspectBalances>>;
      colorBudget: Awaited<ReturnType<typeof auditQuietFactoryColorBudget>>;
      screenshot: { name: string; bytes: number; sha256: string };
    }>,
    requestCount: 0,
    completed: false,
    failure: null as string | null,
  };
  try {
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHostSection(page, serverId, "usage");
    const card = page.getByTestId("provider-usage-card");

    for (const [theme, width, height, danger, foreground, muted, panel] of [
      [
        "light",
        1280,
        800,
        "rgb(157, 67, 59)",
        "rgb(20, 18, 13)",
        "rgb(65, 68, 59)",
        "rgb(241, 244, 235)",
      ],
      [
        "light",
        390,
        844,
        "rgb(157, 67, 59)",
        "rgb(20, 18, 13)",
        "rgb(65, 68, 59)",
        "rgb(241, 244, 235)",
      ],
      [
        "dark",
        390,
        844,
        "rgb(216, 132, 123)",
        "rgb(250, 253, 247)",
        "rgb(210, 205, 189)",
        "rgb(42, 37, 25)",
      ],
      [
        "dark",
        1280,
        800,
        "rgb(216, 132, 123)",
        "rgb(250, 253, 247)",
        "rgb(210, 205, 189)",
        "rgb(42, 37, 25)",
      ],
    ] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height });
      await page.reload();
      await expect(card.getByText("Zero-credit usage", { exact: true })).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await expect
        .poll(() => fixture.requestCount())
        .toBeGreaterThanOrEqual(audit.observations.length + 1);
      const result = await inspectBalances(card);
      const colorBudget = await auditQuietFactoryColorBudget(page);
      const name = `zero-credit-${theme}-${width}.png`;
      const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
      await testInfo.attach(name, { body: bytes, contentType: "image/png" });
      audit.observations.push({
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

      expect(result.providerNameColor).toBe(foreground);
      expect(result.documentWidth).toBeLessThanOrEqual(result.viewportWidth + 1);
      expect(result.rows.map((row) => row.amount.text)).toEqual([
        "$0.00 left · resets 6h",
        "$3.00 left",
        "$0.00 left",
        "$3.00 left",
        "$95.00 / $100.00",
      ]);
      expect(result.rows.map((row) => row.track?.usedPct ?? null)).toEqual([
        null,
        null,
        null,
        null,
        95,
      ]);
      expect(result.rows.map((row) => row.amount.color)).toEqual([
        danger,
        foreground,
        foreground,
        foreground,
        foreground,
      ]);
      expect(result.rows.map((row) => row.label.color)).toEqual(Array(5).fill(muted));
      expect(result.rows.map((row) => row.panel)).toEqual(Array(5).fill(panel));
      expect(result.rows[0]?.reset?.color).toBe(muted);
      expect(result.rows[4]?.track).toEqual({ color: panel, fill: danger, usedPct: 95 });
      for (const row of result.rows) {
        for (const item of [row.label, row.amount, row.reset].filter((value) => value !== null)) {
          expect(item.bounds.width).toBeGreaterThan(0);
          expect(item.bounds.top).toBeGreaterThanOrEqual(0);
          expect(item.bounds.right).toBeLessThanOrEqual(width + 1);
          expect(item.bounds.bottom).toBeLessThanOrEqual(height + 1);
          expect(item.bounds.unobscured).toBe(true);
        }
      }
      expect(colorBudget.lemon).toEqual([]);
      expect(colorBudget.tangerine).toEqual([]);
    }
    audit.completed = true;
  } catch (error) {
    audit.failure = String(error);
    throw error;
  } finally {
    audit.requestCount = fixture.requestCount();
    const artifact = testInfo.outputPath("zero-credit-boundary-audit.json");
    await writeFile(artifact, `${JSON.stringify(audit, null, 2)}\n`);
    await testInfo.attach("zero-credit-boundary-audit.json", {
      path: artifact,
      contentType: "application/json",
    });
  }
});
