import { rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openChangesPanel, waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";

for (const cell of [
  { mode: "light", width: 1280, height: 900, stroke: "rgb(65, 68, 59)" },
  { mode: "dark", width: 1280, height: 900, stroke: "rgb(210, 205, 189)" },
  { mode: "light", width: 390, height: 844, stroke: "rgb(65, 68, 59)" },
  { mode: "dark", width: 390, height: 844, stroke: "rgb(210, 205, 189)" },
] as const) {
  test(`GitLab forge icons stay neutral in ${cell.mode} at ${cell.width}px`, async ({
    page,
  }, testInfo) => {
    const seeded = await seedWorkspace({
      repoPrefix: "forge-action-neutral-",
      repo: {
        withRemote: true,
        originUrl: "https://gitlab.com/acme/action-neutral.git",
        branches: ["feature"],
      },
    });

    try {
      // The fixture's local bare remote has supplied tracking refs. Remove its
      // disposable nested directory so it cannot appear as checkout changes.
      await rm(path.join(seeded.repoPath, "remote.git"), { recursive: true });
      execFileSync("git", ["checkout", "feature"], { cwd: seeded.repoPath, stdio: "ignore" });
      const refreshed = await seeded.client.checkoutRefresh(seeded.repoPath);
      expect(refreshed.success).toBe(true);

      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ colorScheme: cell.mode });
      await page.goto(buildHostWorkspaceRoute(getServerId(), seeded.workspaceId));
      await waitForWorkspaceTabsVisible(page);
      await openChangesPanel(page);
      if (cell.width < 600) {
        await page.setViewportSize({ width: cell.width, height: cell.height });
      }

      const caret = page.getByTestId("changes-primary-cta-caret").filter({ visible: true }).first();
      await expect(caret).toBeVisible();
      await caret.click();
      const menu = page.getByTestId("changes-primary-cta-menu").filter({ visible: true }).first();
      await expect(menu).toBeVisible();
      const action = menu.getByTestId("changes-menu-pr");
      await expect(action).toBeVisible();
      await expect(action).toContainText("Create MR");
      await expect
        .poll(() =>
          menu.evaluate((element) => {
            let running = 0;
            for (const animation of element.getAnimations({ subtree: true })) {
              if (animation.playState === "running") running += 1;
            }
            return running;
          }),
        )
        .toBe(0);

      const actionIcon = action.locator("svg").first();
      const caretIcon = caret.locator("svg").first();
      await expect(actionIcon).toBeVisible();
      const actionStroke = await actionIcon.evaluate((element) => getComputedStyle(element).stroke);
      const neutralStroke = await caretIcon.evaluate((element) => getComputedStyle(element).stroke);
      expect(actionStroke).toBe(cell.stroke);
      expect(neutralStroke).toBe(cell.stroke);
      const brandFills = await page.evaluate(() => {
        const targets = {
          lemon: "rgb(245, 197, 24)",
          tangerine: "rgb(255, 90, 31)",
        };
        const visibleFills = Array.from(document.querySelectorAll<HTMLElement>("body *"))
          .filter((element) => {
            const bounds = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return (
              bounds.width >= 12 &&
              bounds.height >= 12 &&
              bounds.right > 0 &&
              bounds.bottom > 0 &&
              bounds.left < window.innerWidth &&
              bounds.top < window.innerHeight &&
              style.visibility === "visible" &&
              style.opacity !== "0"
            );
          })
          .map((element) => getComputedStyle(element).backgroundColor);
        return {
          lemon: visibleFills.filter((color) => color === targets.lemon).length,
          tangerine: visibleFills.filter((color) => color === targets.tangerine).length,
        };
      });
      expect(brandFills.lemon).toBeLessThanOrEqual(1);
      expect(brandFills.tangerine).toBeLessThanOrEqual(1);
      const actionLabel = await action.textContent();

      const screenshot = testInfo.outputPath(`gitlab-action-${cell.mode}-${cell.width}.png`);
      await page.screenshot({ path: screenshot });
      let openTargetAudit: { label: string | null; url: string | null } | null = null;
      if (cell.width >= 600) {
        const openTarget = page.getByTestId("workspace-open-in-editor-primary").first();
        await expect(openTarget).toBeVisible();
        await expect(openTarget).toHaveAttribute("aria-label", "Open workspace in GitLab");
        const actionPaths = await actionIcon
          .locator("path")
          .evaluateAll((paths) => paths.map((element) => element.getAttribute("d")));
        const openTargetPaths = await openTarget
          .locator("svg path")
          .evaluateAll((paths) => paths.map((element) => element.getAttribute("d")));
        expect(openTargetPaths).toEqual(actionPaths);

        await page.keyboard.press("Escape");
        await page.evaluate(() => {
          window.open = (url) => {
            document.body.dataset.forgeOpenUrl = String(url);
            return null;
          };
        });
        await openTarget.click();
        const expectedUrl = "https://gitlab.com/acme/action-neutral/-/tree/feature";
        await expect(page.locator("body")).toHaveAttribute("data-forge-open-url", expectedUrl);
        openTargetAudit = {
          label: await openTarget.getAttribute("aria-label"),
          url: await page.locator("body").getAttribute("data-forge-open-url"),
        };
      }
      await writeFile(
        testInfo.outputPath("forge-action-audit.json"),
        JSON.stringify(
          {
            mode: cell.mode,
            width: cell.width,
            actionStroke,
            neutralStroke,
            actionLabel,
            openTarget: openTargetAudit,
            brandFills,
            screenshot,
          },
          null,
          2,
        ),
      );
    } finally {
      await seeded.cleanup();
    }
  });
}
