import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { openSettingsSection } from "../support/helpers/settings";

const SETTINGS_KEY = "@openkals:app-settings";
const PREVIEW_LABEL = "Live preview of the syntax theme and code font";
const ADDED_TINT = "rgba(46, 160, 67, 0.15)";
const REMOVED_TINT = "rgba(248, 81, 73, 0.1)";
const ROW_BACKGROUND = {
  context: "rgba(0, 0, 0, 0)",
  add: ADDED_TINT,
  remove: REMOVED_TINT,
} as const;
const EXPECTED_THEME = {
  light: {
    card: "rgb(241, 244, 235)",
    addMarker: "rgb(21, 128, 61)",
    removeMarker: "rgb(185, 28, 28)",
  },
  dark: {
    card: "rgb(42, 37, 25)",
    addMarker: "rgb(74, 222, 128)",
    removeMarker: "rgb(239, 68, 68)",
  },
} as const;
const ROWS = [
  { key: "c-0", type: "context", marker: "  " },
  { key: "r-1", type: "remove", marker: "- " },
  { key: "a-1", type: "add", marker: "+ " },
  { key: "c-2", type: "context", marker: "  " },
  { key: "r-3", type: "remove", marker: "- " },
  { key: "a-3", type: "add", marker: "+ " },
  { key: "c-4", type: "context", marker: "  " },
] as const;
const CELLS = [
  { name: "light-wide", theme: "light", width: 1280, height: 900, grayscale: false },
  { name: "light-wide-gray", theme: "light", width: 1280, height: 900, grayscale: true },
  { name: "light-compact", theme: "light", width: 390, height: 844, grayscale: false },
  { name: "light-compact-gray", theme: "light", width: 390, height: 844, grayscale: true },
  { name: "dark-wide", theme: "dark", width: 1280, height: 900, grayscale: false },
  { name: "dark-wide-gray", theme: "dark", width: 1280, height: 900, grayscale: true },
  { name: "dark-compact", theme: "dark", width: 390, height: 844, grayscale: false },
  { name: "dark-compact-gray", theme: "dark", width: 390, height: 844, grayscale: true },
] as const;

function revision(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function sha256(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function inspectPreview(page: Parameters<typeof openSettingsSection>[0]) {
  const preview = page.getByRole("img", { name: PREVIEW_LABEL, exact: true });
  await expect(preview).toBeVisible();
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeInViewport();
  return preview.evaluate((element) => {
    const card = element as HTMLElement;
    const cardRect = card.getBoundingClientRect();
    const rows = [...card.children].map((child) => {
      const row = child as HTMLElement;
      const rect = row.getBoundingClientRect();
      const markerText = row.textContent?.slice(0, 2) ?? "";
      const marker = [...row.querySelectorAll<HTMLElement>("span")].find(
        (candidate) => candidate.textContent === markerText,
      );
      return {
        testId: row.getAttribute("data-testid"),
        boundary: row.getAttribute("data-functional-color-boundary"),
        surface: row.getAttribute("data-functional-color-surface"),
        background: getComputedStyle(row).backgroundColor,
        markerText,
        markerColor: marker ? getComputedStyle(marker).color : null,
        text: row.textContent,
        rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
        scrollWidth: row.scrollWidth,
        clientWidth: row.clientWidth,
      };
    });
    const ancestors: Array<{
      background: string;
      boundary: string | null;
      surface: string | null;
    }> = [];
    let ancestor = card.parentElement;
    while (ancestor && ancestor !== document.body) {
      ancestors.push({
        background: getComputedStyle(ancestor).backgroundColor,
        boundary: ancestor.getAttribute("data-functional-color-boundary"),
        surface: ancestor.getAttribute("data-functional-color-surface"),
      });
      ancestor = ancestor.parentElement;
    }
    return {
      card: {
        background: getComputedStyle(card).backgroundColor,
        boundary: card.getAttribute("data-functional-color-boundary"),
        surface: card.getAttribute("data-functional-color-surface"),
        rect: { x: cardRect.x, y: cardRect.y, right: cardRect.right, bottom: cardRect.bottom },
        scrollWidth: card.scrollWidth,
        clientWidth: card.clientWidth,
      },
      rows,
      ancestors,
      viewport: {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
        scrollWidth: document.documentElement.scrollWidth,
        filter: getComputedStyle(document.documentElement).filter,
      },
    };
  });
}

// One isolated daemon owns the Settings matrix and retained evidence.
// eslint-disable-next-line complexity
test("Appearance preview confines diff tint and marker color to changed snippet rows", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const hostRoot = path.resolve(__dirname, "../../../..");
  const previewSource = path.join(
    hostRoot,
    "packages/app/src/screens/settings/appearance/appearance-preview.tsx",
  );
  const guardSource = path.join(
    hostRoot,
    "packages/app/src/screens/settings/appearance/appearance-preview-color-boundary.test.ts",
  );
  const themeSource = path.join(hostRoot, "packages/app/src/styles/theme.ts");
  const audit = {
    completed: false,
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    source: {
      hostRevision: revision(hostRoot),
      previewSha256: await sha256(previewSource),
      themeSha256: await sha256(themeSource),
      guardSha256: await sha256(guardSource),
      specSha256: await sha256(__filename),
    },
    cells: [] as Array<Record<string, unknown>>,
    daemonLog: null as string | null,
    failure: null as string | null,
  };
  let failure: unknown = null;
  try {
    expect(audit.daemonPort).not.toBe(6767);
    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.goto("/settings");
      await page.evaluate(
        ({ key, theme }) => {
          const prior = JSON.parse(localStorage.getItem(key) ?? "{}");
          localStorage.setItem(key, JSON.stringify({ ...prior, theme }));
        },
        { key: SETTINGS_KEY, theme: cell.theme },
      );
      await page.reload();
      await expect(page.getByTestId("settings-sidebar")).toBeVisible();
      await openSettingsSection(page, "appearance");
      if (cell.grayscale) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
      }
      const preview = await inspectPreview(page);
      const budget = await auditQuietFactoryColorBudget(page);
      const screenshotPath = testInfo.outputPath(`${cell.name}.png`);
      const bytes = await page.screenshot({ path: screenshotPath });
      audit.cells.push({
        ...cell,
        preview,
        lemonCount: budget.lemon.length,
        tangerineCount: budget.tangerine.length,
        screenshotPath,
        screenshotBytes: bytes.length,
        screenshotSha256: createHash("sha256").update(bytes).digest("hex"),
      });
      expect(preview.rows).toHaveLength(ROWS.length);
      for (const [index, expected] of ROWS.entries()) {
        const row = preview.rows[index];
        expect(row?.testId).toBe(`appearance-preview-row-${expected.key}`);
        expect(row?.boundary).toBe(expected.type === "context" ? null : "true");
        expect(row?.surface).toBe(expected.type === "context" ? null : "diff");
        expect(row?.markerText).toBe(expected.marker);
        expect(row?.background).toBe(ROW_BACKGROUND[expected.type]);
        if (expected.type !== "context") {
          expect(row?.markerColor).toBe(
            expected.type === "add"
              ? EXPECTED_THEME[cell.theme].addMarker
              : EXPECTED_THEME[cell.theme].removeMarker,
          );
        }
        expect(row?.rect.x).toBeGreaterThanOrEqual(preview.card.rect.x - 1);
        expect(row?.rect.right).toBeLessThanOrEqual(preview.card.rect.right + 1);
      }
      expect(preview.card.boundary).toBeNull();
      expect(preview.card.surface).toBeNull();
      expect(
        preview.ancestors.every((item) => item.boundary === null && item.surface === null),
      ).toBe(true);
      expect(
        preview.ancestors.every(
          (item) => item.background !== ADDED_TINT && item.background !== REMOVED_TINT,
        ),
      ).toBe(true);
      expect(preview.card.background).toBe(EXPECTED_THEME[cell.theme].card);
      expect(preview.viewport.scrollWidth).toBeLessThanOrEqual(preview.viewport.width + 1);
      expect(preview.card.rect.x).toBeGreaterThanOrEqual(0);
      expect(preview.card.rect.right).toBeLessThanOrEqual(preview.viewport.width + 1);
      expect(preview.viewport.filter).toBe(cell.grayscale ? "grayscale(1)" : "none");
      expect(budget.lemon.length).toBeLessThanOrEqual(1);
      expect(budget.tangerine.length).toBeLessThanOrEqual(1);
    }
    audit.completed = true;
  } catch (error) {
    failure = error;
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  } finally {
    if (audit.daemonHome) {
      try {
        const target = testInfo.outputPath("daemon.log");
        await copyFile(path.join(audit.daemonHome, "daemon.log"), target);
        audit.daemonLog = target;
      } catch (error) {
        audit.failure ??= `daemon log copy: ${String(error)}`;
      }
    }
    await writeFile(
      testInfo.outputPath("appearance-diff-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
  if (failure) throw failure;
  expect(audit.failure).toBeNull();
});
