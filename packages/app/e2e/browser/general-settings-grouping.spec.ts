import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { openSettingsSection } from "../support/helpers/settings";

const CELLS = [
  { name: "wide-light", theme: "light", width: 1280, highText: false, grayscale: false },
  { name: "wide-dark", theme: "dark", width: 1280, highText: false, grayscale: false },
  { name: "compact-light", theme: "light", width: 390, highText: false, grayscale: false },
  { name: "compact-dark", theme: "dark", width: 390, highText: false, grayscale: false },
  {
    name: "compact-dark-high-text-grayscale",
    theme: "dark",
    width: 390,
    highText: true,
    grayscale: true,
  },
  { name: "narrow-dark-high-text", theme: "dark", width: 320, highText: true, grayscale: false },
] as const;
const EXPECTED = {
  light: { panel: "rgb(241, 244, 235)", hairline: "rgb(222, 227, 213)" },
  dark: { panel: "rgb(42, 37, 25)", hairline: "rgb(58, 54, 40)" },
} as const;

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = [...color.matchAll(/\d+/g)].slice(0, 3).map((match) => {
      const value = Number(match[0]) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function auditGroup(page: Page, name: string, expectedRows: number) {
  const heading = page.getByText(name, { exact: true }).filter({ visible: true }).last();
  await expect(heading).toBeVisible();
  const section = heading.locator("xpath=../..");
  const result = await section.evaluate((node) => {
    function lineCount(element: HTMLElement | null): number {
      if (!element) return 0;
      const style = getComputedStyle(element);
      const fontSize = Number.parseFloat(style.fontSize);
      const lineHeight = Number.parseFloat(style.lineHeight);
      const effectiveLineHeight = Number.isFinite(lineHeight) ? lineHeight : fontSize * 1.2;
      return Math.round(element.getBoundingClientRect().height / effectiveLineHeight);
    }
    const card = node.children[1]?.firstElementChild as HTMLElement | null;
    const title = node.firstElementChild?.firstElementChild as HTMLElement | null;
    if (!card || !title) throw new Error("General Settings group lacks a heading or card");
    const cardStyle = getComputedStyle(card);
    const cardRect = card.getBoundingClientRect();
    const rows = [...card.children].map((child) => {
      const row = child as HTMLElement;
      const firstLabel = [...row.querySelectorAll<HTMLElement>("*")].find(
        (element) => element.children.length === 0 && Boolean(element.textContent?.trim()),
      );
      const style = getComputedStyle(row);
      const actions = [...row.querySelectorAll<HTMLElement>('button, input, [role="button"]')];
      return {
        label: firstLabel?.textContent?.trim() ?? "",
        labelLines: lineCount(firstLabel ?? null),
        hintLines: lineCount(firstLabel?.nextElementSibling as HTMLElement | null),
        labelColor: getComputedStyle(firstLabel ?? row).color,
        labelFontSize: getComputedStyle(firstLabel ?? row).fontSize,
        borderTopWidth: style.borderTopWidth,
        borderTopColor: style.borderTopColor,
        clippedActions: actions.filter((action) => {
          const rect = action.getBoundingClientRect();
          return (
            rect.width > 0 && (rect.left < cardRect.left - 2 || rect.right > cardRect.right + 2)
          );
        }).length,
      };
    });
    return {
      heading: title.textContent?.trim() ?? "",
      headingColor: getComputedStyle(title).color,
      card: {
        backgroundColor: cardStyle.backgroundColor,
        borderWidths: [
          cardStyle.borderTopWidth,
          cardStyle.borderRightWidth,
          cardStyle.borderBottomWidth,
          cardStyle.borderLeftWidth,
        ],
        borderRadius: cardStyle.borderRadius,
        boxShadow: cardStyle.boxShadow,
        bounds: { left: cardRect.left, right: cardRect.right },
      },
      rows,
    };
  });
  expect(result.heading).toBe(name);
  expect(result.rows).toHaveLength(expectedRows);
  return result;
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  return { name, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function assertGroupContract(
  group: Awaited<ReturnType<typeof auditGroup>>,
  theme: "light" | "dark",
  width: number,
) {
  const expected = EXPECTED[theme];
  expect(group.card.backgroundColor).toBe(expected.panel);
  expect(group.card.borderWidths).toEqual(["0px", "0px", "0px", "0px"]);
  expect(group.card.borderRadius).toBe("0px");
  expect(group.card.boxShadow).toBe("none");
  expect(group.card.bounds.left).toBeGreaterThanOrEqual(-1);
  expect(group.card.bounds.right).toBeLessThanOrEqual(width + 1);
  expect(
    contrastRatio(group.headingColor, theme === "light" ? "rgb(250, 253, 247)" : "rgb(20, 18, 13)"),
  ).toBeGreaterThanOrEqual(4.5);
  for (const [index, row] of group.rows.entries()) {
    expect(row.label.length).toBeGreaterThan(0);
    expect(row.clippedActions).toBe(0);
    expect(contrastRatio(row.labelColor, expected.panel)).toBeGreaterThanOrEqual(4.5);
    expect(row.borderTopWidth).toBe(index === 0 ? "0px" : "1px");
    if (index > 0) expect(row.borderTopColor).toBe(expected.hairline);
  }
}

test("General Settings uses neutral groups and readable rows in six browser cells", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const root = path.resolve(process.cwd(), "../..");
  const sourcePath = "packages/app/e2e/browser/general-settings-grouping.spec.ts";
  const audit = {
    schemaVersion: 1,
    surface: "Settings > General",
    scope: "browser-web App, Links, and Terminal groups; Electron-only Browser data excluded",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }).toString().trim(),
    testSourceSha256: createHash("sha256")
      .update(await readFile(path.join(root, sourcePath)))
      .digest("hex"),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    cells: [] as Array<Record<string, unknown>>,
  };
  expect(audit.daemonPort).not.toBe(6767);
  expect(audit.daemonPort).toBeGreaterThan(0);

  try {
    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: 900 });
      await page.emulateMedia({ colorScheme: cell.theme });
      await page.goto("/settings");
      await page.evaluate(
        ({ theme, highText }) => {
          localStorage.setItem(
            "@openkals:app-settings",
            JSON.stringify({ theme, ...(highText ? { uiBaseFontSize: 21 } : {}) }),
          );
        },
        { theme: cell.theme, highText: cell.highText },
      );
      await page.reload();
      await openSettingsSection(page, "general");
      await expect(page.getByText("Terminal history", { exact: true })).toBeAttached();
      if (cell.grayscale) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
      }

      const groups = [
        await auditGroup(page, "App", 2),
        await auditGroup(page, "Links", 1),
        await auditGroup(page, "Terminal", 1),
      ];
      for (const group of groups) assertGroupContract(group, cell.theme, cell.width);
      expect(groups[0].rows.map((row) => row.label)).toEqual(["Enter key", "Language"]);
      expect(groups[0].rows[0].labelLines).toBeLessThanOrEqual(2);
      expect(groups[0].rows[0].hintLines).toBeLessThanOrEqual(3);
      if (cell.highText) {
        expect(Number.parseFloat(groups[0].rows[0].labelFontSize)).toBeGreaterThanOrEqual(20);
      }
      expect(groups[1].rows[0].label).toBe("Open files in the Side panel");
      expect(groups[2].rows[0].label).toBe("Terminal history");
      const overflow = await page.evaluate(() => ({
        viewportWidth: document.documentElement.clientWidth,
        documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        grayscaleFilter: getComputedStyle(document.documentElement).filter,
      }));
      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1);
      expect(overflow.grayscaleFilter).toBe(cell.grayscale ? "grayscale(1)" : "none");
      const colorBudget = await auditQuietFactoryColorBudget(page);
      expect(colorBudget.lemon).toEqual([]);
      expect(colorBudget.tangerine).toEqual([]);
      audit.cells.push({
        cell,
        groups,
        overflow,
        colorBudget,
        screenshot: await capture(page, testInfo, `${cell.name}.png`),
      });
      if (cell.name === "compact-dark-high-text-grayscale") {
        const queue = page.getByRole("button", { name: "Queue", exact: true });
        await queue.click();
        await expect(queue).toHaveAttribute("aria-selected", "true");
        await expect(
          page.getByText("Enter waits until the turn ends.", { exact: true }),
        ).toBeVisible();
      }
    }
  } finally {
    const daemonHome = audit.daemonHome;
    if (daemonHome) {
      await copyFile(path.join(daemonHome, "daemon.log"), testInfo.outputPath("daemon.log"));
    }
    await writeFile(
      testInfo.outputPath("general-grouping-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
