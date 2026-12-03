import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

const SETTINGS_KEY = "@openkals:app-settings";
const ROWS = ["Agent launch", "Factory planning", "Station override"] as const;
const CELLS = [
  { name: "wide-light", theme: "light", width: 1280, height: 900, fontSize: 14, grayscale: false },
  { name: "wide-dark", theme: "dark", width: 1280, height: 900, fontSize: 14, grayscale: false },
  {
    name: "compact-light",
    theme: "light",
    width: 390,
    height: 844,
    fontSize: 14,
    grayscale: false,
  },
  { name: "compact-dark", theme: "dark", width: 390, height: 844, fontSize: 14, grayscale: false },
  {
    name: "compact-dark-high-text-grayscale",
    theme: "dark",
    width: 390,
    height: 844,
    fontSize: 21,
    grayscale: true,
  },
] as const;
const COLORS = {
  light: { panel: "rgb(241, 244, 235)", hairline: "rgb(222, 227, 213)" },
  dark: { panel: "rgb(42, 37, 25)", hairline: "rgb(58, 54, 40)" },
} as const;

function source(root: string) {
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  return { revision: run("rev-parse", "HEAD"), status: run("status", "--short") };
}

async function observeGroup(page: Page) {
  const heading = page.getByText("Provider defaults", { exact: true }).filter({ visible: true });
  await expect(heading).toBeVisible();
  await expect(
    page.getByText("Applies only on this host. A workflow requirement still wins."),
  ).toBeVisible();
  for (const label of ROWS) await expect(page.locator(`[aria-label="${label}"]`)).toBeVisible();
  return heading.evaluate((element) => {
    const section = element.parentElement?.parentElement;
    const content = section?.children[1];
    const hint = content?.children[0] as HTMLElement | undefined;
    const card = content?.children[1] as HTMLElement | undefined;
    if (!section || !content || !hint || !card)
      throw new Error("Missing Provider defaults section");
    const cardStyle = getComputedStyle(card);
    const cardBounds = card.getBoundingClientRect();
    return {
      contentChildCount: content.children.length,
      hintText: hint.textContent?.trim(),
      hintInsideCard: card.contains(hint),
      card: {
        background: cardStyle.backgroundColor,
        radius: cardStyle.borderRadius,
        shadow: cardStyle.boxShadow,
        left: cardBounds.left,
        right: cardBounds.right,
      },
      rows: [...card.children].map((child) => {
        const row = child as HTMLElement;
        const style = getComputedStyle(row);
        const bounds = row.getBoundingClientRect();
        const button = row.querySelector<HTMLElement>("[aria-label]");
        const buttonBounds = button?.getBoundingClientRect();
        return {
          text: row.textContent?.replace(/\s+/g, " ").trim(),
          borderTopWidth: style.borderTopWidth,
          borderTopColor: style.borderTopColor,
          left: bounds.left,
          right: bounds.right,
          buttonLabel: button?.getAttribute("aria-label"),
          buttonClipped:
            !buttonBounds ||
            buttonBounds.left < cardBounds.left - 1 ||
            buttonBounds.right > cardBounds.right + 1,
        };
      }),
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      filter: getComputedStyle(document.documentElement).filter,
    };
  });
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: file, fullPage: true });
  return { file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

// One isolated browser flow owns the matrix, preference round-trip, evidence, and teardown.
// eslint-disable-next-line complexity
test("Factory Provider defaults form one neutral, accessible settings group", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const hostRoot = path.resolve(process.cwd(), "../..");
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const originalConfig = await client.getDaemonConfig();
  const daemonPort = Number(process.env.E2E_DAEMON_PORT);
  const daemonHome = process.env.E2E_OPENKALS_HOME;
  const record = {
    completed: false,
    failure: null as string | null,
    source: { host: source(hostRoot), plugin: source(pluginRoot) },
    runtime: { daemonPort, daemonHome, metroPort: Number(process.env.E2E_METRO_PORT) },
    cells: [] as Array<Record<string, unknown>>,
    providerRoundTrip: null as Record<string, unknown> | null,
    cleanup: {
      pluginRemoved: false,
      configRestored: false,
      clientClosed: false,
      daemonLog: null as string | null,
    },
  };
  let failure: unknown = null;
  try {
    expect(daemonPort).toBeGreaterThan(0);
    expect(daemonPort).not.toBe(6767);
    if (!daemonHome) throw new Error("E2E worker did not publish a disposable daemon home");
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const settings = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as {
      ok: boolean;
      liveProviders: Array<{ provider: string }>;
    };
    expect(settings.ok).toBe(true);
    const firstProvider = settings.liveProviders[0];
    if (!firstProvider) throw new Error("Public Factory provider catalog has no binding");
    const provider = firstProvider.provider;
    const route = buildSettingsHostSectionRoute(getServerId(), "factory");

    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.emulateMedia({ colorScheme: cell.theme });
      await page.goto(route);
      await page.evaluate(
        ({ key, theme, fontSize }) => {
          localStorage.setItem(key, JSON.stringify({ theme, uiBaseFontSize: fontSize }));
        },
        { key: SETTINGS_KEY, theme: cell.theme, fontSize: cell.fontSize },
      );
      await page.reload();
      await expect(page).toHaveURL(route);
      await page.getByText("Provider defaults", { exact: true }).scrollIntoViewIfNeeded();
      if (cell.grayscale) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
      }
      const observed = await observeGroup(page);
      const colors = COLORS[cell.theme];
      expect(observed.contentChildCount).toBe(2);
      expect(observed.hintText).toBe(
        "Applies only on this host. A workflow requirement still wins.",
      );
      expect(observed.hintInsideCard).toBe(false);
      expect(observed.card.background).toBe(colors.panel);
      expect(observed.card.radius).toBe("0px");
      expect(observed.card.shadow).toBe("none");
      expect(observed.rows).toHaveLength(3);
      for (const [index, row] of observed.rows.entries()) {
        expect(row.text).toContain(ROWS[index]);
        expect(row.buttonLabel).toBe(ROWS[index]);
        expect(row.borderTopWidth).toBe(index === 0 ? "0px" : "1px");
        if (index > 0) expect(row.borderTopColor).toBe(colors.hairline);
        expect(row.buttonClipped).toBe(false);
      }
      expect(observed.card.left).toBeGreaterThanOrEqual(-1);
      expect(observed.card.right).toBeLessThanOrEqual(cell.width + 1);
      expect(observed.documentWidth).toBeLessThanOrEqual(observed.viewportWidth + 1);
      expect(observed.filter).toBe(cell.grayscale ? "grayscale(1)" : "none");
      const colorBudget = await auditQuietFactoryColorBudget(page);
      expect(colorBudget.lemon).toEqual([]);
      expect(colorBudget.tangerine).toEqual([]);
      const image = await screenshot(page, testInfo, cell.name);
      record.cells.push({ cell, observed, colorBudget, image });
    }

    await page.evaluate(() => {
      document.documentElement.style.filter = "";
    });
    const agentChoice = page.locator('[aria-label="Agent launch"]');
    await agentChoice.click();
    await page.getByText(provider, { exact: true }).last().click();
    await expect(agentChoice).toContainText(provider);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("@openkals:host-provider-defaults")))
      .toContain(provider);
    await page.reload();
    await expect(page.locator('[aria-label="Agent launch"]')).toContainText(provider);
    await page.locator('[aria-label="Agent launch"]').click();
    await page.getByText("Auto", { exact: true }).last().click();
    await expect(page.locator('[aria-label="Agent launch"]')).toContainText("Auto");
    record.providerRoundTrip = { provider, selectedAfterReload: true, resetToAuto: true };
    record.completed = true;
  } catch (error) {
    failure = error;
    record.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  } finally {
    try {
      await client.removePlugin(FACTORY_PLUGIN_ID);
      record.cleanup.pluginRemoved = true;
    } catch (error) {
      record.failure ??= `Plugin cleanup: ${String(error)}`;
    }
    try {
      await client.patchDaemonConfig({
        pluginsEnabled: originalConfig.config.pluginsEnabled ?? false,
      });
      record.cleanup.configRestored = true;
    } catch (error) {
      record.failure ??= `Config cleanup: ${String(error)}`;
    }
    try {
      await client.close();
      record.cleanup.clientClosed = true;
    } catch (error) {
      record.failure ??= `Client cleanup: ${String(error)}`;
    }
    if (daemonHome) {
      try {
        const log = testInfo.outputPath("daemon.log");
        await copyFile(path.join(daemonHome, "daemon.log"), log);
        record.cleanup.daemonLog = log;
      } catch (error) {
        record.failure ??= `Daemon log: ${String(error)}`;
      }
    }
    await writeFile(
      testInfo.outputPath("provider-defaults-grouping-audit.json"),
      `${JSON.stringify(record, null, 2)}\n`,
    );
  }
  if (failure) throw failure;
  expect(record.failure).toBeNull();
});
