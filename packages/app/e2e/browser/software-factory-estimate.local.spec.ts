import { access, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  FACTORY_PLUGIN_ID,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const screenshot = testInfo.outputPath(name);
  await page.screenshot({ path: screenshot });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
}

async function verifyRenderedEstimate(
  page: Page,
  testInfo: TestInfo,
  workspaceId: string,
  firstStationId: string,
  artifactPrefix: string,
) {
  await gotoAppShell(page);
  await openWorkspaceFactoryFloor(page, workspaceId);
  await page.getByRole("tab", { name: "Agent Squad", exact: true }).click();
  const overall = page.getByTestId("factory-overall-estimate");
  await expect(overall).toContainText(/estimated work remaining/);
  const stationEstimate = page.getByTestId(`factory-station-estimate-${firstStationId}`);
  await expect(stationEstimate).toContainText(/estimated work remaining/);
  await overall.getByRole("button", { name: "About overall estimate" }).click();
  await expect(page.getByTestId("factory-overall-estimate-explanation")).toContainText(
    "not a promised finish time",
  );
  await page.setViewportSize({ width: 1280, height: 1100 });
  await overall.scrollIntoViewIfNeeded();
  await capture(page, testInfo, `${artifactPrefix}-estimate-wide-light.png`);
  await stationEstimate.scrollIntoViewIfNeeded();
  await expect(stationEstimate).toBeInViewport();
  await capture(page, testInfo, `${artifactPrefix}-station-estimate-wide-light.png`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(overall).toBeVisible();
  const info = overall.getByRole("button", { name: "About overall estimate" });
  if ((await info.getAttribute("aria-expanded")) !== "true") await info.click();
  await expect(page.getByTestId("factory-overall-estimate-explanation")).toBeVisible();
  await overall.evaluate((element) => element.scrollIntoView({ block: "start" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await capture(page, testInfo, `${artifactPrefix}-estimate-compact-dark.png`);
}

async function cleanupFixture(
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>,
  workspace: Awaited<ReturnType<typeof seedWorkspace>>,
  previousPluginsEnabled: boolean,
  audit: { daemonHome: string | null; completed: boolean; cleanupErrors: string[] },
  testInfo: TestInfo,
) {
  const cleanupStep = async (label: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      audit.cleanupErrors.push(`${label}: ${String(error)}`);
    }
  };
  await cleanupStep("remove plugin", () => client.removePlugin(FACTORY_PLUGIN_ID));
  await cleanupStep("restore plugin switch", () =>
    client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled }),
  );
  await cleanupStep("close client", () => client.close());
  await cleanupStep("remove fixture", () => workspace.cleanup());
  if (audit.daemonHome) {
    await copyFile(
      path.join(audit.daemonHome, "daemon.log"),
      testInfo.outputPath("isolated-daemon.log"),
    ).catch((error) => audit.cleanupErrors.push(`copy daemon log: ${String(error)}`));
  }
  if (audit.cleanupErrors.length > 0) audit.completed = false;
  await writeFile(
    testInfo.outputPath("factory-estimate-audit.json"),
    `${JSON.stringify(audit, null, 2)}\n`,
  );
}

test("a planned PR shows its public rough estimate and accessible explanation", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const port = Number(process.env.E2E_DAEMON_PORT);
  expect(port).toBeGreaterThan(0);
  expect(port).not.toBe(6767);
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const workspace = await seedWorkspace({ repoPrefix: "factory-estimate-pr-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const audit = {
    boundary: "isolated daemon, public PR Factory RPC, rendered Chrome, no provider run",
    daemonPort: port,
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    snapshot: null as null | {
      factoryId: string;
      mode: string;
      basis: string;
      overallMinutes: number | null;
      stationCount: number;
    },
    completed: false,
    cleanupErrors: [] as string[],
    failure: null as string | null,
  };
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const listed = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as {
      ok: boolean;
      templates: { template: { id: string } }[];
    };
    expect(listed.ok).toBe(true);
    const template = listed.templates.find(
      (entry) => entry.template.id === "maintenance.v1",
    )?.template;
    expect(template).toBeDefined();
    const prepared = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.prepare", {
      targetCwd: workspace.repoPath,
      template,
    })) as {
      ok: boolean;
      message: string | null;
      cwd: string | null;
      workspaceId: string | null;
    };
    expect(prepared.ok, prepared.message ?? undefined).toBe(true);
    expect(prepared.cwd).toBe(workspace.repoPath);
    expect(prepared.workspaceId).toBeTruthy();
    const started = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: prepared.cwd,
      workspaceId: prepared.workspaceId,
      goal: "Make one bounded maintenance change and verify it.",
      packId: "pull-request.v1",
      defaultMakerProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
    })) as {
      ok: boolean;
      message: string | null;
      snapshot: {
        factoryId: string;
        mode: string;
        workEstimate?: {
          overallMinutes: number | null;
          stations: { id: string; remainingMinutes: number | null }[];
          basis: string;
        };
        watch: { tasks: { id: string; role: string }[] };
      } | null;
    };
    expect(started.ok, started.message ?? undefined).toBe(true);
    const snapshot = started.snapshot;
    expect(snapshot?.mode).toBe("pull_request");
    expect(snapshot?.workEstimate?.overallMinutes).toBeGreaterThan(0);
    expect(snapshot?.workEstimate?.stations.map((station) => station.id)).toEqual(
      snapshot?.watch.tasks.filter((task) => task.role !== "governor").map((task) => task.id),
    );
    audit.snapshot = {
      factoryId: snapshot!.factoryId,
      mode: snapshot!.mode,
      basis: snapshot!.workEstimate!.basis,
      overallMinutes: snapshot!.workEstimate!.overallMinutes,
      stationCount: snapshot!.workEstimate!.stations.length,
    };

    const firstStationId = snapshot?.workEstimate?.stations[0]?.id;
    expect(firstStationId).toBeTruthy();
    await verifyRenderedEstimate(
      page,
      testInfo,
      prepared.workspaceId!,
      firstStationId!,
      "factory-pr",
    );
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    await cleanupFixture(
      client,
      workspace,
      previousConfig.config.pluginsEnabled ?? false,
      audit,
      testInfo,
    );
  }
  expect(audit.cleanupErrors).toEqual([]);
});

test("a planned greenfield Factory shows its public rough estimate", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const port = Number(process.env.E2E_DAEMON_PORT);
  expect(port).toBeGreaterThan(0);
  expect(port).not.toBe(6767);
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const workspace = await seedWorkspace({ repoPrefix: "factory-estimate-greenfield-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const audit = {
    boundary: "isolated daemon, public greenfield Factory RPC, rendered Chrome, no provider run",
    daemonPort: port,
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    snapshot: null as null | {
      factoryId: string;
      mode: string;
      basis: string;
      overallMinutes: number | null;
      stationCount: number;
    },
    completed: false,
    cleanupErrors: [] as string[],
    failure: null as string | null,
  };
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const started = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: "Build a small accessible status page and verify it.",
      packId: "software-application.v1",
      defaultMakerProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
    })) as {
      ok: boolean;
      message: string | null;
      snapshot: {
        factoryId: string;
        mode: string;
        workEstimate?: {
          overallMinutes: number | null;
          stations: { id: string; remainingMinutes: number | null }[];
          basis: string;
        };
        watch: { tasks: { id: string; role: string }[] };
      } | null;
    };
    expect(started.ok, started.message ?? undefined).toBe(true);
    const snapshot = started.snapshot;
    expect(snapshot?.mode).toBe("greenfield_product");
    expect(snapshot?.workEstimate?.overallMinutes).toBeGreaterThan(0);
    expect(snapshot?.workEstimate?.stations.map((station) => station.id)).toEqual(
      snapshot?.watch.tasks.filter((task) => task.role !== "governor").map((task) => task.id),
    );
    audit.snapshot = {
      factoryId: snapshot!.factoryId,
      mode: snapshot!.mode,
      basis: snapshot!.workEstimate!.basis,
      overallMinutes: snapshot!.workEstimate!.overallMinutes,
      stationCount: snapshot!.workEstimate!.stations.length,
    };
    const firstStationId = snapshot?.workEstimate?.stations[0]?.id;
    expect(firstStationId).toBeTruthy();
    await verifyRenderedEstimate(
      page,
      testInfo,
      workspace.workspaceId,
      firstStationId!,
      "factory-greenfield",
    );
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    await cleanupFixture(
      client,
      workspace,
      previousConfig.config.pluginsEnabled ?? false,
      audit,
      testInfo,
    );
  }
  expect(audit.cleanupErrors).toEqual([]);
});
