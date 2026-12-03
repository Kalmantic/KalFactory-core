import { access } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";

test("Your impact renders selected-host facts and missing sources using common fonts", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const port = Number(process.env.E2E_DAEMON_PORT);
  expect(port).toBeGreaterThan(0);
  expect(port).not.toBe(6767);
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const workspace = await seedWorkspace({ repoPrefix: "impact-sources-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const config = await client.getDaemonConfig();
  const blockedProduction: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "6767") blockedProduction.push(request.url());
  });
  await page.addInitScript(() => {
    const key = "@openkals:app-settings";
    if (localStorage.getItem("@openkals:impact-font-test")) return;
    const current = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(
      key,
      JSON.stringify({
        ...current,
        theme: "light",
        uiFontFamily: "Arial",
        monoFontFamily: "Courier New",
        uiBaseFontSize: 14,
      }),
    );
    localStorage.setItem("@openkals:impact-font-test", "1");
  });
  let bodyFailure: unknown;
  let bodyFailed = false;
  const cleanupErrors: unknown[] = [];
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const facts = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.impact.get", {})) as {
      schemaVersion: number;
      current: { coverage: string; savedFactories: number; delivered: number };
      reviews: { coverage: string; eligibleRuns: number };
      window: { days: number; basis: string };
    };
    expect(facts).toMatchObject({
      schemaVersion: 1,
      current: { coverage: "complete", savedFactories: 0, delivered: 0 },
      reviews: { coverage: "complete", eligibleRuns: 0 },
      window: { days: 30, basis: "run_started" },
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoAppShell(page);
    await page.getByTestId("sidebar-factory-impact").click();
    const impact = page.getByTestId("factory-impact");
    await expect(impact).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("factory-impact-review-empty")).toBeVisible();
    await expect(impact.getByText("Source needed", { exact: true }).first()).toBeVisible();
    await expect(impact.getByText(/162 M|6\.3|1\.84 B|3\.0× observed/)).toHaveCount(0);
    await expect(impact.getByRole("progressbar")).toHaveCount(0);
    const title = page.getByTestId("factory-impact-title");
    expect(await title.evaluate((element) => getComputedStyle(element).fontFamily)).toContain(
      "Arial",
    );
    expect(
      await impact
        .getByText("Developer", { exact: true })
        .evaluate((element) => getComputedStyle(element).fontFamily),
    ).toContain("Arial");
    expect(
      await impact
        .getByText(/Factory attention and review activity on the selected host/)
        .evaluate((element) => getComputedStyle(element).fontFamily),
    ).toContain("Arial");
    expect(
      await page
        .getByTestId("factory-impact-value-needs_attention")
        .evaluate((element) => getComputedStyle(element).fontFamily),
    ).toContain("Courier New");
    await page.getByTestId("factory-impact-refresh").click();
    await expect(page.getByTestId("factory-impact-refresh")).toBeEnabled();
    await expect(page.getByTestId("factory-impact-value-needs_attention")).toHaveText("0");
    await page.screenshot({ path: testInfo.outputPath("impact-developer-wide-light.png") });
    for (const perspective of ["cto", "ceo"] as const) {
      await page.getByTestId(`factory-impact-audience-${perspective}`).click();
      await expect(impact).toContainText(/selected host|current host/i);
      await expect(impact.getByRole("progressbar")).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`impact-${perspective}-wide-light.png`) });
    }
    await page.getByTestId("factory-impact-manage-sources").click();
    await expect(page.getByTestId("factory-impact-sources")).toBeVisible();
    await expect(impact).toContainText("30");
    await expect(impact).toContainText(/run.start/i);
    await expect(impact).toContainText(/token|usage/i);
    await expect(impact).toContainText(/GitHub/);
    await expect(impact).toContainText(/identity|organization/i);
    await expect(impact.getByRole("button", { name: /^Connect/ })).toHaveCount(0);
    await expect(impact).toContainText(/excluded|exclusions/i);
    await page.screenshot({ path: testInfo.outputPath("impact-sources-wide-light.png") });
    await page.evaluate(() => {
      const key = "@openkals:app-settings";
      const current = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme: "dark", uiFontFamily: "Verdana", uiBaseFontSize: 21 }),
      );
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await page.getByTestId("sidebar-factory-impact").click();
    await expect(impact).toBeVisible({ timeout: 30_000 });
    for (const perspective of ["developer", "cto", "ceo", "sources"] as const) {
      await page.getByTestId(`factory-impact-audience-${perspective}`).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      const family = await title.evaluate((element) => getComputedStyle(element).fontFamily);
      expect(family).toContain("Verdana");
      expect(family).not.toContain("Georgia");
      expect(
        await impact
          .getByText(perspective === "sources" ? "Sources" : "Developer", { exact: true })
          .first()
          .evaluate((element) => getComputedStyle(element).fontFamily),
      ).toContain("Verdana");
      await page.screenshot({
        path: testInfo.outputPath(`impact-${perspective}-compact-dark-large-font.png`),
      });
    }
    await page.getByTestId("factory-impact-audience-developer").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("factory-impact-audience-developer")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(blockedProduction).toEqual([]);
  } catch (error) {
    bodyFailure = error;
    bodyFailed = true;
  } finally {
    for (const operation of [
      () => client.removePlugin(FACTORY_PLUGIN_ID),
      () => client.patchDaemonConfig({ pluginsEnabled: config.config.pluginsEnabled ?? false }),
      () => client.close(),
      () => workspace.cleanup(),
    ]) {
      try {
        await operation();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }
  if (cleanupErrors.length > 0)
    throw new AggregateError(
      bodyFailed ? [bodyFailure, ...cleanupErrors] : cleanupErrors,
      "Impact test cleanup failed",
    );
  if (bodyFailed) throw bodyFailure;
});
