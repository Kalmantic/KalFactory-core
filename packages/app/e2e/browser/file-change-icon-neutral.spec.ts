import { unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient } from "../support/helpers/seed-client";
import { createTempGitRepo } from "../support/helpers/workspace";
import { openChangesPanel, waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";

// These acceptance colors stay in the browser harness; importing the React Native theme
// into Playwright's Node process crosses the runtime boundary before test discovery.
const COLORS = {
  light: {
    muted: "rgb(65, 68, 59)",
    surface: "#FAFDF7",
    addition: "#3e704a",
    deletion: "#9d433b",
  },
  dark: {
    muted: "rgb(210, 205, 189)",
    surface: "#14120D",
    addition: "#6cb17b",
    deletion: "#d8847b",
  },
} as const;

const CELLS = [
  { mode: "light", layout: "wide", width: 1400 },
  { mode: "dark", layout: "wide", width: 1400 },
  { mode: "light", layout: "compact", width: 390 },
  { mode: "dark", layout: "compact", width: 390 },
] as const;

type ChangeName = "New" | "Deleted" | "Modified";

async function observeGlyph(row: Locator, name: ChangeName) {
  const icon = row.getByRole("img", { name, exact: true });
  await expect(icon).toBeVisible();
  return icon.evaluate((element) => ({
    name: element.getAttribute("aria-label"),
    stroke: getComputedStyle(element).stroke,
    width: element.getBoundingClientRect().width,
    height: element.getBoundingClientRect().height,
  }));
}

function documentFile(page: Page, name: string): Locator {
  return page.getByTestId(/^diff-file-\d+$/).filter({ hasText: name });
}

function treeFile(page: Page, name: string): Locator {
  return page
    .getByTestId("changes-tree-rail-tree")
    .getByTestId(/^diff-tree-file-\d+$/)
    .filter({ hasText: name });
}

async function readDiffCanvasPixels(
  page: Page,
  colors: { surface: string; addition: string; deletion: string },
): Promise<{ addition: number; deletion: number }> {
  const canvas = page.getByTestId("git-diff-canvas").filter({ visible: true }).first();
  await expect(canvas).toBeVisible();
  return canvas.evaluate((element, palette) => {
    const canvasElement = element as HTMLCanvasElement;
    const context = canvasElement.getContext("2d");
    if (!context) throw new Error("Diff canvas has no 2D context");
    const pixels = context.getImageData(0, 0, canvasElement.width, canvasElement.height).data;
    const surface = parseHex(palette.surface);
    return {
      addition: countNear(pixels, blend(parseHex(palette.addition), surface, 0.15)),
      deletion: countNear(pixels, blend(parseHex(palette.deletion), surface, 0.1)),
    };

    function parseHex(hex: string): [number, number, number] {
      return [
        Number.parseInt(hex.slice(1, 3), 16),
        Number.parseInt(hex.slice(3, 5), 16),
        Number.parseInt(hex.slice(5, 7), 16),
      ];
    }

    function blend(
      foreground: [number, number, number],
      background: [number, number, number],
      alpha: number,
    ): [number, number, number] {
      return [
        Math.round(foreground[0] * alpha + background[0] * (1 - alpha)),
        Math.round(foreground[1] * alpha + background[1] * (1 - alpha)),
        Math.round(foreground[2] * alpha + background[2] * (1 - alpha)),
      ];
    }

    function countNear(data: Uint8ClampedArray, target: [number, number, number]): number {
      let count = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        if (
          Math.abs(data[offset] - target[0]) <= 2 &&
          Math.abs(data[offset + 1] - target[1]) <= 2 &&
          Math.abs(data[offset + 2] - target[2]) <= 2 &&
          data[offset + 3] === 255
        ) {
          count += 1;
        }
      }
      return count;
    }
  }, colors);
}

async function retainEvidence(testInfo: TestInfo, page: Page, name: string, data: unknown) {
  const observationPath = testInfo.outputPath(`${name}.json`);
  const screenshotPath = testInfo.outputPath(`${name}.png`);
  await writeFile(observationPath, `${JSON.stringify(data, null, 2)}\n`);
  await page.screenshot({ path: screenshotPath });
  await testInfo.attach(`${name}-observation`, {
    path: observationPath,
    contentType: "application/json",
  });
  await testInfo.attach(`${name}-screenshot`, {
    path: screenshotPath,
    contentType: "image/png",
  });
}

test.describe("File change glyph color containment", () => {
  test.describe.configure({ timeout: 90_000 });

  for (const cell of CELLS) {
    test(`${cell.layout} ${cell.mode} keeps change glyph chrome neutral and diff pixels semantic`, async ({
      page,
    }, testInfo) => {
      const repo = await createTempGitRepo("file-change-glyph-", {
        files: [
          { path: "src/modified.ts", content: 'export const value = "before";\n' },
          { path: "src/deleted.ts", content: "export const removed = true;\n" },
        ],
      });
      const client = await connectSeedClient();
      let projectId: string | null = null;
      try {
        await writeFile(path.join(repo.path, "src/modified.ts"), 'export const value = "after";\n');
        await writeFile(path.join(repo.path, "src/new.ts"), "export const added = true;\n");
        await unlink(path.join(repo.path, "src/deleted.ts"));
        const created = await client.createWorkspace({
          source: { kind: "directory", path: repo.path },
        });
        if (!created.workspace) throw new Error(created.error ?? "Failed to create Git workspace");
        projectId = created.workspace.projectId;

        await page.emulateMedia({ colorScheme: cell.mode });
        await page.addInitScript((mode) => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: mode }));
        }, cell.mode);
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.goto(buildHostWorkspaceRoute(getServerId(), created.workspace.id));
        await waitForWorkspaceTabsVisible(page);
        await openChangesPanel(page);
        if (cell.layout === "compact") {
          await page.setViewportSize({ width: cell.width, height: 900 });
        }

        const document = {
          New: await observeGlyph(documentFile(page, "new.ts"), "New"),
          Deleted: await observeGlyph(documentFile(page, "deleted.ts"), "Deleted"),
        };
        const tree: Partial<Record<ChangeName, Awaited<ReturnType<typeof observeGlyph>>>> = {};
        if (cell.layout === "wide") {
          const toggle = page.getByTestId("changes-toggle-tree");
          await expect(toggle).toBeVisible();
          await toggle.click();
          tree.New = await observeGlyph(treeFile(page, "new.ts"), "New");
          tree.Deleted = await observeGlyph(treeFile(page, "deleted.ts"), "Deleted");
          tree.Modified = await observeGlyph(treeFile(page, "modified.ts"), "Modified");
        } else {
          await expect(page.getByTestId("changes-toggle-tree")).toHaveCount(0);
          await expect(page.getByTestId(/^diff-tree-file-\d+$/)).toHaveCount(0);
        }

        const pixels = await readDiffCanvasPixels(page, COLORS[cell.mode]);
        await retainEvidence(testInfo, page, `${cell.layout}-${cell.mode}-file-change-glyphs`, {
          cell,
          document,
          tree,
          pixels,
        });

        for (const glyph of [...Object.values(document), ...Object.values(tree)]) {
          expect(glyph.name).toMatch(/^(New|Deleted|Modified)$/);
          expect(glyph.stroke).toBe(COLORS[cell.mode].muted);
          expect(glyph.width).toBe(14);
          expect(glyph.height).toBe(14);
        }
        expect(pixels.addition).toBeGreaterThan(1_000);
        expect(pixels.deletion).toBeGreaterThan(1_000);
      } finally {
        if (projectId) await client.removeProject(projectId).catch(() => undefined);
        await client.close().catch(() => undefined);
        await repo.cleanup().catch(() => undefined);
      }
    });
  }
});
