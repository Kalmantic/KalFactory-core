import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  openPrPane,
  expectPrPaneTitle,
  expectPrPaneState,
  expectPrPaneCheckSummary,
  expectPrPaneActivityCount,
} from "../support/helpers/pr-pane";
import { gotoWorkspace } from "../support/helpers/launcher";
import {
  hasGithubAuth,
  createTempGithubRepo,
  type GhRepoFixture,
} from "../support/helpers/github-fixtures";
import {
  connectWorkspaceSetupClient,
  openProjectViaDaemon,
  type WorkspaceSetupDaemonClient,
} from "../support/helpers/workspace-setup";

const GITHUB_AUTH = hasGithubAuth();

const CHECK_STATUS_COLORS = {
  light: {
    failure: "rgb(157, 67, 59)",
    pending: "rgb(123, 93, 57)",
    success: "rgb(62, 112, 74)",
  },
  dark: {
    failure: "rgb(216, 132, 123)",
    pending: "rgb(192, 150, 100)",
    success: "rgb(108, 177, 123)",
  },
} as const;

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Invalid color: ${color}`);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const high = Math.max(luminance(foreground), luminance(background));
  const low = Math.min(luminance(foreground), luminance(background));
  return (high + 0.05) / (low + 0.05);
}

async function readRingStrokes(page: Page): Promise<string[]> {
  return page
    .getByTestId("pr-pane-checks")
    .locator("svg")
    .first()
    .locator("circle")
    .evaluateAll((circles) => circles.map((circle) => getComputedStyle(circle).stroke));
}

test.describe("PR pane", () => {
  test.describe.configure({ retries: 1 });

  let seedClient: WorkspaceSetupDaemonClient;
  let repoFixture: GhRepoFixture;
  const workspaceByTitle = new Map<string, string>();

  test.beforeAll(async () => {
    if (!GITHUB_AUTH) return;

    seedClient = await connectWorkspaceSetupClient();

    repoFixture = await createTempGithubRepo({
      category: "pr-pane",
      prs: [
        { title: "Review selected start ref", state: "open" },
        { title: "Merged feature branch", state: "merged" },
        { title: "Closed without merge", state: "closed" },
        { title: "Work in progress", state: "draft" },
        {
          title: "PR with mixed checks",
          state: "open",
          checks: [
            { context: "build-1", state: "success" },
            { context: "build-2", state: "success" },
            { context: "deploy", state: "failure" },
            { context: "security", state: "pending" },
          ],
        },
        { title: "PR with reviews", state: "open", commentCount: 3 },
        { title: "PR with no checks", state: "open" },
      ],
    });

    for (const pr of repoFixture.prs) {
      const workspace = await openProjectViaDaemon(seedClient, pr.localPath);
      workspaceByTitle.set(pr.title, workspace.id);
    }
  });

  test.afterAll(async () => {
    await repoFixture?.cleanup().catch(() => undefined);
    await seedClient?.close().catch(() => undefined);
  });

  test.beforeEach(async () => {
    test.skip(!GITHUB_AUTH, "Requires GitHub authentication (gh auth login)");
    test.setTimeout(60_000);
  });

  test("renders an open PR with title, state, and repo line", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Review selected start ref")!);
    await openPrPane(page);

    await expectPrPaneTitle(page, "Review selected start ref");
    await expectPrPaneState(page, "open");
  });

  test("renders merged state label and icon", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Merged feature branch")!);
    await openPrPane(page);

    await expectPrPaneState(page, "merged");
    await expectPrPaneTitle(page, "Merged feature branch");
  });

  test("renders closed state label and icon", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Closed without merge")!);
    await openPrPane(page);

    await expectPrPaneState(page, "closed");
    await expectPrPaneTitle(page, "Closed without merge");
  });

  test("renders draft state label and icon", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Work in progress")!);
    await openPrPane(page);

    await expectPrPaneState(page, "draft");
    await expectPrPaneTitle(page, "Work in progress");
  });

  test("renders mixed CI check status marks and counts across appearance and width", async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    await page.addInitScript(() => {
      if (!localStorage.getItem("@openkals:app-settings")) {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
      }
    });

    for (const [index, cell] of (
      [
        { theme: "light", width: 1280, height: 800 },
        { theme: "light", width: 390, height: 844 },
        { theme: "dark", width: 1280, height: 800 },
        { theme: "dark", width: 390, height: 844 },
      ] as const
    ).entries()) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      if (cell.theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      await gotoWorkspace(page, workspaceByTitle.get("PR with mixed checks")!);
      if (index === 0) {
        await openPrPane(page);
      }

      await expectPrPaneTitle(page, "PR with mixed checks");
      await expectPrPaneCheckSummary(page, { passed: 2, failed: 1, pending: 1 });
      const checks = page.getByTestId("pr-pane-checks");
      const expected = CHECK_STATUS_COLORS[cell.theme];
      const ring = checks.locator("svg").first();
      await expect(ring.locator("circle")).toHaveCount(4);
      const ringStrokes = await readRingStrokes(page);
      expect(ringStrokes.slice(1), `${cell.theme}/${cell.width} ring order and colors`).toEqual([
        expected.failure,
        expected.pending,
        expected.success,
      ]);

      const glyphShapes: string[] = [];
      for (const { name, testId, status } of [
        { name: "deploy", testId: "pr-pane-check-failed", status: "failure" },
        { name: "security", testId: "pr-pane-check-pending", status: "pending" },
        { name: "build-1", testId: "pr-pane-check-passed", status: "success" },
      ] as const) {
        const row = checks.getByTestId("pr-pane-check-row").filter({ hasText: name });
        await expect(row).toHaveCount(1);
        await expect(row.locator("svg").first()).toHaveCSS("stroke", expected[status]);
        glyphShapes.push(
          await row
            .locator("svg")
            .first()
            .evaluate((svg) => svg.innerHTML),
        );
        await expect(checks.getByTestId(testId)).toHaveCSS("color", expected[status]);
        const actualBackground = await row.evaluate((element) => {
          let ancestor: Element | null = element;
          while (ancestor) {
            const color = getComputedStyle(ancestor).backgroundColor;
            if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
            ancestor = ancestor.parentElement;
          }
          throw new Error("CI check row has no painted background");
        });
        expect(
          contrastRatio(expected[status], actualBackground),
          `${cell.theme}/${cell.width}/${status} mark contrast`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        new Set(glyphShapes).size,
        `${cell.theme}/${cell.width} CI glyphs remain distinct`,
      ).toBe(3);
      await expect(
        checks.getByRole("button", { name: /Some checks were not successful/ }),
      ).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`pr-ci-${cell.theme}-${cell.width}.png`) });
      const grayscale = await page.addStyleTag({
        content: "html { filter: grayscale(1) !important; }",
      });
      await page.screenshot({
        path: testInfo.outputPath(`pr-ci-${cell.theme}-${cell.width}-grayscale.png`),
      });
      await grayscale.evaluate((style) => style.parentNode?.removeChild(style));
    }
  });

  test("renders activity rows with correct count", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("PR with reviews")!);
    await openPrPane(page);

    await expectPrPaneActivityCount(page, 3);
  });

  test("renders gracefully with zero checks", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("PR with no checks")!);
    await openPrPane(page);

    await expectPrPaneCheckSummary(page, { passed: 0, failed: 0, pending: 0 });
    await expectPrPaneTitle(page, "PR with no checks");
  });
});
