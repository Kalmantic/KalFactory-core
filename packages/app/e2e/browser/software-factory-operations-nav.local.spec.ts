import { access, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const screenshot = testInfo.outputPath(name);
  await page.screenshot({ path: screenshot });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
}

test("Factory operations sidebar keeps pins visible and other projects collapsed", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(20_000);
  const daemonPort = Number(process.env.E2E_DAEMON_PORT);
  expect(daemonPort).toBeGreaterThan(0);
  expect(daemonPort).not.toBe(6767);

  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const pinned = await seedWorkspace({
    repoPrefix: "factory-ops-pinned-",
    repo: { originUrl: "https://github.com/openkals-e2e/pinned-fixture.git" },
  });
  const other = await seedWorkspace({
    repoPrefix: "factory-ops-other-",
    repo: { originUrl: "https://github.com/openkals-e2e/other-fixture.git" },
  });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const audit = {
    boundary: "isolated daemon, public Factory RPC, rendered Chrome, no provider run",
    daemonPort,
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    sidebarCoverage: null as string | null,
    impactCoverage: null as string | null,
    stationLensRevision: null as number | null,
    highTextFontPx: null as number | null,
    completed: false,
    failure: null as string | null,
  };

  try {
    await pinned.client.setWorkspacePinned(pinned.workspaceId, true);
    const seededWorkspaces = await client.fetchWorkspaces();
    expect(seededWorkspaces.entries.map((entry) => entry.id)).toContain(pinned.workspaceId);
    expect(seededWorkspaces.entries.map((entry) => entry.id)).toContain(other.workspaceId);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const sidebarRpc = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.sidebar.summary",
      {},
    )) as { schemaVersion?: number; coverage?: string; rows?: unknown[] };
    expect(sidebarRpc.schemaVersion).toBe(1);
    expect(Array.isArray(sidebarRpc.rows)).toBe(true);
    audit.sidebarCoverage = sidebarRpc.coverage ?? null;
    const impactRpc = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.impact.get",
      {},
    )) as {
      schemaVersion?: number;
      current: {
        coverage: string;
        savedFactories: number;
        occupyingSlots: number;
        needsAttention: number;
        providerWaits: number;
      };
      reviews: {
        coverage: string;
        eligibleRuns: number;
        acceptedGates: number;
        reportedRuns: number;
      };
    };
    expect(impactRpc.schemaVersion).toBe(1);
    expect(impactRpc.current.coverage).toBe("complete");
    expect(impactRpc.reviews.coverage).toBe("complete");
    expect(impactRpc.reviews.eligibleRuns).toBe(0);
    audit.impactCoverage = impactRpc.current.coverage;
    const templatesRpc = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as {
      ok?: boolean;
      templates?: {
        template?: {
          id?: string;
          revision?: number;
          stations?: { id?: string; instructions?: string }[];
        };
      }[];
    };
    expect(templatesRpc.ok).toBe(true);
    const applicationTemplate = templatesRpc.templates?.find(
      (entry) => entry.template?.id === "software-application.v1",
    )?.template;
    expect(applicationTemplate?.revision).toBe(3);
    expect(
      applicationTemplate?.stations?.find((station) => station.id === "discovery")?.instructions,
    ).toContain("Jason Cohen's Simple, Lovable, Complete (SLC)");
    audit.stationLensRevision = applicationTemplate?.revision ?? null;

    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    try {
      await expect(
        page.getByTestId(
          `sidebar-workspace-row-${process.env.E2E_SERVER_ID}:${pinned.workspaceId}`,
        ),
      ).toBeVisible({ timeout: 30_000 });
    } catch (error) {
      const hostState = await page.evaluate((serverId) => {
        const runtime = Reflect.get(globalThis, "__openkalsHostRuntimeStore");
        const snapshot = runtime?.getSnapshot(serverId);
        return snapshot
          ? {
              connectionStatus: snapshot.connectionStatus,
              connectionEpoch: snapshot.connectionEpoch,
              lastError: snapshot.lastError,
            }
          : null;
      }, process.env.E2E_SERVER_ID);
      await testInfo.attach("host-runtime-on-failure", {
        body: JSON.stringify(hostState),
        contentType: "application/json",
      });
      throw error;
    }
    await expect(page.getByTestId("factory-sidebar-section")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("sidebar-pinned-section")).toBeVisible();
    const otherProjects = page.getByTestId("sidebar-other-projects-toggle");
    await expect(otherProjects).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText(other.projectDisplayName, { exact: true })).toHaveCount(0);
    await expect(page.getByText("−77% wait")).toHaveCount(0);
    await capture(page, testInfo, "factory-operations-sidebar-wide-light.png");

    await otherProjects.click();
    await expect(otherProjects).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText(other.projectDisplayName, { exact: true })).toBeVisible();
    await otherProjects.focus();
    await expect(otherProjects).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(otherProjects).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(otherProjects).toHaveAttribute("aria-expanded", "true");

    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await expect(page.getByTestId("factory-sidebar-section")).toBeVisible();
    await expect(page.getByTestId("sidebar-other-projects-toggle")).toBeInViewport();
    await capture(page, testInfo, "factory-operations-sidebar-compact-dark.png");

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    // The compact menu trigger can move underneath the retained pointer on resize.
    await page.mouse.move(900, 700);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sidebar-new-menu-backdrop")).toBeHidden();
    await page.getByTestId("factory-sidebar-filter-attention").click();
    await expect(page.getByTestId("factory-attention")).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByTestId("factory-attention").getByText("Needs your attention", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("factory-attention-empty")).toBeVisible();
    await expect(page.getByText("Restart all stuck")).toHaveCount(0);
    await capture(page, testInfo, "factory-attention-wide-light.png");

    await page.getByTestId("sidebar-factory-impact").click();
    const impact = page.getByTestId("factory-impact");
    await expect(impact).toBeVisible({ timeout: 30_000 });
    for (const audience of ["developer", "cto", "ceo", "sources"]) {
      await expect(page.getByTestId(`factory-impact-audience-${audience}`)).toHaveAttribute(
        "role",
        "tab",
      );
    }
    await expect(page.getByTestId("factory-impact-audience-developer")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("factory-impact-observed-kpis")).toBeVisible();
    await expect(page.getByTestId("factory-impact-metric-needs_attention")).toBeVisible();
    await expect(page.getByTestId("factory-impact-value-needs_attention")).toHaveText(
      String(impactRpc.current.needsAttention),
    );
    await expect(page.getByTestId("factory-impact-value-provider_waits")).toHaveText(
      String(impactRpc.current.providerWaits),
    );
    await expect(page.getByTestId("factory-impact-metric-provider_waits")).toContainText(
      "Current snapshot",
    );
    await expect(page.getByTestId("factory-impact-review-empty")).toBeVisible();
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(page.getByTestId("factory-impact-tab-before")).toHaveCount(0);
    await expect(page.getByTestId("factory-impact-tab-with")).toHaveCount(0);
    await expect(page.getByTestId("factory-impact-tab-compare")).toHaveCount(0);
    await expect(page.getByTestId("factory-impact-view-sample")).toHaveCount(0);
    await expect(page.getByTestId("factory-impact-sample-kpis")).toHaveCount(0);
    await expect(impact.getByText(/SAMPLE DATA|−77% wait|4\.6 engineers|9d saved/)).toHaveCount(0);
    await capture(page, testInfo, "factory-impact-developer-wide-light.png");

    await page.getByTestId("factory-impact-audience-cto").click();
    await expect(page.getByTestId("factory-impact-audience-cto")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("factory-impact-metric-occupied_slots")).toBeVisible();
    await expect(page.getByTestId("factory-impact-value-occupied_slots")).toHaveText(
      String(impactRpc.current.occupyingSlots),
    );
    await expect(page.getByTestId("factory-impact-value-accepted_gates")).toHaveText(
      "No reports yet",
    );
    await expect(page.getByTestId("factory-impact-metric-accepted_gates")).toContainText(
      "30-day run-start window",
    );
    await expect(page.getByTestId("factory-impact-review-empty")).toBeVisible();
    await capture(page, testInfo, "factory-impact-cto-wide-light.png");

    const ceoTab = page.getByTestId("factory-impact-audience-ceo");
    await ceoTab.focus();
    await expect(ceoTab).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(ceoTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("factory-impact-metric-saved_factories")).toBeVisible();
    await expect(page.getByTestId("factory-impact-value-saved_factories")).toHaveText(
      String(impactRpc.current.savedFactories),
    );
    await expect(page.getByTestId("factory-impact-value-reported_runs")).toHaveText(
      "No reports yet",
    );
    await expect(page.getByTestId("factory-impact-metric-reported_runs")).toContainText(
      "30-day run-start window",
    );
    await expect(page.getByTestId("factory-impact-review-empty")).toBeVisible();
    await capture(page, testInfo, "factory-impact-ceo-wide-light.png");

    await page.getByTestId("factory-impact-audience-sources").click();
    const sources = page.getByTestId("factory-impact-sources");
    await expect(sources).toBeVisible();
    await expect(page.getByTestId("factory-impact-source-factory_inventory")).toContainText(
      "Observed",
    );
    await expect(page.getByTestId("factory-impact-source-factory_reviews")).toContainText(
      "Observed",
    );
    await expect(page.getByTestId("factory-impact-observed-at")).toContainText(
      /\d{4}-\d{2}-\d{2}T/,
    );
    await expect(page.getByTestId("factory-impact-review-window")).toContainText(
      "runs started in the last 30 days",
    );
    await expect(page.getByTestId("factory-impact-exclusions")).toContainText("0 older run(s)");
    for (const sourceId of ["token_ledger", "github_history", "evals_learning", "organization"]) {
      await expect(page.getByTestId(`factory-impact-source-${sourceId}`)).toContainText(
        "Not collected",
      );
    }
    await expect(page.getByTestId("factory-impact-source-billing")).toContainText("Not connected");
    await expect(page.getByTestId("factory-impact-source-github_history")).toContainText(
      "not a GitHub authentication check",
    );
    await expect(page.getByRole("button", { name: /^Connect/ })).toHaveCount(0);
    await expect(page.getByTestId("factory-impact-observed-kpis")).toHaveCount(0);
    await capture(page, testInfo, "factory-impact-sources-wide-light.png");

    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-pr").click();
    const launcher = page.getByTestId("factory-pr-launcher").filter({ visible: true });
    await expect(launcher).toBeVisible({ timeout: 30_000 });
    await expect(launcher.getByTestId("pr-pinned-projects")).toContainText(
      pinned.projectDisplayName,
    );
    await expect(launcher.getByTestId("pr-recent-projects-disclosure")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(
      launcher.getByRole("button", { name: `Open ${other.projectDisplayName}` }),
    ).toHaveCount(0);
    await capture(page, testInfo, "factory-new-pr-pinned-wide-light.png");
    await launcher.getByTestId("pr-recent-projects-disclosure").click();
    await expect(
      launcher.getByRole("button", { name: `Open ${other.projectDisplayName}` }),
    ).toBeVisible();

    await page.evaluate(() => {
      const key = "@openkals:app-settings";
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...settings, theme: "dark", uiBaseFontSize: 21 }));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await expect(page.getByTestId("factory-sidebar-section")).toBeVisible({ timeout: 30_000 });
    const attentionLabel = page
      .getByTestId("factory-sidebar-filter-attention")
      .getByText("Needs my attention", { exact: true });
    audit.highTextFontPx = await attentionLabel.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).fontSize),
    );
    expect(audit.highTextFontPx).toBeGreaterThan(14);
    await capture(page, testInfo, "factory-operations-sidebar-compact-dark-high-text.png");
    await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
    await capture(
      page,
      testInfo,
      "factory-operations-sidebar-compact-dark-high-text-grayscale.png",
    );
    await page.getByTestId("sidebar-factory-impact").click();
    await expect(page.getByTestId("sidebar-close")).toBeHidden({ timeout: 10_000 });
    await expect(page.getByTestId("factory-impact-observed-kpis")).toBeVisible();
    const attentionCard = page.getByTestId("factory-impact-metric-needs_attention");
    await attentionCard.scrollIntoViewIfNeeded();
    await expect(attentionCard).toBeInViewport();
    const impactDocumentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(impactDocumentWidth).toBeLessThanOrEqual(390);
    await capture(page, testInfo, "factory-impact-developer-compact-dark-high-text-grayscale.png");
    for (const audience of ["cto", "ceo"]) {
      const tab = page.getByTestId(`factory-impact-audience-${audience}`);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("factory-impact-review-empty")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      await capture(
        page,
        testInfo,
        `factory-impact-${audience}-compact-dark-high-text-grayscale.png`,
      );
    }
    await page.getByTestId("factory-impact-audience-sources").click();
    await expect(page.getByTestId("factory-impact-sources")).toBeVisible();
    await expect(page.getByTestId("factory-impact-source-token_ledger")).toContainText(
      "Not collected",
    );
    await expect(page.getByTestId("factory-impact-source-evals_learning")).toContainText(
      "not an eval registry",
    );
    await expect(page.getByTestId("factory-impact-source-organization")).toContainText(
      "same selected host",
    );
    await expect(page.getByRole("button", { name: /^Connect/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await capture(page, testInfo, "factory-impact-sources-compact-dark-high-text-grayscale.png");
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await other.cleanup().catch(() => undefined);
    await pinned.cleanup().catch(() => undefined);
    if (audit.daemonHome) {
      await copyFile(
        path.join(audit.daemonHome, "daemon.log"),
        testInfo.outputPath("isolated-daemon.log"),
      ).catch(() => undefined);
    }
    await writeFile(
      testInfo.outputPath("factory-operations-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
