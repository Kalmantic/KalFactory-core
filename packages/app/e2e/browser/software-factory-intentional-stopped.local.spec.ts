import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  FACTORY_PLUGIN_ID,
  invokeFactoryRpc,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  snapshotFactory,
  type FactorySnapshot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";

const SETTINGS_KEY = "@openkals:app-settings";
const STATUS = "Factory stopped · Restart to continue";
// packages/app/src/styles/theme.ts quietFactory light/dark foreground tokens.
// The theme module imports React Native and cannot be loaded by Playwright's Node test runner.
const NEUTRAL_FOREGROUND = { light: "#14120D", dark: "#FAFDF7" } as const;
const ACTIONS = [
  ["factory-action-strip-retry", "Restart"],
  ["factory-action-strip-new_run", "Start a new run"],
  ["factory-action-strip-stop", "Leave stopped"],
  ["factory-action-diagnostics", "Run diagnostics"],
] as const;
const CELLS = [
  {
    name: "light-wide-normal",
    theme: "light",
    width: 1280,
    height: 900,
    fontSize: 14,
    grayscale: false,
  },
  {
    name: "light-wide-grayscale",
    theme: "light",
    width: 1280,
    height: 900,
    fontSize: 14,
    grayscale: true,
  },
  {
    name: "light-compact-normal",
    theme: "light",
    width: 390,
    height: 844,
    fontSize: 14,
    grayscale: false,
  },
  {
    name: "light-compact-grayscale",
    theme: "light",
    width: 390,
    height: 844,
    fontSize: 14,
    grayscale: true,
  },
  {
    name: "light-compact-high-text",
    theme: "light",
    width: 390,
    height: 844,
    fontSize: 21,
    grayscale: false,
  },
  {
    name: "dark-wide-normal",
    theme: "dark",
    width: 1280,
    height: 900,
    fontSize: 14,
    grayscale: false,
  },
  {
    name: "dark-wide-grayscale",
    theme: "dark",
    width: 1280,
    height: 900,
    fontSize: 14,
    grayscale: true,
  },
  {
    name: "dark-compact-normal",
    theme: "dark",
    width: 390,
    height: 844,
    fontSize: 14,
    grayscale: false,
  },
  {
    name: "dark-compact-grayscale",
    theme: "dark",
    width: 390,
    height: 844,
    fontSize: 14,
    grayscale: true,
  },
  {
    name: "dark-compact-high-text",
    theme: "dark",
    width: 390,
    height: 844,
    fontSize: 21,
    grayscale: false,
  },
] as const;

async function fileHash(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

function revision(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

function cssRgb(hex: string): string {
  const value = hex.replace("#", "");
  return `rgb(${Number.parseInt(value.slice(0, 2), 16)}, ${Number.parseInt(value.slice(2, 4), 16)}, ${Number.parseInt(value.slice(4, 6), 16)})`;
}

function publicState(snapshot: FactorySnapshot) {
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    status: snapshot.status,
    engineAttached: snapshot.engineAttached,
    pendingDecisionId: snapshot.pendingDecision?.id ?? null,
    tasks: snapshot.watch.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      status: task.status,
      agentId: task.agentId ?? null,
    })),
  };
}

async function publicAgentIds(
  client: Awaited<ReturnType<typeof seedWorkspace>>["client"],
): Promise<string[]> {
  return (await client.fetchAgents({ scope: "active" })).entries
    .map(({ agent }) => agent.id)
    .sort();
}

async function setTheme(page: Page, theme: "light" | "dark", fontSize: number) {
  await page.evaluate(
    ({ key, nextTheme, nextFontSize }) => {
      const raw = localStorage.getItem(key);
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme: nextTheme, uiBaseFontSize: nextFontSize }),
      );
    },
    { key: SETTINGS_KEY, nextTheme: theme, nextFontSize: fontSize },
  );
  await page.reload();
}

async function assertStoppedStrip(page: Page, theme: "light" | "dark") {
  const strip = page.getByTestId("factory-action-strip");
  await expect(strip).toHaveCount(1);
  await expect(strip.getByText(STATUS, { exact: true })).toBeVisible();
  for (const [id, label] of ACTIONS) {
    const button = strip.getByTestId(id);
    await expect(button).toHaveCount(1);
    await expect(button).toHaveAccessibleName(label);
    await expect(button).toBeEnabled();
  }
  await expect(strip.getByRole("button", { name: /^(Resume|Recover)/i })).toHaveCount(0);
  await expect(strip.getByText("Working", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run diagnostics", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^(Resume|Recover)/i })).toHaveCount(0);
  await expect(page.getByText("Working", { exact: true })).toHaveCount(0);
  const statusColor = await strip.getByText(STATUS, { exact: true }).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      background: style.backgroundColor,
      opacity: style.opacity,
      fontSize: style.fontSize,
    };
  });
  expect(statusColor.color).toBe(cssRgb(NEUTRAL_FOREGROUND[theme]));
  expect(statusColor.opacity).not.toBe("0");
  return statusColor;
}

async function captureCell(page: Page, testInfo: TestInfo, cell: (typeof CELLS)[number]) {
  await page.setViewportSize({ width: cell.width, height: cell.height });
  await setTheme(page, cell.theme, cell.fontSize);
  const strip = page.getByTestId("factory-action-strip");
  await expect(strip).toBeVisible({ timeout: 30_000 });
  const statusColor = await assertStoppedStrip(page, cell.theme);
  expect(statusColor.fontSize).toBe(`${cell.fontSize}px`);
  const styleTag = cell.grayscale
    ? await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" })
    : null;
  try {
    const budget = await auditQuietFactoryColorBudget(page);
    expect(budget.lemon.length).toBeLessThanOrEqual(1);
    expect(budget.tangerine).toHaveLength(0);
    const geometry = await page.evaluate(() => ({
      viewportWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      viewportHeight: document.documentElement.clientHeight,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewportWidth + 1);
    const actionLayout = await page.evaluate(() => {
      const diagnostics = document.querySelector<HTMLElement>(
        '[data-testid="factory-action-diagnostics"]',
      );
      const chipRow = diagnostics?.parentElement;
      const stripElement = document.querySelector<HTMLElement>(
        '[data-testid="factory-action-strip"]',
      );
      function measure(element: Element | null | undefined) {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          right: rect.right,
          bottom: rect.bottom,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          overflowX: style.overflowX,
          flexWrap: style.flexWrap,
          flexGrow: style.flexGrow,
          minWidth: style.minWidth,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
        };
      }
      return {
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        strip: measure(stripElement),
        chipRow: measure(chipRow),
        diagnostics: measure(diagnostics),
      };
    });
    const screenshotPath = testInfo.outputPath(`${cell.name}.png`);
    const bytes = await page.screenshot({ path: screenshotPath, fullPage: true });
    return {
      ...cell,
      statusColor,
      geometry,
      actionLayout,
      reachability: [] as Array<{ id: string; before: unknown; after: unknown }>,
      lemonCount: budget.lemon.length,
      tangerineCount: budget.tangerine.length,
      screenshotPath,
      screenshotBytes: bytes.length,
      screenshotSha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    await styleTag?.evaluate((element) => element.parentNode?.removeChild(element));
  }
}

async function assertReachability(page: Page, cell: Awaited<ReturnType<typeof captureCell>>) {
  const strip = page.getByTestId("factory-action-strip");
  const stripLayout = cell.actionLayout.strip;
  const chipRow = cell.actionLayout.chipRow;
  if (!stripLayout || !chipRow) throw new Error("Stopped strip or action row is missing");
  expect(stripLayout.scrollWidth).toBeLessThanOrEqual(stripLayout.clientWidth + 1);
  expect(chipRow.scrollWidth).toBeLessThanOrEqual(chipRow.clientWidth + 1);
  const innerLeft = stripLayout.x + Number.parseFloat(stripLayout.paddingLeft);
  const innerRight = stripLayout.right - Number.parseFloat(stripLayout.paddingRight);
  const status = strip.getByText(STATUS, { exact: true });
  await status.scrollIntoViewIfNeeded();
  await expect(status).toBeInViewport();
  for (const [id] of ACTIONS) {
    const action = strip.getByTestId(id);
    const before = await action.boundingBox();
    await action.scrollIntoViewIfNeeded();
    const after = await action.boundingBox();
    cell.reachability.push({ id, before, after });
    if (!after) throw new Error(`${id} has no rendered bounds`);
    expect(after.x).toBeGreaterThanOrEqual(innerLeft - 1);
    expect(after.x + after.width).toBeLessThanOrEqual(innerRight + 1);
    expect(after.x).toBeGreaterThanOrEqual(-1);
    expect(after.x + after.width).toBeLessThanOrEqual(cell.actionLayout.viewportWidth + 1);
    await expect(action).toBeInViewport();
  }
}

// One disposable daemon owns the public lifecycle, ten visual cells, and teardown.
// eslint-disable-next-line complexity
test("intentional archive exposes a neutral stopped Factory Floor without starting agents", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const hostRoot = path.resolve(__dirname, "../../../..");
  const pluginRoot = pairedFactoryPluginRoot();
  const specPath = __filename;
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const originalConfig = await client.getDaemonConfig();
  const workspace = await seedWorkspace({ repoPrefix: "factory-intentional-stopped-" });
  const audit = {
    completed: false,
    startedAt: new Date().toISOString(),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    source: {
      hostRevision: revision(hostRoot),
      pluginRevision: revision(pluginRoot),
      specPath,
      specSha256: await fileHash(specPath),
      themeSha256: await fileHash(path.join(hostRoot, "packages/app/src/styles/theme.ts")),
      pluginPanesSha256: await fileHash(path.join(pluginRoot, "src/factory-panes.client.tsx")),
      pluginUiSha256: await fileHash(path.join(pluginRoot, "src/factory-ui.client.tsx")),
      pluginStripSha256: await fileHash(
        path.join(pluginRoot, "src/factory-stopped-strip.shared.ts"),
      ),
    },
    public: {} as Record<string, unknown>,
    cells: [] as Array<Awaited<ReturnType<typeof captureCell>>>,
    cleanup: {
      workspaceAttempted: false,
      pluginRemoved: false,
      configRestored: false,
      clientClosed: false,
      daemonLog: null as string | null,
      errors: [] as string[],
    },
    failure: null as string | null,
  };
  let failure: unknown = null;
  try {
    expect(audit.daemonPort).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const settings = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as {
      ok: boolean;
      message?: string;
      liveProviders: Array<{ provider: string }>;
    };
    expect(settings.ok, settings.message).toBe(true);
    const provider = settings.liveProviders[0]?.provider;
    if (!provider) throw new Error("No public Factory provider binding is available");
    audit.public = {
      selectedProvider: provider,
      providerPoolCount: settings.liveProviders.length,
      agentIdsBefore: await publicAgentIds(workspace.client),
    };
    const started = await invokeFactoryRpc(client, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: "Build a disposable stopped-state proof fixture",
      packId: "software-application.v1",
      defaultMakerProvider: provider,
      providerPool: settings.liveProviders.map((entry) => entry.provider),
    });
    if (!started.ok || !started.snapshot)
      throw new Error(started.message ?? "Factory start failed");
    const forming = started.snapshot;
    audit.public.forming = publicState(forming);
    expect(forming.status).toBe("forming");
    expect(forming.pendingDecision?.id).toBe("accept_plan");
    expect(forming.watch.tasks.every((task) => !task.agentId)).toBe(true);
    const archive = await invokeFactoryRpc(client, "factory.command", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      factoryId: forming.factoryId,
      command: {
        id: `archive-${forming.factoryId}`,
        expectedRevision: forming.revision,
        kind: "archive",
      },
    });
    if (!archive.ok) throw new Error(archive.message ?? "Factory archive failed");
    const archived = await snapshotFactory(client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      factoryId: forming.factoryId,
    });
    audit.public.archived = publicState(archived);
    audit.public.agentIdsAfter = await publicAgentIds(workspace.client);
    expect(archived.status).toBe("archived");
    expect(archived.pendingDecision?.id).toBe("archived_restart");
    const decisionOptions = (
      archived.pendingDecision as { options?: Array<{ id: string; label: string }> } | null
    )?.options;
    audit.public.archivedDecisionOptions = decisionOptions ?? null;
    expect(decisionOptions).toEqual([
      { id: "retry", label: "Restart", tradeoff: expect.any(String) },
      { id: "new_run", label: "Start a new run", tradeoff: expect.any(String) },
      { id: "stop", label: "Leave stopped", tradeoff: expect.any(String) },
    ]);
    expect(archived.engineAttached).toBe(false);
    expect(archived.watch.tasks.every((task) => !task.agentId)).toBe(true);
    expect(audit.public.agentIdsAfter).toEqual(audit.public.agentIdsBefore);
    await openWorkspaceFactoryFloor(page, workspace.workspaceId);
    for (const cell of CELLS) {
      const receipt = await captureCell(page, testInfo, cell);
      audit.cells.push(receipt);
      await assertReachability(page, receipt);
    }
    const finalSnapshot = await snapshotFactory(client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      factoryId: forming.factoryId,
    });
    audit.public.final = publicState(finalSnapshot);
    audit.public.agentIdsFinal = await publicAgentIds(workspace.client);
    expect(finalSnapshot.status).toBe("archived");
    expect(finalSnapshot.pendingDecision?.id).toBe("archived_restart");
    expect(audit.public.agentIdsFinal).toEqual(audit.public.agentIdsBefore);
    audit.completed = true;
  } catch (error) {
    failure = error;
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  } finally {
    try {
      audit.cleanup.workspaceAttempted = true;
      await workspace.cleanup();
    } catch (error) {
      audit.cleanup.errors.push(`workspace: ${String(error)}`);
    }
    try {
      await client.removePlugin(FACTORY_PLUGIN_ID);
      audit.cleanup.pluginRemoved = true;
    } catch (error) {
      audit.cleanup.errors.push(`plugin: ${String(error)}`);
    }
    try {
      await client.patchDaemonConfig({
        pluginsEnabled: originalConfig.config.pluginsEnabled ?? false,
      });
      audit.cleanup.configRestored = true;
    } catch (error) {
      audit.cleanup.errors.push(`config: ${String(error)}`);
    }
    try {
      await client.close();
      audit.cleanup.clientClosed = true;
    } catch (error) {
      audit.cleanup.errors.push(`client: ${String(error)}`);
    }
    if (audit.daemonHome) {
      try {
        const target = testInfo.outputPath("daemon.log");
        await copyFile(path.join(audit.daemonHome, "daemon.log"), target);
        audit.cleanup.daemonLog = target;
      } catch (error) {
        audit.cleanup.errors.push(`daemon log: ${String(error)}`);
      }
    }
    await writeFile(
      testInfo.outputPath("intentional-stopped-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
  if (failure) throw failure;
  expect(audit.cleanup.errors).toEqual([]);
  expect(audit.cleanup.pluginRemoved).toBe(true);
  expect(audit.cleanup.configRestored).toBe(true);
  expect(audit.cleanup.clientClosed).toBe(true);
});
