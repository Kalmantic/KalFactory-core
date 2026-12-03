import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const BLANK_REASON = "Add a short goal so the Factory knows what to build.";
const CELLS = [
  { name: "wide-light", width: 1280, height: 800, theme: "light", fontSize: 14 },
  { name: "wide-dark", width: 1280, height: 800, theme: "dark", fontSize: 14 },
  { name: "near-breakpoint-light", width: 800, height: 800, theme: "light", fontSize: 14 },
  { name: "compact-light", width: 390, height: 844, theme: "light", fontSize: 14 },
  { name: "compact-dark", width: 390, height: 844, theme: "dark", fontSize: 14 },
  { name: "compact-dark-high-text", width: 390, height: 844, theme: "dark", fontSize: 21 },
] as const;

function sourceRevision(root: string) {
  return {
    head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    status: execFileSync("git", ["status", "--short"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter(Boolean),
  };
}

function observeLaunchRequests(page: Page) {
  const requests: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown; pluginId?: unknown; method?: unknown };
        };
        const message = envelope.type === "session" ? envelope.message : null;
        if (
          message?.type === "plugin.rpc.invoke.request" &&
          message.pluginId === FACTORY_PLUGIN_ID &&
          (message.method === "factory.intake.build_now" ||
            message.method === "factory.intake.prepare")
        ) {
          requests.push(String(message.method));
        }
      } catch {
        // Non-JSON WebSocket frames do not carry plugin RPC requests.
      }
    });
  });
  return requests;
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: file, fullPage: true });
  return {
    file,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

test("Just build explains a blank goal without creating a Factory", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const pluginRoot = pairedFactoryPluginRoot();
  const seeded = await seedWorkspace({ repoPrefix: "factory-just-build-reason-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const originalConfig = await client.getDaemonConfig();
  const parentDirectory = testInfo.outputPath("disposable-project-parent");
  await mkdir(parentDirectory, { recursive: true });
  const launchRequests = observeLaunchRequests(page);
  const screenshots: Array<Awaited<ReturnType<typeof capture>>> = [];
  const states: Array<{ cell: string; state: string; reasonId: string }> = [];
  let workspacesBefore = -1;
  let projectsBefore = -1;

  try {
    expect(Number(getE2EDaemonPort())).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    workspacesBefore = (await client.fetchWorkspaces()).entries.length;
    projectsBefore = (await client.listProjects()).projects.length;

    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.getByTestId("sidebar-new").click();
    await page.getByTestId("plugin-sidebar-software-factory-factory").click();
    await expect(page.getByTestId("factory-new-default")).toBeVisible({ timeout: 30_000 });

    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.emulateMedia({ colorScheme: cell.theme });
      await page.evaluate(
        ({ key, fontSize }) => {
          const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
          localStorage.setItem(
            key,
            JSON.stringify({ ...current, theme: "auto", uiBaseFontSize: fontSize }),
          );
        },
        { key: APP_SETTINGS_KEY, fontSize: cell.fontSize },
      );
      await page.reload();

      const root = page.getByTestId("factory-new-default").filter({ visible: true }).first();
      await expect(root).toBeVisible({ timeout: 30_000 });
      await root.getByRole("textbox", { name: "Project name" }).fill("JustBuildReason");
      await root.getByRole("textbox", { name: "Save in" }).fill(parentDirectory);
      const goal = root.getByRole("textbox", { name: "Factory goal" });
      const build = root.getByTestId("factory-just-build");
      const reason = root.getByTestId("factory-just-build-reason");

      await goal.fill("   ");
      await expect(build).toBeDisabled();
      await expect(reason).toHaveText(BLANK_REASON);
      await expect(reason).toBeVisible();
      const reasonId = await reason.getAttribute("id");
      if (!reasonId) throw new Error("Just build reason has no accessible ID");
      expect(reasonId).toMatch(/^\S+$/);
      await expect(build).toHaveAttribute("aria-describedby", reasonId);
      await expect(build).toHaveAccessibleDescription(BLANK_REASON);
      await reason.scrollIntoViewIfNeeded();
      await expect(reason).toBeInViewport();
      const reasonBounds = await reason.boundingBox();
      const actionBounds = await build.boundingBox();
      if (!reasonBounds || !actionBounds) throw new Error("Just build footer is not measurable");
      expect(reasonBounds.x).toBeGreaterThanOrEqual(0);
      expect(reasonBounds.x + reasonBounds.width).toBeLessThanOrEqual(cell.width + 1);
      expect(actionBounds.x).toBeGreaterThanOrEqual(0);
      expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(cell.width + 1);
      await build.click({ force: true });
      expect(launchRequests).toEqual([]);
      states.push({ cell: cell.name, state: "blank", reasonId });
      screenshots.push(await capture(page, testInfo, `${cell.name}-blank`));
      const authorityCopy = root.getByText(
        "Just build authorizes local work only, not purchases, deployment or publication.",
        { exact: true },
      );
      const authorityBounds = await authorityCopy.boundingBox();
      if (!authorityBounds) throw new Error("Just build authority copy is not measurable");
      expect(authorityBounds.width, `authority copy in ${cell.name}`).toBeGreaterThanOrEqual(160);

      await goal.fill("Build a small status board for a local team");
      await expect(build).toBeEnabled();
      await expect(reason).toHaveCount(0);
      await expect(build).not.toHaveAttribute("aria-describedby", reasonId);
      states.push({ cell: cell.name, state: "ready", reasonId: "" });
      screenshots.push(await capture(page, testInfo, `${cell.name}-ready`));

      await goal.clear();
      await expect(build).toBeDisabled();
      await expect(reason).toHaveText(BLANK_REASON);
      await expect(build).toHaveAccessibleDescription(BLANK_REASON);
      await build.click({ force: true });
      expect(launchRequests).toEqual([]);
      states.push({ cell: cell.name, state: "cleared", reasonId });
    }

    const workspacesAfter = (await client.fetchWorkspaces()).entries.length;
    const projectsAfter = (await client.listProjects()).projects.length;
    const directoryEntries = await readdir(parentDirectory);
    expect(workspacesAfter).toBe(workspacesBefore);
    expect(projectsAfter).toBe(projectsBefore);
    expect(directoryEntries).toEqual([]);
    expect(launchRequests).toEqual([]);

    const daemonHome = process.env.E2E_OPENKALS_HOME;
    const retainedDaemonLog = daemonHome ? testInfo.outputPath("isolated-daemon.log") : null;
    if (daemonHome && retainedDaemonLog) {
      await writeFile(retainedDaemonLog, await readFile(path.join(daemonHome, "daemon.log")));
    }
    await writeFile(
      testInfo.outputPath("just-build-reason-boundary.json"),
      JSON.stringify(
        {
          outcome: "passed",
          host: sourceRevision(path.resolve(process.cwd(), "../..")),
          plugin: sourceRevision(pluginRoot),
          isolatedDaemon: { port: Number(getE2EDaemonPort()), home: daemonHome ?? null },
          blockedDeveloperPort6767: true,
          launchRequests,
          workspaces: { before: workspacesBefore, after: workspacesAfter },
          projects: { before: projectsBefore, after: projectsAfter },
          disposableProjectParentEntries: directoryEntries,
          states,
          screenshots,
          retainedDaemonLog,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: originalConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await seeded.cleanup().catch(() => undefined);
  }
});
