import { writeFile } from "node:fs/promises";
import { expect, test } from "../support/fixtures";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";

const FILES = ["README.md", "main.py", "App.vue", "Main.kt", "data.json", "Main.ml"];
const THEME_COLORS = {
  light: "#41443b",
  dark: "#d2cdbd",
} as const;

function asRgb(hex: string): string {
  const parts = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  return `rgb(${parts.join(", ")})`;
}

function assertNeutralPaint(
  file: string,
  theme: "light" | "dark",
  width: number,
  painted: { paints: string[]; implicitPathFill: string | null },
): void {
  expect(painted.paints, `${theme}/${width}/${file} must have neutral paint`).not.toEqual([]);
  expect(painted.paints).toEqual(painted.paints.map(() => THEME_COLORS[theme]));
  if (file === "Main.ml") {
    expect(painted.implicitPathFill).toBe(asRgb(THEME_COLORS[theme]));
  }
}

test("file icons remain neutral and legible in light/dark wide/compact explorer rows", async ({
  page,
}, testInfo) => {
  const workspace = await seedWorkspace({
    repoPrefix: "neutral-file-icons-",
    repo: {
      files: FILES.filter((file) => file !== "README.md").map((file) => ({
        path: file,
        content: `fixture ${file}\n`,
      })),
    },
  });
  const paintAudit: Array<{
    theme: "light" | "dark";
    width: number;
    file: string;
    paints: string[];
    implicitPathFill: string | null;
  }> = [];

  try {
    await page.addInitScript(() => {
      if (!localStorage.getItem("@openkals:app-settings")) {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
      }
    });

    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width: 1280, height: 900 });
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      await gotoWorkspace(page, workspace.workspaceId);
      await openFileExplorer(page);

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 390) {
          await page.getByText("Files", { exact: true }).filter({ visible: true }).first().click();
        }

        const tree = page.getByTestId("file-explorer-tree-scroll");
        for (const file of FILES) {
          const row = tree.getByTestId(/^file-explorer-row-\d+$/).filter({ hasText: file });
          await expect(row).toBeVisible();
          const painted = await row
            .locator("svg")
            .first()
            .evaluate((svg) => {
              const paints: string[] = [];
              for (const element of [svg, ...svg.querySelectorAll("*")]) {
                for (const attribute of ["fill", "stroke", "stop-color"]) {
                  const paint = element.getAttribute(attribute);
                  if (paint?.startsWith("#")) paints.push(paint.toLowerCase());
                }
              }
              const implicitPath = svg.querySelector("path:not([fill])");
              return {
                paints,
                implicitPathFill: implicitPath ? getComputedStyle(implicitPath).fill : null,
              };
            });
          assertNeutralPaint(file, theme, width, painted);
          paintAudit.push({ theme, width, file, ...painted });
        }

        const treeBounds = await tree.boundingBox();
        expect(treeBounds).not.toBeNull();
        expect(treeBounds!.width).toBeGreaterThan(160);
        const colorBudget = await auditQuietFactoryColorBudget(page);
        expect(colorBudget.lemon).toEqual([]);
        expect(colorBudget.tangerine).toEqual([]);
        await page.screenshot({
          path: testInfo.outputPath(`file-icons-${theme}-${width}.png`),
          fullPage: true,
        });
      }
    }
    await writeFile(
      testInfo.outputPath("file-icon-paint-audit.json"),
      JSON.stringify(paintAudit, null, 2),
    );
  } finally {
    await workspace.cleanup();
  }
});
