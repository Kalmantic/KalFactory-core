import { expect, test } from "../support/fixtures";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { buildSchedulesRoute } from "../../src/utils/host-routes";

interface ScheduleSeedClient {
  scheduleCreate(input: {
    prompt: string;
    name: string;
    cadence: { type: "cron"; expression: string };
    target: {
      type: "new-agent";
      config: { provider: "mock"; cwd: string; model: string; modeId: string; title: string };
    };
    runOnCreate: boolean;
  }): Promise<{ schedule: { id: string } | null; error: string | null }>;
  scheduleDelete(input: { id: string }): Promise<{ error: string | null }>;
}

async function seedSchedule(workspace: SeededWorkspace, name: string): Promise<string> {
  const result = await (workspace.client as unknown as ScheduleSeedClient).scheduleCreate({
    prompt: "Say hello from the scheduled agent.",
    name,
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "mock",
        cwd: workspace.repoPath,
        model: "ten-second-stream",
        modeId: "load-test",
        title: name,
      },
    },
    runOnCreate: false,
  });
  if (!result.schedule) throw new Error(result.error ?? "Failed to seed schedule");
  return result.schedule.id;
}

test("schedule body and kebab remain independent in light and dark, wide and compact", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const workspace = await seedWorkspace({ repoPrefix: "schedule-sibling-controls-" });
  const scheduleName = `Sibling controls ${Date.now()}`;
  let scheduleId: string | null = null;

  try {
    scheduleId = await seedSchedule(workspace, scheduleName);
    await page.goto(buildSchedulesRoute());

    for (const theme of ["light", "dark"] as const) {
      for (const formFactor of ["wide", "compact"] as const) {
        await page.setViewportSize(
          formFactor === "wide" ? { width: 1280, height: 900 } : { width: 390, height: 844 },
        );
        await page.evaluate((value) => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: value }));
        }, theme);
        await page.reload();

        const row = page.getByTestId(`schedule-row-${scheduleId}`);
        const kebab = page.getByTestId(`schedule-kebab-${scheduleId}`);
        const menuEdit = page.getByTestId(`schedule-menu-edit-${scheduleId}`);
        const menuSurface = page.locator('[data-menu-surface="true"]').filter({ has: menuEdit });
        const formSheet = page.getByTestId("schedule-form-sheet");
        await expect(row).toBeVisible({ timeout: 30_000 });
        await expect(kebab).toBeVisible();

        await kebab.click();
        await expect(menuEdit).toBeVisible();
        await expect(menuSurface).toHaveCSS("opacity", "1");
        const menuBox = await menuSurface.boundingBox();
        const viewport = page.viewportSize();
        if (!menuBox || !viewport) throw new Error("Schedule menu lacks screen geometry");
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.y).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width);
        expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(viewport.height);
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${formFactor}-menu.png`) });
        await expect(formSheet).toHaveCount(0);

        await page.keyboard.press("Escape");
        await expect(menuEdit).toHaveCount(0);
        await expect(formSheet).toHaveCount(0);

        await kebab.focus();
        await page.keyboard.press("Enter");
        await expect(menuEdit).toBeVisible();
        await expect(formSheet).toHaveCount(0);
        await page.mouse.click(4, 4);
        await expect(menuEdit).toHaveCount(0);
        await expect(formSheet).toHaveCount(0);

        const bodyBox = await row.boundingBox();
        const kebabBox = await kebab.boundingBox();
        expect(bodyBox).not.toBeNull();
        expect(kebabBox).not.toBeNull();
        if (!bodyBox || !kebabBox) throw new Error("Schedule controls lack geometry");
        expect(kebabBox.x).toBeGreaterThanOrEqual(bodyBox.x + bodyBox.width - 1);
        expect(kebabBox.y + kebabBox.height / 2).toBeGreaterThanOrEqual(bodyBox.y);
        expect(kebabBox.y + kebabBox.height / 2).toBeLessThanOrEqual(bodyBox.y + bodyBox.height);

        await kebab.click();
        await menuEdit.click();
        await expect(formSheet).toBeVisible();
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(formSheet).toHaveCount(0);

        await row.click();
        await expect(formSheet).toBeVisible();
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(formSheet).toHaveCount(0);

        await row.focus();
        await page.keyboard.press("Enter");
        await expect(formSheet).toBeVisible();
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(formSheet).toHaveCount(0);
      }
    }
  } finally {
    if (scheduleId) {
      await (workspace.client as unknown as ScheduleSeedClient)
        .scheduleDelete({ id: scheduleId })
        .catch(() => undefined);
    }
    await workspace.cleanup();
  }
});
