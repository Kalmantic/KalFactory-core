import { writeFile } from "node:fs/promises";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";

for (const cell of [
  { theme: "light", mutedStroke: "rgb(65, 68, 59)" },
  { theme: "dark", mutedStroke: "rgb(210, 205, 189)" },
] as const) {
  test(`project-row hover chevron follows muted foreground in ${cell.theme}`, async ({
    page,
  }, testInfo) => {
    const workspace = await seedWorkspace({ repoPrefix: `project-chevron-${cell.theme}-` });
    const projectRow = page.getByTestId(
      `sidebar-project-row-${projectEquivalenceViewKey(workspace.projectKey)}`,
    );
    const workspaceRow = page.getByTestId(
      `sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`,
    );

    try {
      await page.addInitScript((theme) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme }));
      }, cell.theme);
      await gotoAppShell(page);
      await expect(projectRow).toBeVisible({ timeout: 30_000 });
      await expect(workspaceRow).toBeVisible({ timeout: 30_000 });

      await projectRow.hover();
      const chevron = projectRow.locator("svg").first();
      await expect(chevron).toBeVisible();
      const expandedPath = await chevron.locator("path").first().getAttribute("d");
      expect(expandedPath).not.toBeNull();
      await expect
        .poll(() => chevron.evaluate((node) => getComputedStyle(node).stroke))
        .toBe(cell.mutedStroke);
      const expandedStroke = await chevron.evaluate((node) => getComputedStyle(node).stroke);
      await page.screenshot({ path: testInfo.outputPath(`${cell.theme}-expanded.png`) });

      await projectRow.click();
      await expect(workspaceRow).toHaveCount(0);
      await projectRow.hover();
      await expect(chevron).toBeVisible();
      await expect
        .poll(() => chevron.locator("path").first().getAttribute("d"))
        .not.toBe(expandedPath);
      await expect
        .poll(() => chevron.evaluate((node) => getComputedStyle(node).stroke))
        .toBe(cell.mutedStroke);
      const collapsedStroke = await chevron.evaluate((node) => getComputedStyle(node).stroke);
      await page.screenshot({ path: testInfo.outputPath(`${cell.theme}-collapsed.png`) });

      await projectRow.click();
      await expect(workspaceRow).toBeVisible();
      await writeFile(
        testInfo.outputPath(`${cell.theme}-project-chevron.json`),
        JSON.stringify({
          theme: cell.theme,
          mutedStroke: cell.mutedStroke,
          expandedStroke,
          collapsedStroke,
          expandedPath,
        }),
      );
    } finally {
      await workspace.cleanup();
    }
  });
}
