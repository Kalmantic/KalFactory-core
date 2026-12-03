import { createHash } from "node:crypto";
import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort, wsRoutePatternForPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

const SETTINGS_KEY = "@openkals:app-settings";
const CELLS = [
  { name: "wide-light", width: 1280, height: 900, theme: "light", fontSize: 14 },
  { name: "wide-dark", width: 1280, height: 900, theme: "dark", fontSize: 14 },
  { name: "compact-light", width: 390, height: 844, theme: "light", fontSize: 14 },
  { name: "compact-dark", width: 390, height: 844, theme: "dark", fontSize: 14 },
  {
    name: "compact-dark-high-text-grayscale",
    width: 390,
    height: 844,
    theme: "dark",
    fontSize: 21,
  },
] as const;

function sessionMessage(raw: string | Buffer): Record<string, unknown> | null {
  try {
    const envelope = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as {
      type?: string;
      message?: Record<string, unknown>;
    };
    return envelope.type === "session" ? (envelope.message ?? null) : null;
  } catch {
    return null;
  }
}

async function observeStorageRpc(page: Page) {
  let holdNextScan = false;
  let heldRequestId: string | null = null;
  let sendHeldResponse: (() => void) | null = null;
  let offline = false;
  const destructiveRequests: string[] = [];
  await page.routeWebSocket(wsRoutePatternForPort(getE2EDaemonPort()), (browserSocket) => {
    if (offline) {
      void browserSocket.close({ code: 1008, reason: "Disposable host disconnected for test" });
      return;
    }
    const daemonSocket = browserSocket.connectToServer();
    browserSocket.onMessage((raw) => {
      const message = sessionMessage(raw);
      if (message?.type === "plugin.rpc.invoke.request" && message.pluginId === FACTORY_PLUGIN_ID) {
        if (
          message.method === "factory.storage.archive" ||
          message.method === "factory.storage.delete"
        ) {
          destructiveRequests.push(String(message.method));
        }
        if (message.method === "factory.storage.scan" && holdNextScan) {
          heldRequestId = String(message.requestId);
          holdNextScan = false;
        }
      }
      daemonSocket.send(raw);
    });
    daemonSocket.onMessage((raw) => {
      const message = sessionMessage(raw);
      const payload = message?.payload as { requestId?: unknown } | undefined;
      if (message?.type === "plugin.rpc.invoke.response" && payload?.requestId === heldRequestId) {
        sendHeldResponse = () => browserSocket.send(raw);
        return;
      }
      browserSocket.send(raw);
    });
  });
  return {
    holdNextScan: () => {
      holdNextScan = true;
    },
    release: async () => {
      await expect.poll(() => sendHeldResponse !== null).toBe(true);
      const send = sendHeldResponse;
      if (!send) throw new Error("No real storage scan response was held");
      send();
      sendHeldResponse = null;
      heldRequestId = null;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    },
    setOffline: () => {
      offline = true;
    },
    destructiveRequests,
  };
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

// One disposable daemon owns the selected flow, visual matrix, and teardown.
// eslint-disable-next-line complexity
test("Storage Review explains every unavailable state and opens safely", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const pluginRoot = pairedFactoryPluginRoot();
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const originalConfig = await client.getDaemonConfig();
  const workspace = await seedWorkspace({ repoPrefix: "factory-storage-review-" });
  const route = buildSettingsHostSectionRoute(getServerId(), "factory");
  const audit = {
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    cells: [] as Array<Record<string, unknown>>,
    states: [] as string[],
    cleanup: {
      pluginRemoved: false,
      configRestored: false,
      clientClosed: false,
      daemonLog: null as string | null,
    },
    failure: null as string | null,
  };
  let failure: unknown = null;
  try {
    expect(audit.daemonPort).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const rpc = await observeStorageRpc(page);
    await page.goto(route);
    const review = page.getByRole("button", { name: "Review cleanup", exact: true });
    const reason = page.getByText("No Factories to review.", { exact: true });
    await expect(review).toBeDisabled();
    await expect(reason).toBeVisible();
    expect(await review.getAttribute("aria-describedby")).toBe(await reason.getAttribute("id"));
    expect(await page.getByText("No Factories to review.", { exact: true }).count()).toBe(1);
    audit.states.push("empty");

    const settings = (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as {
      ok: boolean;
      liveProviders: Array<{ provider: string }>;
    };
    expect(settings.ok).toBe(true);
    const provider = settings.liveProviders[0]?.provider;
    if (!provider) throw new Error("No public Factory provider binding is available");
    const started = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: "Build storage review fixture",
      packId: "software-application.v1",
      defaultMakerProvider: provider,
      providerPool: settings.liveProviders.map((entry) => entry.provider),
    })) as { ok: boolean; message?: string; snapshot?: { factoryId: string; revision: number } };
    if (!started.ok || !started.snapshot)
      throw new Error(started.message ?? "Factory start failed");
    await page.getByRole("button", { name: "Scan again" }).click();
    await expect(page.getByText("No Factories can be selected for cleanup.")).toBeVisible();
    await expect(page.getByTestId("factory-storage-selection-box")).toHaveCount(0);
    audit.states.push("noSelectable");
    const archived = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.command", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      factoryId: started.snapshot.factoryId,
      command: {
        id: `archive-${started.snapshot.factoryId}`,
        expectedRevision: started.snapshot.revision,
        kind: "archive",
      },
    })) as { ok: boolean; message?: string };
    if (!archived.ok) throw new Error(archived.message ?? "Factory archive fixture failed");
    await page.getByRole("button", { name: "Scan again" }).click();
    const row = page.getByRole("checkbox");
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("aria-checked", "false");
    await expect(row.getByTestId("factory-storage-selection-box")).toBeVisible();
    await expect(row.getByTestId("factory-storage-selection-check")).toHaveCount(0);
    await expect(review).toBeDisabled();
    await expect(page.getByText("Select a Factory to review cleanup.")).toBeVisible();
    audit.states.push("noneSelected");

    rpc.holdNextScan();
    await page.getByRole("button", { name: "Scan again" }).click();
    await expect(row).toBeVisible();
    await expect(review).toBeDisabled();
    await expect(
      page.getByText("Scanning again. Review will be available when the scan finishes."),
    ).toBeVisible();
    audit.states.push("refreshing-retains-row");
    const second = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: "Build second storage review fixture",
      packId: "software-application.v1",
      defaultMakerProvider: provider,
      providerPool: settings.liveProviders.map((entry) => entry.provider),
    })) as { ok: boolean; message?: string; snapshot?: { factoryId: string; revision: number } };
    if (!second.ok || !second.snapshot)
      throw new Error(second.message ?? "Second Factory start failed");
    const secondArchived = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.command", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      factoryId: second.snapshot.factoryId,
      command: {
        id: `archive-${second.snapshot.factoryId}`,
        expectedRevision: second.snapshot.revision,
        kind: "archive",
      },
    })) as { ok: boolean; message?: string };
    if (!secondArchived.ok) throw new Error(secondArchived.message ?? "Second archive failed");
    await page.getByRole("button", { name: "Scan again" }).click();
    await expect(page.getByRole("checkbox")).toHaveCount(2);
    // The older real scan response must not replace the newer two-row result.
    await rpc.release();
    await expect(page.getByRole("checkbox")).toHaveCount(2);
    audit.states.push("same-host-latest-scan-wins");
    await expect(page.getByText("Select a Factory to review cleanup.")).toBeVisible();
    await row.first().click();
    await expect(row.first()).toHaveAttribute("aria-checked", "true");
    await expect(row.first().getByTestId("factory-storage-selection-check")).toBeVisible();
    await expect(review).toBeEnabled();
    await expect(review).not.toHaveAttribute("aria-describedby", /.+/);
    await review.click();
    await expect(page.getByText("Review archive", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(page.getByText("Review archive", { exact: true })).toHaveCount(0);
    expect(rpc.destructiveRequests).toEqual([]);
    audit.states.push("selected-review-cancel");
    await row.first().focus();
    await expect(row.first()).toBeFocused();
    await page.keyboard.press("Space");
    await expect(row.first()).toHaveAttribute("aria-checked", "false");
    await expect(row.first().getByTestId("factory-storage-selection-check")).toHaveCount(0);
    await expect(review).toBeDisabled();
    await page.keyboard.press("Space");
    await expect(row.first()).toHaveAttribute("aria-checked", "true");
    await expect(row.first().getByTestId("factory-storage-selection-check")).toBeVisible();
    await expect(review).toBeEnabled();
    audit.states.push("keyboard-space-toggle");
    await page.keyboard.press("Enter");
    await expect(row.first()).toHaveAttribute("aria-checked", "false");
    await expect(review).toBeDisabled();
    await page.keyboard.press("Enter");
    await expect(row.first()).toHaveAttribute("aria-checked", "true");
    await expect(review).toBeEnabled();
    audit.states.push("keyboard-enter-toggle");

    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.evaluate(
        ({ theme, fontSize, key }) => {
          localStorage.setItem(key, JSON.stringify({ theme, uiBaseFontSize: fontSize }));
        },
        { ...cell, key: SETTINGS_KEY },
      );
      await page.reload();
      const visibleReason = page.getByText("Select a Factory to review cleanup.");
      await expect(visibleReason).toBeVisible();
      await expect(review).toBeDisabled();
      await expect(row).toHaveCount(2);
      await expect(row.first()).toHaveAttribute("aria-checked", "false");
      await expect(row.first().getByTestId("factory-storage-selection-box")).toBeVisible();
      await expect(row.first().getByTestId("factory-storage-selection-check")).toHaveCount(0);
      await visibleReason.scrollIntoViewIfNeeded();
      await expect(visibleReason).toBeInViewport();
      if (cell.name.includes("grayscale")) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
      }
      const geometry = await visibleReason.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const action = document
          .querySelector(`[aria-describedby="${element.id}"]`)
          ?.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          actionBottom: action?.bottom ?? null,
          viewport: document.documentElement.clientWidth,
        };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewport + 1);
      expect(geometry.actionBottom).not.toBeNull();
      expect(geometry.top).toBeGreaterThanOrEqual((geometry.actionBottom ?? 0) - 1);
      const visual = await row.first().evaluate((element) => {
        const box = element.querySelector('[data-testid="factory-storage-selection-box"]');
        const name = element.querySelector('[data-testid="factory-storage-row-content"]');
        const mutedText = name?.children[1];
        if (
          !(box instanceof HTMLElement) ||
          !(name instanceof HTMLElement) ||
          !(mutedText instanceof HTMLElement)
        ) {
          throw new Error("Storage row lacks its visible checkbox/content rail");
        }
        const boxRect = box.getBoundingClientRect();
        const nameRect = name.getBoundingClientRect();
        return {
          boxWidth: boxRect.width,
          boxHeight: boxRect.height,
          boxLeft: boxRect.left,
          boxRight: boxRect.right,
          nameLeft: nameRect.left,
          boxTop: boxRect.top,
          nameTop: nameRect.top,
          uncheckedBackground: getComputedStyle(box).backgroundColor,
          uncheckedBorder: getComputedStyle(box).borderColor,
          uncheckedBorderWidth: getComputedStyle(box).borderTopWidth,
          neutralMutedTextColor: getComputedStyle(mutedText).color,
        };
      });
      expect(visual.boxWidth).toBe(22);
      expect(visual.boxHeight).toBe(22);
      expect(visual.boxLeft).toBeGreaterThanOrEqual(0);
      expect(visual.boxRight).toBeLessThan(visual.nameLeft);
      expect(visual.nameLeft).toBeLessThanOrEqual(geometry.viewport);
      expect(visual.boxTop).toBeLessThan(visual.nameTop + 22);
      expect(visual.uncheckedBorderWidth).toBe("1px");
      expect(visual.uncheckedBorder).toBe(visual.neutralMutedTextColor);
      const uncheckedScreenshot = await capture(page, testInfo, cell.name);
      await row.first().click();
      await expect(row.first()).toHaveAttribute("aria-checked", "true");
      await expect(row.first().getByTestId("factory-storage-selection-check")).toBeVisible();
      await expect(review).toBeEnabled();
      const selectedPaint = await row
        .first()
        .getByTestId("factory-storage-selection-box")
        .evaluate((box) => ({
          background: getComputedStyle(box).backgroundColor,
          border: getComputedStyle(box).borderColor,
        }));
      expect(selectedPaint.background).not.toBe(visual.uncheckedBackground);
      expect(selectedPaint.background).toBe(selectedPaint.border);
      const selectedScreenshot = await capture(page, testInfo, `${cell.name}-selected`);
      audit.cells.push({
        cell,
        geometry,
        visual,
        selectedPaint,
        uncheckedScreenshot,
        selectedScreenshot,
      });
      await row.first().click();
      await expect(row.first()).toHaveAttribute("aria-checked", "false");
    }

    await client.removePlugin(FACTORY_PLUGIN_ID);
    await page.getByRole("button", { name: "Scan again" }).click();
    await expect(page.getByText("Storage scan failed. Scan again to retry.")).toBeVisible();
    await expect(review).toBeDisabled();
    audit.states.push("failed");
    await client.installDirectoryPlugin(pluginRoot);
    await page.getByRole("button", { name: "Scan again" }).click();
    await expect(page.getByText("No Factories to review.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Scan again" })).toBeEnabled();
    await expect(page.getByText("Storage scan failed. Scan again to retry.")).toHaveCount(0);
    audit.states.push("retry-recovered-empty");

    rpc.setOffline();
    await page.reload();
    await expect(page.getByText("Connect to this host to manage Factory")).toBeVisible();
    await expect(review).toHaveCount(0);
    audit.states.push("offline-parent-page-gate");
    expect(rpc.destructiveRequests).toEqual([]);
  } catch (error) {
    failure = error;
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  } finally {
    try {
      await client.removeProject(workspace.projectId);
    } catch {}
    try {
      await client.removePlugin(FACTORY_PLUGIN_ID);
      audit.cleanup.pluginRemoved = true;
    } catch {}
    try {
      await client.patchDaemonConfig({
        pluginsEnabled: originalConfig.config.pluginsEnabled ?? false,
      });
      audit.cleanup.configRestored = true;
    } catch {}
    try {
      await client.close();
      audit.cleanup.clientClosed = true;
    } catch {}
    if (audit.daemonHome) {
      try {
        const target = testInfo.outputPath("daemon.log");
        await copyFile(path.join(audit.daemonHome, "daemon.log"), target);
        audit.cleanup.daemonLog = target;
      } catch {}
    }
    await writeFile(
      testInfo.outputPath("storage-review-audit.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
  if (failure) throw failure;
  expect(audit.cleanup).toMatchObject({
    pluginRemoved: true,
    configRestored: true,
    clientClosed: true,
  });
});
