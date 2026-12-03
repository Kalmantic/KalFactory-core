import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createRequire } from "node:module";
import type { Locator, Page } from "@playwright/test";
import { DaemonClient } from "../../client/src/daemon-client.ts";
const require = createRequire(import.meta.url);
const { factoryPermissionPluginSource } =
  require("../../app/e2e/support/helpers/factory-permission-panel.ts") as typeof import("../../app/e2e/support/helpers/factory-permission-panel.ts");
const { closeMobileAgentSidebar } =
  require("../../app/e2e/support/helpers/sidebar.ts") as typeof import("../../app/e2e/support/helpers/sidebar.ts");
const { smokePackagedDesktopApp } = require("./packaged-app-smoke.js");
const execute = promisify(execFile);
const candidateAppPath = process.argv[2] ?? "";
const evidence = process.argv[3] ?? "";
assert.ok(path.isAbsolute(candidateAppPath) && path.isAbsolute(evidence));
await mkdir(evidence, { recursive: true });
process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR = evidence;
process.env.OPENKALS_DESKTOP_SMOKE_CAPTURE_IDENTITY = "1";
delete process.env.OPENKALS_DESKTOP_SMOKE_START_CHAT;
const factoryId = "factory_permission_mounted";
const stationId = "station_checker";
const phases: unknown[] = [];
interface SmokeContext {
  appPath: string;
  env: NodeJS.ProcessEnv & { OPENKALS_HOME: string; OPENKALS_LISTEN: string };
}
interface ConnectedSmokeContext extends SmokeContext {
  page: Page;
  serverId: string;
}
async function until(check: () => Promise<boolean>, label: string, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await pause(100);
  }
  throw new Error(`Timed out: ${label}`);
}
async function paint(station: Locator) {
  await until(
    async () =>
      (await station.evaluate((node: Element) => {
        let opacity = 1;
        for (let element: Element | null = node; element; element = element.parentElement)
          opacity *= Number(getComputedStyle(element).opacity);
        return opacity;
      })) === 1,
    "station modal paint",
  );
}
await smokePackagedDesktopApp({
  appPath: candidateAppPath,
  async prepareDaemon({ appPath, env }: SmokeContext) {
    assert.match(path.basename(env.OPENKALS_HOME), /^openkals-smoke-daemon-home-/);
    assert.ok(
      env.OPENKALS_LISTEN.startsWith("127.0.0.1:") && !env.OPENKALS_LISTEN.endsWith(":6767"),
    );
    const resources = path.join(appPath, "Contents/Resources");
    const plugins = ["software-factory", "profiler", "linear"].map(
      (id) =>
        [
          id,
          { source: "directory", path: path.join(resources, "plugins", id), enabled: true },
        ] as const,
    );
    // Prestarting bypasses desktop startup's config seed. Apply that seed before
    // the daemon reads it so this fixture exposes the packaged run modes too.
    const configPath = path.join(env.OPENKALS_HOME, "config.json");
    const configuration = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      configPath,
      JSON.stringify({
        ...configuration,
        pluginsEnabled: true,
        plugins: Object.fromEntries(plugins),
      }),
    );
    const helper = path.join(
      appPath,
      "Contents/Frameworks/open-Factory Helper.app/Contents/MacOS/open-Factory Helper",
    );
    const runner = path.join(resources, "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js");
    const cli = path.join(resources, "app.asar/node_modules/@openkals/cli/dist/index.js");
    const started = await execute(
      helper,
      [
        "--disable-warning=DEP0040",
        runner,
        "node-script",
        cli,
        "daemon",
        "start",
        "--home",
        env.OPENKALS_HOME,
        "--listen",
        env.OPENKALS_LISTEN,
        "--no-relay",
        "--no-mcp",
        "--no-inject-mcp",
      ],
      {
        env: {
          ...env,
          ELECTRON_RUN_AS_NODE: "1",
          OPENKALS_NODE_ENV: "development",
          OPENKALS_DESKTOP_MANAGED: "1",
          OPENKALS_CLI: path.join(resources, "bin/openkals"),
          OPENKALS_WEB_UI_ENABLED: "false",
          OPENKALS_BUNDLED_PLUGIN_PATHS: plugins
            .map(([, plugin]) => plugin.path)
            .join(path.delimiter),
          OPENWIKI_BIN: path.join(resources, "openwiki/node_modules/openwiki/dist/cli/cli.js"),
          OPENWIKI_NODE: path.join(appPath, "Contents/MacOS/open-Factory"),
        },
        timeout: 90000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    await writeFile(
      path.join(evidence, "packaged-dev-daemon-start.txt"),
      started.stdout + started.stderr,
    );
  },
  async additionalSmoke({ appPath, env, page, serverId }: ConnectedSmokeContext) {
    const client = new DaemonClient({
      url: `ws://${env.OPENKALS_LISTEN}/ws`,
      clientId: "mounted-permission-proof",
      clientType: "cli",
      appVersion: require("../package.json").version,
    });
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-mounted-permissions-"));
    let projectId: string | null = null;
    try {
      await client.connect();
      await client.fetchAgents({ subscribe: { subscriptionId: "mounted-permission-proof" } });
      const models = await client.listProviderModels("mock");
      assert.ok(
        models.models?.some((model) => model.id === "ten-second-stream"),
        "Packaged development-configured daemon must retain the scripted provider",
      );
      const workspace = await client.createWorkspace({
        source: { kind: "directory", path: cwd },
        title: "Permission smoke",
      });
      assert.equal(workspace.error, null);
      assert.ok(workspace.workspace);
      const workspaceId = workspace.workspace.id;
      projectId = workspace.workspace.projectId;
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const width of [1280, 390]) {
        const pluginId = `mounted-station-permissions-${width}`;
        const directory = path.join(cwd, pluginId);
        await mkdir(directory);
        const resolutions: string[] = [];
        const agent = await client.createAgent({
          provider: "mock",
          cwd,
          workspaceId,
          title: "Checker",
          model: "ten-second-stream",
          modeId: "load-test",
          initialPrompt: "Emit synthetic tool permission.",
          featureValues: { mockPermissionReplyRejections: width === 1280 ? 1 : 0 },
          labels: {
            "openkals.factory.id": factoryId,
            "openkals.factory.station": stationId,
            "openkals.factory.generation": "2",
          },
        });
        const unsubscribe = client.on((event) => {
          if (event.type === "agent_permission_resolved" && event.agentId === agent.id)
            resolutions.push(event.resolution.behavior);
        });
        try {
          await until(
            async () =>
              ((await client.fetchAgent({ agentId: agent.id }))?.agent.pendingPermissions.length ??
                0) === 1,
            "scripted permission request",
          );
          await writeFile(
            path.join(directory, "openkals-plugin.json"),
            JSON.stringify({ id: pluginId }),
          );
          await writeFile(
            path.join(directory, "index.tsx"),
            factoryPermissionPluginSource({
              agentId: agent.id,
              workspaceId,
              cwd,
              stale: width === 390,
              factoryId,
              stationId,
              factorySourceRoot: path.join(
                appPath,
                "Contents/Resources/plugins/software-factory/src",
              ),
            }),
          );
          await client.installDirectoryPlugin(directory);
          await page.setViewportSize({ width, height: 900 });
          await page.goto(
            `openkals://app/h/${encodeURIComponent(serverId)}/workspace/${encodeURIComponent(workspaceId)}`,
          );
          await page.getByTestId("workspace-tabs-row").filter({ visible: true }).waitFor();
          if (width === 390) {
            await page.getByRole("button", { name: /^(Expand sidebar|Open menu)$/ }).click();
            await page.getByTestId("sidebar-command-center-search").click();
          } else await page.keyboard.press("ControlOrMeta+k");
          const command = page.getByTestId("command-center-panel");
          await command.getByTestId("command-center-input").fill("Permission station");
          await command.getByRole("button", { name: "Permission station", exact: true }).click();
          await command.waitFor({ state: "hidden" });
          if (width === 390) await closeMobileAgentSidebar(page);
          await page
            .getByRole("button", { name: /Checker.*Needs your permission/i })
            .first()
            .click();
          const station = page.getByTestId("factory-station-permissions");
          await station.waitFor();
          if (width === 390) {
            await station.getByRole("alert").filter({ hasText: "agent has changed" }).waitFor();
            assert.equal(
              await station.getByRole("button", { name: "Accept", exact: true }).count(),
              0,
            );
            await paint(station);
            await page.screenshot({
              path: path.join(evidence, "mounted-permission-stale-390.png"),
            });
            await page.getByRole("button", { name: "Esc", exact: true }).click();
            await page.getByRole("button", { name: "Refresh station", exact: true }).click();
            await page
              .getByRole("button", { name: /Checker.*Needs your permission/i })
              .first()
              .click();
          }
          const permissions = station.getByTestId("embedded-agent-permissions");
          await permissions.getByText("Run harmless command", { exact: true }).waitFor();
          await paint(station);
          const bounds = await station.boundingBox();
          assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
          await page.screenshot({ path: path.join(evidence, `mounted-permission-${width}.png`) });
          const action = permissions.getByRole("button", {
            name: width === 1280 ? "Accept" : "Deny",
            exact: true,
          });
          await action.click();
          if (width === 1280) {
            await permissions.getByTestId("permission-response-error").waitFor();
            assert.equal(
              (await client.fetchAgent({ agentId: agent.id }))?.agent.pendingPermissions.length,
              1,
            );
            assert.deepEqual(resolutions, []);
            await page.screenshot({
              path: path.join(evidence, "mounted-permission-retry-1280.png"),
            });
            await action.click();
          }
          await station.getByTestId("agent-permissions-empty").waitFor();
          assert.equal(
            (await client.fetchAgent({ agentId: agent.id }))?.agent.pendingPermissions.length,
            0,
          );
          assert.deepEqual(resolutions, [width === 1280 ? "allow" : "deny"]);
          phases.push({
            width,
            agentId: agent.id,
            resolutions,
            staleGenerationBlocked: width === 390,
            failedReplyRetried: width === 1280,
          });
          console.log(`Exact mounted permission sheet ${width}px passed`);
          await page.getByRole("button", { name: "Esc", exact: true }).click();
        } finally {
          unsubscribe();
          await client.removePlugin(pluginId);
        }
      }
      await writeFile(
        path.join(evidence, "mounted-permission-receipt.json"),
        JSON.stringify(
          {
            passed: true,
            appPath,
            daemonSource:
              "exact packaged Helper/CLI/server, development configured for scripted provider; app uses normal existing-host attachment",
            daemonListen: env.OPENKALS_LISTEN,
            provider: "mock",
            permissionCasesPaidModelCalls: 0,
            factoryComponentsSource: path.join(
              appPath,
              "Contents/Resources/plugins/software-factory/src",
            ),
            phases,
            published: false,
            scope:
              "Actual packaged Factory WatchPane and host permission UI over real daemon RPCs; run metadata is an explicit scripted fixture, not a completed Factory run.",
          },
          null,
          2,
        ) + "\n",
      );
    } finally {
      try {
        if (projectId) await client.removeProject(projectId);
      } finally {
        await client.close();
        await rm(cwd, { recursive: true, force: true });
      }
    }
  },
});
