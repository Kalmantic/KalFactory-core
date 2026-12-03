import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { openSettingsSection } from "../support/helpers/settings";

const execFileAsync = promisify(execFile);
const SETTINGS_KEY = "@openkals:app-settings";
const GROUPS = [
  { name: "Theme", rows: 1 },
  { name: "Chat", rows: 3 },
  { name: "Fonts", rows: 2 },
  { name: "Code", rows: 3 },
] as const;
const CELLS = [
  {
    name: "wide-light",
    theme: "light",
    width: 1280,
    height: 900,
    highText: false,
    grayscale: false,
  },
  { name: "wide-dark", theme: "dark", width: 1280, height: 900, highText: false, grayscale: false },
  {
    name: "compact-light",
    theme: "light",
    width: 390,
    height: 844,
    highText: false,
    grayscale: false,
  },
  {
    name: "compact-dark",
    theme: "dark",
    width: 390,
    height: 844,
    highText: false,
    grayscale: false,
  },
  {
    name: "compact-dark-high-text-grayscale",
    theme: "dark",
    width: 390,
    height: 844,
    highText: true,
    grayscale: true,
  },
] as const;
const EXPECTED = {
  light: { panel: "rgb(241, 244, 235)", hairline: "rgb(222, 227, 213)" },
  dark: { panel: "rgb(42, 37, 25)", hairline: "rgb(58, 54, 40)" },
} as const;
const EXPECTED_PRECOMMIT_HOST_STATUS = [
  " M Factory_Small_Improvements_EVIDENCE.md",
  " M Factory_Small_Improvements_HANDOFF.md",
  " M TODO.md",
  "?? packages/app/e2e/browser/software-factory-settings-appearance-grouping.local.spec.ts",
] as const;

function rgb(value: string): [number, number, number] {
  const match = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) throw new Error(`Expected computed RGB color, got ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = rgb(color).map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function sourceState(root: string) {
  const run = async (...args: string[]) =>
    (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  return {
    root,
    branch: await run("branch", "--show-current"),
    revision: await run("rev-parse", "HEAD"),
    originMain: await run("rev-parse", "origin/main"),
    status: (await execFileAsync("git", ["status", "--short"], { cwd: root })).stdout.trimEnd(),
  };
}

function groupLocators(page: Page, name: string) {
  const heading = page.getByText(name, { exact: true }).filter({ visible: true }).first();
  const section = heading.locator("xpath=../..");
  const card = section.locator(":scope > div:nth-child(2) > div:first-child");
  return { heading, section, card };
}

async function auditGroup(page: Page, name: string, expectedRows: number) {
  const { heading, section, card } = groupLocators(page, name);
  await expect(heading).toBeVisible();
  await expect(card).toBeAttached();
  const result = await section.evaluate(
    (node, input) => {
      const sectionHeading = node.firstElementChild?.firstElementChild as HTMLElement | null;
      const cardElement = node.children[1]?.firstElementChild as HTMLElement | null;
      if (!sectionHeading || !cardElement)
        throw new Error(`Missing immediate ${input.name} grouping card`);
      const cardStyle = getComputedStyle(cardElement);
      const headingStyle = getComputedStyle(sectionHeading);
      const cardRect = cardElement.getBoundingClientRect();
      const rows = [...cardElement.children].map((row, index) => {
        const element = row as HTMLElement;
        const style = getComputedStyle(element);
        const textLeaf = [...element.querySelectorAll<HTMLElement>("*")].find(
          (candidate) => candidate.children.length === 0 && Boolean(candidate.textContent?.trim()),
        );
        const textStyle = textLeaf ? getComputedStyle(textLeaf) : style;
        return {
          index,
          text: element.textContent?.replace(/\s+/g, " ").trim().slice(0, 100) ?? "",
          borderTopWidth: style.borderTopWidth,
          borderTopColor: style.borderTopColor,
          foreground: textStyle.color,
        };
      });
      const clippedActions = [
        ...cardElement.querySelectorAll<HTMLElement>(
          'button, input, [role="button"], [role="switch"]',
        ),
      ].flatMap((action) => {
        const rect = action.getBoundingClientRect();
        const style = getComputedStyle(action);
        if (rect.width === 0 || rect.height === 0 || style.display === "none") return [];
        return rect.left < cardRect.left - 2 || rect.right > cardRect.right + 2
          ? [action.getAttribute("aria-label") ?? action.textContent?.trim() ?? action.tagName]
          : [];
      });
      return {
        name: input.name,
        sectionTop: node.getBoundingClientRect().top,
        heading: {
          text: sectionHeading.textContent?.trim(),
          color: headingStyle.color,
          fontSize: headingStyle.fontSize,
        },
        card: {
          backgroundColor: cardStyle.backgroundColor,
          borderWidths: [
            cardStyle.borderTopWidth,
            cardStyle.borderRightWidth,
            cardStyle.borderBottomWidth,
            cardStyle.borderLeftWidth,
          ],
          borderRadius: cardStyle.borderRadius,
          outlineWidth: cardStyle.outlineWidth,
          boxShadow: cardStyle.boxShadow,
          bounds: { left: cardRect.left, right: cardRect.right, width: cardRect.width },
        },
        rows,
        clippedActions,
      };
    },
    { name },
  );
  expect(result.heading.text).toBe(name);
  expect(result.rows).toHaveLength(expectedRows);
  expect(result.clippedActions).toEqual([]);
  return result;
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

type GroupAudit = Awaited<ReturnType<typeof auditGroup>>;

function assertGroupContract(group: GroupAudit, theme: "light" | "dark", width: number) {
  const expected = EXPECTED[theme];
  expect(group.card.backgroundColor).toBe(expected.panel);
  expect(group.card.borderWidths).toEqual(["0px", "0px", "0px", "0px"]);
  expect(group.card.borderRadius).toBe("0px");
  expect(group.card.outlineWidth).toBe("0px");
  expect(group.card.boxShadow).toBe("none");
  expect(group.card.bounds.left).toBeGreaterThanOrEqual(-1);
  expect(group.card.bounds.right).toBeLessThanOrEqual(width + 1);
  expect(Number.parseFloat(group.heading.fontSize)).toBeGreaterThanOrEqual(12);
  expect(
    contrastRatio(
      group.heading.color,
      theme === "light" ? "rgb(250, 253, 247)" : "rgb(20, 18, 13)",
    ),
  ).toBeGreaterThanOrEqual(4.5);
  for (const row of group.rows) {
    expect(row.text.length).toBeGreaterThan(0);
    expect(contrastRatio(row.foreground, expected.panel)).toBeGreaterThanOrEqual(4.5);
    expect(row.borderTopWidth).toBe(row.index === 0 ? "0px" : "1px");
    if (row.index > 0) expect(row.borderTopColor).toBe(expected.hairline);
  }
}

test("Appearance grouping remains readable and neutral across theme, width, and grayscale", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const testSourcePath =
    "packages/app/e2e/browser/software-factory-settings-appearance-grouping.local.spec.ts";
  const testSourceBytes = await readFile(path.join(hostRoot, testSourcePath));
  const evidence = {
    schemaVersion: 1,
    surface: "Settings > Appearance",
    scope: "Immediate SettingsSection card shells only; nested Code preview is excluded",
    contrastBasis: "Unfiltered computed CSS colors; grayscale capture is visual only",
    source: {
      host: await sourceState(hostRoot),
      plugin: await sourceState(pluginRoot),
      test: {
        path: testSourcePath,
        sha256: createHash("sha256").update(testSourceBytes).digest("hex"),
      },
    },
    runtime: {
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      daemonPort: Number(process.env.E2E_DAEMON_PORT),
      metroPort: Number(process.env.E2E_METRO_PORT),
    },
    cells: [] as Array<Record<string, unknown>>,
    failure: null as string | null,
    diagnosticFailure: null as string | null,
  };
  let primaryFailure: unknown = null;
  try {
    expect(evidence.source.host.branch).toBe("main");
    expect(evidence.source.plugin.branch).toBe("main");
    expect(evidence.source.host.revision).toBe(evidence.source.host.originMain);
    expect(evidence.source.plugin.revision).toBe(evidence.source.plugin.originMain);
    const hostChanges = evidence.source.host.status ? evidence.source.host.status.split("\n") : [];
    if (hostChanges.length > 0) expect(hostChanges).toEqual(EXPECTED_PRECOMMIT_HOST_STATUS);
    expect(evidence.source.plugin.status).toBe("");
    expect(
      createHash("sha256")
        .update(await readFile(path.join(hostRoot, testSourcePath)))
        .digest("hex"),
    ).toBe(evidence.source.test.sha256);
    expect(evidence.runtime.daemonPort).toBeGreaterThan(0);
    expect(evidence.runtime.daemonPort).not.toBe(6767);
    expect(evidence.runtime.daemonHome).not.toBeNull();
    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.emulateMedia({ colorScheme: cell.theme });
      await page.goto("/settings");
      await page.evaluate(
        ({ key, theme, highText }) => {
          localStorage.setItem(
            key,
            JSON.stringify({ theme, ...(highText ? { uiBaseFontSize: 21 } : {}) }),
          );
        },
        { key: SETTINGS_KEY, theme: cell.theme, highText: cell.highText },
      );
      await page.reload();
      await expect(page.getByTestId("settings-sidebar")).toBeVisible();
      await openSettingsSection(page, "appearance");
      await expect(page.getByText("Code colors", { exact: true })).toBeAttached();
      if (cell.grayscale) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
      }
      const groupAudits = [];
      for (const group of GROUPS) groupAudits.push(await auditGroup(page, group.name, group.rows));
      expect(groupAudits.map((group) => group.name)).toEqual(["Theme", "Chat", "Fonts", "Code"]);
      const sectionTops = groupAudits.map((group) => group.sectionTop);
      for (let index = 1; index < sectionTops.length; index += 1) {
        expect(sectionTops[index]).toBeGreaterThan(sectionTops[index - 1]);
      }
      for (const group of groupAudits) assertGroupContract(group, cell.theme, cell.width);
      expect(groupAudits[3].rows[2].text).toContain("Code colors");
      const overflow = await page.evaluate(() => ({
        viewportWidth: document.documentElement.clientWidth,
        documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        grayscaleFilter: getComputedStyle(document.documentElement).filter,
      }));
      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1);
      expect(overflow.grayscaleFilter).toBe(cell.grayscale ? "grayscale(1)" : "none");
      const topColorBudget = await auditQuietFactoryColorBudget(page);
      expect(topColorBudget.lemon).toEqual([]);
      expect(topColorBudget.tangerine).toEqual([]);
      const top = await capture(page, testInfo, `${cell.name}-top.png`);
      const extraScreenshots = [];
      if (cell.highText) {
        const fontsHeading = page.getByText("Fonts", { exact: true }).first();
        await fontsHeading.scrollIntoViewIfNeeded();
        await expect(fontsHeading).toBeInViewport({ ratio: 0.95 });
        extraScreenshots.push(await capture(page, testInfo, `${cell.name}-fonts.png`));
      }
      const codeColors = page.getByText("Code colors", { exact: true }).first();
      await codeColors.scrollIntoViewIfNeeded();
      await expect(codeColors).toBeInViewport({ ratio: 0.95 });
      const bottom = await capture(page, testInfo, `${cell.name}-code.png`);
      const bottomColorBudget = await auditQuietFactoryColorBudget(page);
      expect(bottomColorBudget.lemon).toEqual([]);
      expect(bottomColorBudget.tangerine).toEqual([]);
      evidence.cells.push({
        cell,
        groups: groupAudits,
        overflow,
        colorBudget: { top: topColorBudget, bottom: bottomColorBudget },
        screenshots: [top, ...extraScreenshots, bottom],
        codeColorsVisible: true,
      });
    }
    expect(
      createHash("sha256")
        .update(await readFile(path.join(hostRoot, testSourcePath)))
        .digest("hex"),
    ).toBe(evidence.source.test.sha256);
  } catch (error) {
    primaryFailure = error;
    evidence.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
  let diagnosticFailure: unknown = null;
  const daemonHome = evidence.runtime.daemonHome;
  if (daemonHome) {
    try {
      await copyFile(path.join(daemonHome, "daemon.log"), testInfo.outputPath("daemon.log"));
    } catch (error) {
      diagnosticFailure = error;
      evidence.diagnosticFailure = `Unable to retain daemon log: ${String(error)}`;
    }
  }
  try {
    await writeFile(
      testInfo.outputPath("appearance-grouping-audit.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
  } catch (error) {
    diagnosticFailure ??= error;
    console.error(`Unable to retain Appearance audit: ${String(error)}`);
  }
  if (primaryFailure) throw primaryFailure;
  if (diagnosticFailure) throw diagnosticFailure;
});
