import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import {
  expectSettingsHeader,
  openHostSection,
  openSettingsHost,
  openSettingsSection,
  selectSettingsHost,
} from "../support/helpers/settings";

function observePluginCatalog(page: Page) {
  let responses = 0;
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown };
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        if (message?.type === "plugin.catalog.get.response") responses += 1;
      } catch {
        return;
      }
    });
  });
  return {
    waitForInitialFetch: async () => {
      await expect.poll(() => responses).toBeGreaterThan(0);
    },
  };
}

function observePluginListAttempts(page: Page, pluginId: string) {
  const responses: Array<{ loadedAt: string | null; status: string }> = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: {
            type?: unknown;
            payload?: { plugins?: Array<{ id?: unknown; loadedAt?: unknown; status?: unknown }> };
          };
          payload?: { plugins?: Array<{ id?: unknown; loadedAt?: unknown; status?: unknown }> };
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        if (message?.type !== "plugin.list.response") return;
        const plugin = message.payload?.plugins?.find((item) => item.id === pluginId);
        if (!plugin || typeof plugin.status !== "string") return;
        responses.push({
          loadedAt: typeof plugin.loadedAt === "string" ? plugin.loadedAt : null,
          status: plugin.status,
        });
      } catch {
        return;
      }
    });
  });
  return {
    count: () => responses.length,
    latest: () => responses.at(-1) ?? null,
    waitForChangedAttempt: async (previous: string | null, afterCount: number) => {
      await expect
        .poll(
          () =>
            responses.slice(afterCount).find((item) => item.loadedAt && item.loadedAt !== previous)
              ?.loadedAt ?? null,
        )
        .not.toBeNull();
      const changed = responses
        .slice(afterCount)
        .find((item) => item.loadedAt && item.loadedAt !== previous)?.loadedAt;
      if (!changed) throw new Error(`plugin.list.response did not advance ${pluginId}.loadedAt`);
      return changed;
    },
  };
}

function observePluginReloadRequests(page: Page, pluginId = "software-factory"): () => number {
  let requests = 0;
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown; pluginId?: unknown };
          pluginId?: unknown;
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        if (message?.type === "plugin.reload.request" && message.pluginId === pluginId) {
          requests += 1;
        }
      } catch {
        return;
      }
    });
  });
  return () => requests;
}

function observeFactoryGuardResponses(page: Page) {
  const pending = new Set<string>();
  const completed = new Set<string>();
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown; requestId?: unknown; pluginId?: unknown; method?: unknown };
          requestId?: unknown;
          pluginId?: unknown;
          method?: unknown;
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        if (
          message?.type === "plugin.rpc.invoke.request" &&
          message.pluginId === "software-factory" &&
          message.method === "plugin.reload.guard" &&
          typeof message.requestId === "string"
        ) {
          pending.add(message.requestId);
        }
      } catch {
        return;
      }
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown; payload?: { requestId?: unknown } };
          payload?: { requestId?: unknown };
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        const requestId = message?.payload?.requestId;
        if (
          message?.type === "plugin.rpc.invoke.response" &&
          typeof requestId === "string" &&
          pending.has(requestId)
        ) {
          completed.add(requestId);
        }
      } catch {
        return;
      }
    });
  });
  return {
    waitForOne: async () => {
      await expect.poll(() => completed.size).toBe(1);
    },
  };
}

async function flushRendererFrames(page: Page): Promise<void> {
  for (let frame = 0; frame < 2; frame++) {
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  }
}

async function writeReloadGuardFixture(
  directory: string,
  statePath: string,
  gate?: { startedPath: string; releasePath: string },
): Promise<void> {
  await writeFile(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "software-factory" }),
  );
  await writeFile(
    path.join(directory, "guard.shared.ts"),
    `import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
export const reloadGuard = defineRpc({
  name: "plugin.reload.guard",
  input: z.object({}).strict(),
  output: z.object({
    ok: z.boolean(),
    message: z.string().nullable(),
    blockers: z.array(z.object({
      factoryId: z.string(),
      name: z.string(),
      status: z.string(),
      workspaceId: z.string().nullable(),
    }).strict()).optional(),
  }).strict(),
});`,
  );
  await writeFile(
    path.join(directory, "guard.server.ts"),
    `import { existsSync, readFileSync, writeFileSync } from "node:fs";
export async function checkReloadGuard() {
  ${
    gate
      ? `writeFileSync(${JSON.stringify(gate.startedPath)}, "started");
  const deadline = Date.now() + 20_000;
  while (!existsSync(${JSON.stringify(gate.releasePath)})) {
    if (Date.now() > deadline) throw new Error("Test reload guard gate timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }`
      : ""
  }
  return JSON.parse(readFileSync(${JSON.stringify(statePath)}, "utf8"));
}`,
  );
  await writeFile(
    path.join(directory, "index.ts"),
    `import { reloadGuard } from "./guard.shared";
import { checkReloadGuard } from "./guard.server";
export default function contribute(plugin) {
  plugin.handle(reloadGuard, checkReloadGuard);
  return () => {};
}`,
  );
}

function pluginSource(title: string, renderError?: string): string {
  return `import React from "react";
import { Text } from "react-native";
export default function contribute(plugin) {
  function Surface() {
    ${renderError ? `throw new Error(${JSON.stringify(renderError)});` : ""}
    const cleanups = Number(globalThis.sessionStorage?.getItem("openkals-plugin-cleanups") || "0");
    return <Text>${title} cleanup {cleanups}</Text>;
  }
  plugin.addSurface("main", Surface);
  plugin.addSidebarItem({ id: "main", title: ${JSON.stringify(title)}, icon: "Blocks", surface: "main" });
  ${
    renderError
      ? `function HealthySurface() { return <Text>Healthy contribution</Text>; }
  plugin.addSurface("healthy", HealthySurface);
  plugin.addSidebarItem({ id: "healthy", title: "Healthy surface", icon: "Blocks", surface: "healthy" });`
      : ""
  }
  return () => {
    const storage = globalThis.sessionStorage;
    if (storage) {
      const cleanups = Number(storage.getItem("openkals-plugin-cleanups") || "0");
      storage.setItem("openkals-plugin-cleanups", String(cleanups + 1));
    }
  };
}`;
}

async function openPluginSettings(page: Page): Promise<void> {
  const serverId = getServerId();
  await openSettings(page);
  await openSettingsHost(page, serverId);
  await openHostSection(page, serverId, "plugins");
  await expectSettingsHeader(page, "Plugins");
}

async function reloadPlugin(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(page.getByText("Reloaded e2e-plugin", { exact: true })).toBeVisible();
}

async function expectContributionBody(page: Page, expectedBody: string): Promise<void> {
  const body = page.getByText(expectedBody, { exact: true }).filter({ visible: true });
  await expect(body).toHaveCount(1);
  await expect(body).toBeVisible();
}

async function openContribution(page: Page, title: string, expectedBody: string): Promise<void> {
  await page.getByRole("button", { name: title, exact: true }).click();
  await expectContributionBody(page, expectedBody);
}

async function leavePluginSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).not.toHaveURL(/\/settings\//);
}

async function openContributionFromSettings(
  page: Page,
  title: string,
  expectedBody: string,
): Promise<void> {
  await leavePluginSettings(page);
  await openContribution(page, title, expectedBody);
}

async function reloadActiveContribution(
  page: Page,
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>,
  expectedBody: string,
): Promise<void> {
  await client.reloadPlugin("e2e-plugin");
  await expectContributionBody(page, expectedBody);
}

async function expectContributionRemoved(page: Page, title: string): Promise<void> {
  await expect(page.getByRole("button", { name: title, exact: true })).not.toBeVisible();
}

test("installs, reloads, recovers, disables, and removes a trusted local plugin", async ({
  page,
}) => {
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-e2e-"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  await writeFile(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "e2e-plugin" }),
  );
  await writeFile(path.join(directory, "index.tsx"), pluginSource("Plugin v1"));

  try {
    const catalog = observePluginCatalog(page);
    await gotoAppShell(page);
    await openPluginSettings(page);
    await catalog.waitForInitialFetch();
    await client.patchDaemonConfig({ pluginsEnabled: false });
    await page.getByRole("switch", { name: "Enable plugins" }).click();
    await expect(page.getByText("Plugins enabled", { exact: true })).toBeVisible();
    await page.getByLabel("Plugin directory").fill(directory);
    await page.getByLabel("Plugin installation ID").focus();
    await expect(page.getByLabel("Plugin installation ID")).toHaveValue("e2e-plugin");
    await page.getByRole("button", { name: "Install from folder" }).click();
    await expect(page.getByText("Installed e2e-plugin", { exact: true })).toBeVisible();
    await expect(page.getByLabel("e2e-plugin running")).toBeVisible();
    await openContributionFromSettings(page, "Plugin v1", "Plugin v1 cleanup 0");

    await openPluginSettings(page);
    await reloadPlugin(page);
    await openContributionFromSettings(page, "Plugin v1", "Plugin v1 cleanup 1");

    await writeFile(path.join(directory, "index.tsx"), pluginSource("Plugin v2"));
    await openPluginSettings(page);
    await reloadPlugin(page);
    await openContributionFromSettings(page, "Plugin v2", "Plugin v2 cleanup 2");
    await expect(page.getByRole("button", { name: "Plugin v1", exact: true })).not.toBeVisible();

    await writeFile(
      path.join(directory, "index.tsx"),
      pluginSource("Broken surface", "render exploded"),
    );
    await openPluginSettings(page);
    await reloadPlugin(page);
    await openContributionFromSettings(page, "Broken surface", "Plugin failed: render exploded");
    await openContribution(page, "Healthy surface", "Healthy contribution");
    await openContribution(page, "Broken surface", "Plugin failed: render exploded");

    await writeFile(path.join(directory, "index.tsx"), pluginSource("Recovered surface"));
    await reloadActiveContribution(page, client, "Recovered surface cleanup 4");
    await expect(
      page.getByRole("button", { name: "Broken surface", exact: true }),
    ).not.toBeVisible();

    await writeFile(path.join(directory, "index.tsx"), "export default broken syntax !!!");
    await openPluginSettings(page);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(page.getByTestId("plugin-management-feedback")).toContainText("Request failed");
    await expect(page.getByLabel("e2e-plugin failed")).toBeVisible();
    await leavePluginSettings(page);
    await expectContributionRemoved(page, "Recovered surface");

    await writeFile(path.join(directory, "index.tsx"), pluginSource("Plugin v3"));
    await openPluginSettings(page);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(page.getByLabel("e2e-plugin running")).toBeVisible();
    await openContributionFromSettings(page, "Plugin v3", "Plugin v3 cleanup 5");

    await openPluginSettings(page);
    await page.getByRole("button", { name: "Disable", exact: true }).click();
    await expect(page.getByLabel("e2e-plugin disabled")).toBeVisible();
    await leavePluginSettings(page);
    await expectContributionRemoved(page, "Plugin v3");

    await openPluginSettings(page);
    await page.getByRole("button", { name: "Enable", exact: true }).click();
    await expect(page.getByLabel("e2e-plugin running")).toBeVisible();
    await openContributionFromSettings(page, "Plugin v3", "Plugin v3 cleanup 6");

    await openPluginSettings(page);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByText("No plugins configured", { exact: true })).toBeVisible();

    await page.getByLabel("Plugin directory").fill(directory);
    await page.getByRole("button", { name: "Install from folder" }).click();
    await expect(page.getByLabel("e2e-plugin running")).toBeVisible();
    await gotoAppShell(page);
    await openContribution(page, "Plugin v3", "Plugin v3 cleanup 7");
  } finally {
    await client.removePlugin("e2e-plugin").catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    await client.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test("empty plugin directory explains why Install from folder is unavailable", async ({
  page,
}, testInfo) => {
  expect(getE2EDaemonPort()).not.toBe("6767");
  const reasonText = "Enter a plugin directory to install";
  await gotoAppShell(page);
  await openPluginSettings(page);

  const install = page.getByRole("button", { name: "Install from folder" });
  const directory = page.getByLabel("Plugin directory");
  const reason = page.getByText(reasonText, { exact: true });
  const catalog = page.getByText("No plugins configured", { exact: true });
  const catalogGap = async () => {
    const [buttonBox, catalogBox] = await Promise.all([
      install.boundingBox(),
      catalog.boundingBox(),
    ]);
    if (!buttonBox || !catalogBox) throw new Error("Install or catalog has no layout box");
    return catalogBox.y - buttonBox.y;
  };
  await expect(install).toBeDisabled();
  await expect(reason).toBeVisible();
  await expect(install).toHaveAccessibleDescription(reasonText);
  await expect(catalog).toBeVisible();
  const wideCatalogGap = await catalogGap();
  expect(
    await install.evaluate((button) => {
      const reasonId = button.getAttribute("aria-describedby");
      return reasonId ? document.getElementById(reasonId)?.textContent : null;
    }),
  ).toBe(reasonText);
  const wideScreenshot = testInfo.outputPath("empty-plugin-directory-wide.png");
  await page.screenshot({ path: wideScreenshot });
  await testInfo.attach("empty-plugin-directory-wide", {
    path: wideScreenshot,
    contentType: "image/png",
  });

  await directory.fill("   ");
  await expect(install).toBeDisabled();
  await expect(reason).toBeVisible();

  await directory.fill("/plugins/example");
  await expect(install).toBeEnabled();
  await expect(reason).toHaveCount(0);
  await expect(install).not.toHaveAttribute("aria-describedby");
  await expect(install).toHaveAccessibleDescription("");
  await expect.poll(async () => Math.abs((await catalogGap()) - wideCatalogGap)).toBeLessThan(2);

  await directory.fill("");
  await expect(install).toBeDisabled();
  await expect(reason).toBeVisible();
  await page.setViewportSize({ width: 430, height: 900 });
  await expect(reason).toBeVisible();
  const compactCatalogGap = await catalogGap();
  await directory.fill("/plugins/example");
  await expect(reason).toHaveCount(0);
  await expect.poll(async () => Math.abs((await catalogGap()) - compactCatalogGap)).toBeLessThan(2);
  await directory.fill("");
  await expect(reason).toBeVisible();
  const compactScreenshot = testInfo.outputPath("empty-plugin-directory-compact.png");
  await page.screenshot({ path: compactScreenshot });
  await testInfo.attach("empty-plugin-directory-compact", {
    path: compactScreenshot,
    contentType: "image/png",
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    const key = "@openkals:app-settings";
    const saved = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, unknown>;
    localStorage.setItem(key, JSON.stringify({ ...saved, uiBaseFontSize: 21 }));
  });
  await page.reload();
  const highTextReason = page.getByText(reasonText, { exact: true });
  await expect(highTextReason).toBeVisible();
  expect(
    Number.parseFloat(
      await highTextReason.evaluate((element) => getComputedStyle(element).fontSize),
    ),
  ).toBeGreaterThan(14);
  const highTextCatalog = page.getByText("No plugins configured", { exact: true });
  await expect(highTextCatalog).toBeVisible();
  const highTextCatalogGap = await catalogGap();
  await page.getByLabel("Plugin directory").fill("/plugins/example");
  await expect(highTextReason).toHaveCount(0);
  await expect
    .poll(async () => Math.abs((await catalogGap()) - highTextCatalogGap))
    .toBeLessThan(2);
  await page.getByLabel("Plugin directory").fill("");
  await expect(highTextReason).toBeVisible();
  const highTextScreenshot = testInfo.outputPath("empty-plugin-directory-compact-high-text.png");
  await page.screenshot({ path: highTextScreenshot });
  await testInfo.attach("empty-plugin-directory-compact-high-text", {
    path: highTextScreenshot,
    contentType: "image/png",
  });
});

test("a disabled user-managed plugin explains Reload and recovers after Enable", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  expect(getE2EDaemonPort()).not.toBe("6767");
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-disabled-reload-e2e-"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  const reloadRequests = observePluginReloadRequests(page, "e2e-plugin");
  const disabledReason = "Enable this plugin before reloading.";

  try {
    await writeFile(
      path.join(directory, "openkals-plugin.json"),
      JSON.stringify({ id: "e2e-plugin" }),
    );
    await writeFile(path.join(directory, "index.tsx"), pluginSource("Disabled reload fixture"));
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);

    await gotoAppShell(page);
    await openPluginSettings(page);
    await expect(page.getByLabel("e2e-plugin running")).toBeVisible();
    await expect(page.getByText(disabledReason, { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Disable", exact: true }).click();
    await expect(page.getByLabel("e2e-plugin disabled")).toBeVisible();
    await expect(page.getByText(disabledReason, { exact: true })).toBeVisible();
    const reload = page.getByRole("button", { name: "Reload", exact: true });
    await expect(reload).toBeDisabled();
    expect(
      await reload.evaluate((button) => {
        const reasonId = button.getAttribute("aria-describedby");
        return reasonId ? document.getElementById(reasonId)?.textContent : null;
      }),
    ).toBe(disabledReason);
    expect(reloadRequests()).toBe(0);
    const wideScreenshot = testInfo.outputPath("disabled-plugin-reload-wide.png");
    await page.screenshot({ path: wideScreenshot });
    await testInfo.attach("disabled-plugin-reload-wide", {
      path: wideScreenshot,
      contentType: "image/png",
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel("e2e-plugin disabled")).toBeVisible();
    await expect(page.getByText(disabledReason, { exact: true })).toBeVisible();
    await expect(reload).toBeDisabled();
    expect(reloadRequests()).toBe(0);
    const compactScreenshot = testInfo.outputPath("disabled-plugin-reload-compact.png");
    await page.screenshot({ path: compactScreenshot, fullPage: true });
    await testInfo.attach("disabled-plugin-reload-compact", {
      path: compactScreenshot,
      contentType: "image/png",
    });

    await page.getByRole("button", { name: "Enable", exact: true }).click();
    await expect(page.getByLabel("e2e-plugin running")).toBeVisible();
    await expect(page.getByText(disabledReason, { exact: true })).toHaveCount(0);
    await expect(reload).toBeEnabled();
    expect(await reload.getAttribute("aria-describedby")).toBeNull();
    expect(reloadRequests()).toBe(0);

    await reload.click();
    await expect(page.getByText("Reloaded e2e-plugin", { exact: true })).toBeVisible();
    await expect.poll(reloadRequests).toBe(1);
  } finally {
    const home = process.env.E2E_OPENKALS_HOME;
    if (home) {
      const log = await readFile(path.join(home, "daemon.log"), "utf8").catch(() => null);
      if (log) {
        const logPath = testInfo.outputPath("disabled-plugin-reload-daemon.log");
        await writeFile(logPath, log);
        await testInfo.attach("disabled-plugin-reload-daemon", {
          path: logPath,
          contentType: "text/plain",
        });
      }
    }
    await client.removePlugin("e2e-plugin").catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    await client.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test("Settings shows the daemon's last plugin load attempt with relative and absolute time", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  expect(getE2EDaemonPort()).not.toBe("6767");
  const pluginId = "si09-time-e2e";
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-time-e2e-"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  const attempts = observePluginListAttempts(page, pluginId);

  const expectDisplayedAttempt = async (loadedAt: string, status: "running" | "failed") => {
    const instant = Date.parse(loadedAt);
    expect(Number.isNaN(instant)).toBe(false);
    expect(Math.abs(Date.now() - instant)).toBeLessThan(5 * 60_000);
    const absolute = await page.evaluate((iso) => {
      const formatter = new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
      const date = new Date(iso);
      const present = new Set<string>();
      for (const part of formatter.formatToParts(date)) {
        if (part.value) present.add(part.type);
      }
      for (const type of ["year", "month", "day", "hour", "minute", "timeZoneName"]) {
        if (!present.has(type)) {
          throw new Error("Browser could not format a complete local timestamp");
        }
      }
      return formatter.format(date);
    }, loadedAt);
    const row = page.getByLabel(`${pluginId} ${status}`);
    await expect(row.getByText("Last load attempt", { exact: true })).toBeVisible();
    await expect(row.getByText("Just now", { exact: true })).toBeVisible();
    await expect(row.getByText(absolute, { exact: true })).toBeVisible();
  };

  try {
    await writeFile(path.join(directory, "openkals-plugin.json"), JSON.stringify({ id: pluginId }));
    await writeFile(path.join(directory, "index.tsx"), pluginSource("Time fixture"));
    await client.patchDaemonConfig({ pluginsEnabled: false });
    await client.installDirectoryPlugin(directory);

    await page.emulateMedia({ colorScheme: "light" });
    await gotoAppShell(page);
    await openPluginSettings(page);
    const disabledRow = page.getByLabel(`${pluginId} disabled`);
    await expect(disabledRow).toBeVisible();
    await expect.poll(attempts.count).toBeGreaterThan(0);
    await expect.poll(() => attempts.latest()?.loadedAt).toBeNull();
    await expect(disabledRow.getByText("Last load attempt", { exact: true })).toBeVisible();
    await expect(disabledRow.getByText("Time unavailable", { exact: true })).toBeVisible();

    const beforeEnable = attempts.count();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await expect(page.getByLabel(`${pluginId} running`)).toBeVisible();
    const firstAttempt = await attempts.waitForChangedAttempt(null, beforeEnable);
    await expectDisplayedAttempt(firstAttempt, "running");

    for (const [theme, width, height] of [
      ["light", 1280, 800],
      ["light", 390, 844],
      ["dark", 390, 844],
      ["dark", 1280, 800],
    ] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height });
      await expect(page.getByLabel(`${pluginId} running`)).toBeVisible();
      const name = `plugin-last-load-${theme}-${width}`;
      const screenshot = testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path: screenshot, fullPage: true });
      await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
    }
    const normalAbsoluteFontSize = await page
      .getByTestId("plugin-load-absolute")
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));

    const beforeReload = attempts.count();
    await page
      .getByLabel(`${pluginId} running`)
      .getByRole("button", { name: "Reload", exact: true })
      .click();
    await expect(page.getByText(`Reloaded ${pluginId}`, { exact: true })).toBeVisible();
    const secondAttempt = await attempts.waitForChangedAttempt(firstAttempt, beforeReload);
    expect(Date.parse(secondAttempt)).toBeGreaterThan(Date.parse(firstAttempt));
    await expectDisplayedAttempt(secondAttempt, "running");

    await writeFile(path.join(directory, "index.tsx"), "export default broken syntax !!!");
    const beforeFailedReload = attempts.count();
    await page
      .getByLabel(`${pluginId} running`)
      .getByRole("button", { name: "Reload", exact: true })
      .click();
    await expect(page.getByTestId("plugin-management-feedback")).toContainText("Request failed");
    await expect(page.getByLabel(`${pluginId} failed`)).toBeVisible();
    const failedAttempt = await attempts.waitForChangedAttempt(secondAttempt, beforeFailedReload);
    expect(Date.parse(failedAttempt)).toBeGreaterThan(Date.parse(secondAttempt));
    await expectDisplayedAttempt(failedAttempt, "failed");
    const failureScreenshot = testInfo.outputPath("plugin-last-load-failed-attempt.png");
    await page.screenshot({ path: failureScreenshot, fullPage: true });
    await testInfo.attach("plugin-last-load-failed-attempt", {
      path: failureScreenshot,
      contentType: "image/png",
    });

    await openSettingsSection(page, "appearance");
    const appSize = page.getByRole("textbox", { name: "Size", exact: true });
    await appSize.fill("21");
    await appSize.press("Tab");
    await openHostSection(page, getServerId(), "plugins");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel(`${pluginId} failed`)).toBeVisible();
    await expect
      .poll(() =>
        page
          .getByTestId("plugin-load-absolute")
          .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
      )
      .toBeGreaterThan(normalAbsoluteFontSize);
    const absoluteTime = page.getByTestId("plugin-load-absolute");
    await absoluteTime.scrollIntoViewIfNeeded();
    await expect(absoluteTime).toBeVisible();
    const absoluteExtent = await absoluteTime.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return { right: bounds.right, viewport: document.documentElement.clientWidth };
    });
    expect(absoluteExtent.right).toBeLessThanOrEqual(absoluteExtent.viewport);
    const largeTextScreenshot = testInfo.outputPath("plugin-last-load-dark-compact-max-text.png");
    await page.screenshot({ path: largeTextScreenshot, fullPage: true });
    await testInfo.attach("plugin-last-load-dark-compact-max-text", {
      path: largeTextScreenshot,
      contentType: "image/png",
    });
  } finally {
    const home = process.env.E2E_OPENKALS_HOME;
    if (home) {
      const log = await readFile(path.join(home, "daemon.log"), "utf8").catch(() => null);
      if (log) {
        const logPath = testInfo.outputPath("plugin-last-load-daemon.log");
        await writeFile(logPath, log);
        await testInfo.attach("plugin-last-load-daemon", {
          path: logPath,
          contentType: "text/plain",
        });
      }
    }
    await client.removePlugin(pluginId).catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    await client.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test("Reload acts on the first click after returning from Appearance", async ({
  page,
}, testInfo) => {
  const pluginId = "si09-navigation-e2e";
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-navigation-e2e-"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  const reloadRequests = observePluginReloadRequests(page, pluginId);
  const attempts = observePluginListAttempts(page, pluginId);

  try {
    await writeFile(path.join(directory, "openkals-plugin.json"), JSON.stringify({ id: pluginId }));
    await writeFile(path.join(directory, "index.tsx"), pluginSource("Navigation fixture"));
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);

    await gotoAppShell(page);
    await openPluginSettings(page);
    const row = page.getByLabel(`${pluginId} running`);
    await expect(row).toBeVisible();
    await expect.poll(attempts.count).toBeGreaterThan(0);

    // Capture a real DOM click independently of the daemon request. A dropped
    // request after a delivered click is a UI race, not a Playwright hit-test miss.
    await page.evaluate(() => {
      sessionStorage.setItem("si09-navigation-reload-clicks", "0");
      document.addEventListener(
        "click",
        (event) => {
          const control = (event.target as Element).closest('button, [role="button"]');
          if (control?.textContent?.trim() !== "Reload") return;
          const key = "si09-navigation-reload-clicks";
          sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key)) + 1));
        },
        true,
      );
    });

    await openSettingsSection(page, "appearance");
    const appSize = page.getByRole("textbox", { name: "Size", exact: true });
    await appSize.fill("21");
    await appSize.press("Tab");
    await openHostSection(page, getServerId(), "plugins");
    const beforeReload = reloadRequests();
    const beforeAttempt = attempts.count();
    const priorAttempt = attempts.latest()?.loadedAt ?? null;
    await row.getByRole("button", { name: "Reload", exact: true }).click();

    const domClicks = await page.evaluate(() =>
      Number(sessionStorage.getItem("si09-navigation-reload-clicks")),
    );
    expect(domClicks).toBe(1);
    await expect.poll(reloadRequests).toBe(beforeReload + 1);
    await expect(page.getByText(`Reloaded ${pluginId}`, { exact: true })).toBeVisible();
    const loadedAt = await attempts.waitForChangedAttempt(priorAttempt, beforeAttempt);
    const screenshot = testInfo.outputPath("si09-navigation-first-reload.png");
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach("si09-navigation-first-reload", {
      path: screenshot,
      contentType: "image/png",
    });
    const result = testInfo.outputPath("si09-navigation-first-reload.json");
    await writeFile(
      result,
      JSON.stringify(
        {
          pluginId,
          daemonPort: getE2EDaemonPort(),
          domClicks,
          reloadRequests: reloadRequests() - beforeReload,
          previousLoadedAt: priorAttempt,
          loadedAt,
        },
        null,
        2,
      ),
    );
    await testInfo.attach("si09-navigation-first-reload-result", {
      path: result,
      contentType: "application/json",
    });
  } finally {
    try {
      await client.removePlugin(pluginId).catch(() => undefined);
      await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    } finally {
      await client.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("a null-reason Factory reload guard requires explicit reload after recheck (contract fixture)", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  expect(getE2EDaemonPort()).not.toBe("6767");
  const directory = await mkdtemp(path.join(tmpdir(), "openkals-reload-guard-e2e-"));
  const statePath = path.join(directory, "guard-state.json");
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  const reloadRequests = observePluginReloadRequests(page);
  const fallbackReason = "Factory cannot reload right now. Check again to see whether it is ready.";

  try {
    await writeReloadGuardFixture(directory, statePath);
    await writeFile(statePath, JSON.stringify({ ok: false, message: null, blockers: [] }));
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    expect(await client.invokePluginRpc("software-factory", "plugin.reload.guard", {})).toEqual({
      ok: false,
      message: null,
      blockers: [],
    });

    await gotoAppShell(page);
    await openPluginSettings(page);
    await expect(page.getByLabel("software-factory running")).toBeVisible();
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(page.getByText("Reload blocked", { exact: true })).toBeVisible();
    await expect(page.getByText(fallbackReason, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
    await expect(page.getByTestId("plugin-reload-confirm")).toHaveCount(0);
    expect(reloadRequests()).toBe(0);
    const blockedScreenshot = testInfo.outputPath("reload-guard-null-reason-blocked.png");
    await page.screenshot({ path: blockedScreenshot });
    await testInfo.attach("reload-guard-null-reason-blocked", {
      path: blockedScreenshot,
      contentType: "image/png",
    });

    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText(fallbackReason, { exact: true })).toBeVisible();
    await expect(page.getByTestId("plugin-reload-confirm")).toHaveCount(0);
    expect(reloadRequests()).toBe(0);

    await writeFile(statePath, JSON.stringify({ ok: true, message: null, blockers: [] }));
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("Ready to reload", { exact: true })).toBeVisible();
    await expect(page.getByText(fallbackReason, { exact: true })).toHaveCount(0);
    expect(reloadRequests()).toBe(0);

    await page.getByTestId("plugin-reload-confirm").click();
    await expect(page.getByText("Reloaded software-factory", { exact: true })).toBeVisible();
    await expect.poll(reloadRequests).toBe(1);
  } finally {
    await client.removePlugin("software-factory").catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    await client.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test("switching Settings hosts discards a pending Factory reload guard result (contract fixture)", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  expect(getE2EDaemonPort()).not.toBe("6767");
  const primaryServerId = getServerId();
  const secondaryHost = await startIsolatedHostDaemon("si15-reload-guard-secondary");
  expect(secondaryHost.port).not.toBe(6767);
  const primaryDirectory = await mkdtemp(path.join(tmpdir(), "openkals-guard-host-a-"));
  const secondaryDirectory = await mkdtemp(path.join(tmpdir(), "openkals-guard-host-b-"));
  const primaryStatePath = path.join(primaryDirectory, "guard-state.json");
  const secondaryStatePath = path.join(secondaryDirectory, "guard-state.json");
  const startedPath = path.join(primaryDirectory, "guard-started");
  const releasePath = path.join(primaryDirectory, "guard-release");
  const primaryClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const secondaryClient = await connectNewWorkspaceDaemonClient({
    port: secondaryHost.port,
    ownProjects: false,
  });
  const primaryPrevious = await primaryClient.getDaemonConfig();
  const secondaryPrevious = await secondaryClient.getDaemonConfig();
  const reloadRequests = observePluginReloadRequests(page);
  const guardResponses = observeFactoryGuardResponses(page);

  try {
    await writeReloadGuardFixture(primaryDirectory, primaryStatePath, {
      startedPath,
      releasePath,
    });
    await writeReloadGuardFixture(secondaryDirectory, secondaryStatePath);
    await writeFile(primaryStatePath, JSON.stringify({ ok: true, message: null, blockers: [] }));
    await writeFile(secondaryStatePath, JSON.stringify({ ok: true, message: null, blockers: [] }));
    await primaryClient.patchDaemonConfig({ pluginsEnabled: true });
    await secondaryClient.patchDaemonConfig({ pluginsEnabled: true });
    await primaryClient.installDirectoryPlugin(primaryDirectory);
    await secondaryClient.installDirectoryPlugin(secondaryDirectory);

    await gotoAppShell(page);
    await addConnectedHostAndReload(page, {
      serverId: secondaryHost.serverId,
      label: "Reload guard host B",
      port: secondaryHost.port,
      primaryLabel: "Reload guard host A",
    });
    await openPluginSettings(page);
    await page.getByTestId("settings-host-picker").click();
    await expect(
      page.getByTestId(`settings-host-picker-item-${secondaryHost.serverId}`),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("software-factory running")).toBeVisible();

    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect.poll(() => existsSync(startedPath)).toBe(true);

    await selectSettingsHost(page, secondaryHost.serverId);
    await expect(page).toHaveURL(new RegExp(`/settings/hosts/${secondaryHost.serverId}/plugins`));
    await expect(page.getByLabel("software-factory running")).toBeVisible();
    await writeFile(releasePath, "released");
    await guardResponses.waitForOne();
    await flushRendererFrames(page);

    await expect(page.getByText("Ready to reload", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("plugin-reload-confirm")).toHaveCount(0);
    const hostBScreenshot = testInfo.outputPath("reload-guard-host-b-after-a-result.png");
    await page.screenshot({ path: hostBScreenshot });
    await testInfo.attach("reload-guard-host-b-after-a-result", {
      path: hostBScreenshot,
      contentType: "image/png",
    });

    await selectSettingsHost(page, primaryServerId);
    await expect(page).toHaveURL(new RegExp(`/settings/hosts/${primaryServerId}/plugins`));
    await expect(page.getByLabel("software-factory running")).toBeVisible();
    await flushRendererFrames(page);
    await expect(page.getByText("Ready to reload", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("plugin-reload-confirm")).toHaveCount(0);
    expect(reloadRequests()).toBe(0);
    const hostAScreenshot = testInfo.outputPath("reload-guard-host-a-after-return.png");
    await page.screenshot({ path: hostAScreenshot });
    await testInfo.attach("reload-guard-host-a-after-return", {
      path: hostAScreenshot,
      contentType: "image/png",
    });
  } finally {
    await writeFile(releasePath, "released").catch(() => undefined);
    for (const [name, home] of [
      ["reload-guard-host-a-daemon-log", process.env.E2E_OPENKALS_HOME],
      ["reload-guard-host-b-daemon-log", secondaryHost.openkalsHome],
    ] as const) {
      if (!home) continue;
      const logPath = path.join(home, "daemon.log");
      const log = await readFile(logPath, "utf8").catch(() => null);
      if (log) {
        const artifactPath = testInfo.outputPath(`${name}.log`);
        await writeFile(artifactPath, log);
        await testInfo.attach(name, { path: artifactPath, contentType: "text/plain" });
      }
    }
    await primaryClient.removePlugin("software-factory").catch(() => undefined);
    await secondaryClient.removePlugin("software-factory").catch(() => undefined);
    await primaryClient.patchDaemonConfig({
      pluginsEnabled: primaryPrevious.config.pluginsEnabled ?? false,
    });
    await secondaryClient.patchDaemonConfig({
      pluginsEnabled: secondaryPrevious.config.pluginsEnabled ?? false,
    });
    await primaryClient.close().catch(() => undefined);
    await secondaryClient.close().catch(() => undefined);
    await secondaryHost.close().catch(() => undefined);
    await rm(primaryDirectory, { recursive: true, force: true });
    await rm(secondaryDirectory, { recursive: true, force: true });
  }
});
