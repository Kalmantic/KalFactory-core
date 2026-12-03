import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { buildHostWorkspaceFactoryPanelRoute } from "@/utils/host-routes";
import { build } from "esbuild";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenter } from "../support/helpers/command-center";
import { getE2EDaemonPort, wsRoutePatternForPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { switchWorkspaceViaSidebar } from "../support/helpers/workspace-ui";

// Presentation proof only: real host UI and plugin runtime, synthetic schema-valid
// Factory DTOs. This does not start agents or prove orchestration/release behavior.
test.use({
  viewport: { width: 1440, height: 1000 },
  freshSidebarProfile: true,
  actionTimeout: 8_000,
});

interface Task {
  id: string;
  role: string;
  status: string;
  provider?: string;
  agentId?: string;
  agentActivity?: string;
}
interface Snapshot {
  factoryId: string;
  watch: { tasks: Task[] };
}
interface Envelope {
  type?: string;
  message?: {
    type?: string;
    requestId?: string;
    pluginId?: string;
    method?: string;
    payload?: { requestId?: string; output?: unknown };
  };
}

async function syntheticSnapshot(pluginRoot: string, pr: boolean): Promise<Snapshot> {
  const allSpecs = [
    ["discovery", "completed", 0],
    ["research", "completed", 0],
    ["design", "completed", 0],
    ["approach", "completed", 0],
    ["approachReview", "completed", 0],
    ["architecture", "completed", 0],
    ["architectureReview", "completed", 0],
    ["implementation", "failed", 55],
    ["integration", "queued", 20],
    ["checking", "queued", 30],
    ["documentation", "queued", 15],
    ["handoff", "queued", 10],
  ];
  const specs = pr
    ? allSpecs.filter(([role]) =>
        [
          "discovery",
          "approach",
          "approachReview",
          "implementation",
          "checking",
          "handoff",
        ].includes(String(role)),
      )
    : allSpecs;
  const source = `
    import { FactorySnapshotSchema } from ${JSON.stringify(path.join(pluginRoot, "src/projections/factory-snapshot.shared.ts"))};
    import { waitingForProviderDecision } from ${JSON.stringify(path.join(pluginRoot, "src/governor/decisions.shared.ts"))};
    const specs = ${JSON.stringify(specs)};
    const stationId = role => "station_" + role.toLowerCase();
    const tasks = [{ id: "station_governor", role: "governor", label: "Governor", status: "waiting", dependsOn: [], instructions: "Authorize the Factory plan. Inspect context before planning and preserve independent review gates." }, ...specs.map(([role, status], i) => ({
      id: stationId(role), role, label: role, status,
      provider: role === "checking" || role.endsWith("Review") ? "codex/gpt-6-sol" : "claude/claude-opus-5",
      dependsOn: [i === 0 ? "station_governor" : stationId(specs[i - 1][0])],
      ...(status === "queued" ? {} : { agentId: "fixture_" + role, agentActivity: status === "completed" ? "finished" : "error" })
    }))];
    const receipt = (source, target, digest, summary) => ({
      sourceStationId: stationId(source), targetStationId: stationId(target),
      sourceGeneration: 1, targetGeneration: 1, sourceKind: "contract",
      sourcePath: "docs/" + source + "-contract.md", sourceDigest: digest.repeat(64),
      targetAgentId: "fixture_" + target, targetProvider: target.endsWith("Review") ? "codex/gpt-6-sol" : "claude/claude-opus-5",
      targetAgentGeneration: 1, targetMessageId: "fixture_" + target + "_initial",
      acceptedAt: "2026-10-11T00:00:00.000Z", summary
    });
    export default FactorySnapshotSchema.parse({
      factoryId: "factory_syntheticfullhost", revision: 1, activityRevision: 1,
      retryActivityRevision: 1, status: "waiting_for_provider", plane: "watch",
      goal: ${JSON.stringify(pr ? "Add a ledger CSV export" : "Copy Linear and all its features")},
      mode: ${JSON.stringify(pr ? "pull_request" : "greenfield_product")}, engineAttached: true,
      activeStationId: "station_implementation", deliveryLabel: null,
      pendingDecision: waitingForProviderDecision({ category: "service", attempts: [] }),
      error: "Implementation failed: the model provider is unavailable. Checkpoint retained.",
      workEstimate: { overallMinutes: 130, remainingIfResumedMinutes: 130, basis: "observed", calculatedAt: "2026-10-11T00:00:00.000Z", stations: specs.map(([role, , minutes]) => ({ id: stationId(role), remainingMinutes: minutes })) },
      watch: { tasks, spans: [], routing: { decidedTeam: specs.map(([role]) => role), ran: specs.filter(([, status]) => status === "completed").map(([role]) => stationId(role)), why: "Synthetic presentation fixture; no providers executed" },
        handoffs: [receipt("discovery", ${JSON.stringify(pr ? "approach" : "research")}, "a", "Requirements and acceptance checks staged for the next station"), receipt(${JSON.stringify(pr ? "approachReview" : "architectureReview")}, "implementation", "b", "Independent review contract staged for Implementation"), receipt("approach", "approachReview", "c", "Proposed approach staged for independent Codex review")] }
    });`;
  const bundled = await build({
    stdin: { contents: source, resolveDir: pluginRoot },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
  });
  const module = { exports: {} as { default: Snapshot } };
  runInNewContext(bundled.outputFiles[0]!.text, { module, exports: module.exports });
  return module.exports.default;
}

function parseEnvelope(message: string | Buffer): Envelope | null {
  try {
    return JSON.parse(typeof message === "string" ? message : message.toString("utf8")) as Envelope;
  } catch {
    return null;
  }
}

async function interceptPresentationReads(page: Page, current: () => Snapshot) {
  const reads: string[] = [];
  const blocked: string[] = [];
  await page.routeWebSocket(wsRoutePatternForPort(getE2EDaemonPort()), (browserSocket) => {
    const daemonSocket = browserSocket.connectToServer();
    const pending = new Map<string, string>();
    browserSocket.onMessage((message) => {
      const request = parseEnvelope(message)?.message;
      if (request?.type === "plugin.rpc.invoke.request" && request.pluginId === FACTORY_PLUGIN_ID) {
        const method = String(request.method);
        if (
          ["factory.sidebar.summary", "factory.settings.get", "factory.station.plans.get"].includes(
            method,
          )
        ) {
          daemonSocket.send(message); // Existing host chrome reads use their real isolated daemon data.
          return;
        }
        if (
          ![
            "factory.preflight",
            "factory.snapshot",
            "factory.template.pending.get",
            "factory.station.controls.get",
          ].includes(method)
        ) {
          blocked.push(method);
          return; // Fail closed: visual checks may never trigger Factory mutation/provider work.
        }
        pending.set(String(request.requestId), method);
        reads.push(method);
      }
      daemonSocket.send(message);
    });
    daemonSocket.onMessage((message) => {
      const envelope = parseEnvelope(message);
      const response = envelope?.message;
      const id = response?.payload?.requestId;
      const method = id ? pending.get(id) : null;
      if (response?.type === "plugin.rpc.invoke.response" && response.payload && method) {
        pending.delete(id!);
        const snapshot = current();
        if (method === "factory.template.pending.get") {
          response.payload.output = { ok: true, code: null, message: null, pendingPackId: null };
        } else if (method === "factory.station.controls.get") {
          response.payload.output = {
            ok: true,
            code: null,
            message: null,
            snapshot: null,
            controls: snapshot.watch.tasks
              .filter((task) => task.provider)
              .map((task) => ({
                stationId: task.id,
                generation: 1,
                status: task.status,
                controlState: null,
                pauseError: null,
                provider: task.provider,
              })),
            providerOptions: ["claude/claude-opus-5", "codex/gpt-6-sol"],
          };
        } else {
          response.payload.output = {
            ok: true,
            code: null,
            message: null,
            snapshot,
            health: "valid",
            factoryIds: [snapshot.factoryId],
            primaryFactoryId: snapshot.factoryId,
            resume: "exact",
          };
        }
        browserSocket.send(JSON.stringify(envelope));
      } else browserSocket.send(message);
    });
  });
  return { reads, blocked };
}

test("full-host presentation fixture shows real sidebar, Factory panels and composer", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const port = getE2EDaemonPort();
  expect(port).not.toBe("6767");
  const pluginRoot = pairedFactoryPluginRoot();
  const artifactRoot =
    process.env.FACTORY_HOST_VISUAL_ARTIFACT_DIR || testInfo.outputPath("full-host-presentation");
  await mkdir(artifactRoot, { recursive: true });
  const workspace = await seedWorkspace({
    repoPrefix: "factory-squad-visual-",
    title: "Product Management App",
  });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  let current = await syntheticSnapshot(pluginRoot, false);
  const wire = await interceptPresentationReads(page, () => current);
  const screenshots: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
  });
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await workspace.client.setWorkspacePinned(workspace.workspaceId, true);
    await gotoAppShell(page);
    await expect(page.getByTestId("desktop-sidebar-mini-rail")).toBeVisible();
    await page.getByTestId("menu-button").filter({ visible: true }).click();
    const otherProjects = page.getByTestId("sidebar-other-projects-toggle");
    if (await otherProjects.isVisible()) await otherProjects.click();
    await switchWorkspaceViaSidebar({
      page,
      serverId: process.env.E2E_SERVER_ID!,
      workspaceId: workspace.workspaceId,
    });
    for (const cell of [
      { name: "new-build-wide", pr: false, width: 1440, height: 1000 },
      { name: "pr-wide", pr: true, width: 1440, height: 1000 },
      { name: "pr-compact", pr: true, width: 390, height: 844 },
    ]) {
      current = await syntheticSnapshot(pluginRoot, cell.pr);
      // Open both production panel contributions using the real command center.
      await page.setViewportSize({ width: 1440, height: 1000 });
      const command = await openCommandCenter(page);
      const label = cell.pr ? "Work a PR" : "Open Factory";
      await command.getByTestId("command-center-input").fill(label);
      await command.getByRole("button", { name: label, exact: true }).click();
      await expect(command).not.toBeVisible();
      await expect(
        page.getByTestId("factory-action-strip").filter({ visible: true }),
      ).toContainText("Creator Kai");
      const estimateRequest = page
        .getByTestId("factory-overall-estimate-request")
        .filter({ visible: true });
      if (await estimateRequest.isVisible()) await estimateRequest.click();
      await expect(
        page.getByTestId("factory-overall-estimate").filter({ visible: true }),
      ).toContainText("2h 10m");
      await page.setViewportSize({ width: cell.width, height: cell.height });
      await page.mouse.move(cell.width - 20, 100);
      // The responsive header mounts its own estimate control. Exercise that
      // actual compact control rather than inheriting the wide-mode assertion.
      if (await estimateRequest.isVisible()) await estimateRequest.click();
      await expect(
        page.getByTestId("factory-overall-estimate").filter({ visible: true }),
      ).toContainText("2h 10m");
      await expect(
        page.getByTestId("factory-overall-estimate").filter({ visible: true }),
      ).toContainText("estimate paused");
      await expect(
        page.getByTestId("factory-floor-composer").filter({ visible: true }),
      ).toBeVisible();
      await expect(
        page.getByTestId("factory-composer-unavailable").filter({ visible: true }),
      ).toHaveText("No agent is ready yet. Your draft is saved.");
      const squadDraft = page
        .getByPlaceholder("Draft a message for your squad…")
        .filter({ visible: true });
      await expect(squadDraft).toBeEditable();
      await squadDraft.fill("Keep the export accessible");
      await expect(squadDraft).toHaveValue("Keep the export accessible");
      await page.evaluate(async () => {
        await document.fonts.ready;
        const banner =
          document.getElementById("synthetic-factory-visual-banner") ||
          document.createElement("div");
        banner.id = "synthetic-factory-visual-banner";
        banner.textContent = "SYNTHETIC DTOs · REAL HOST UI · PRESENTATION ONLY";
        banner.style.cssText =
          "position:fixed;bottom:2px;right:8px;z-index:9999;font:10px monospace;color:#6b6b6b;background:#ffffffdd;padding:3px 6px;pointer-events:none";
        document.body.appendChild(banner);
      });
      const observed = await page.evaluate(() => {
        const leafFont = (id: string) => {
          const element = [...document.querySelectorAll(`[data-testid="${id}"]`)].find(
            (node) => node.getBoundingClientRect().width > 0,
          );
          const text =
            element &&
            [element, ...element.querySelectorAll("*")].find(
              (node) => node.childElementCount === 0 && node.textContent?.trim(),
            );
          return text ? getComputedStyle(text).fontFamily : null;
        };
        return {
          uiFont: leafFont("factory-goal-hero"),
          dataFont: leafFont("factory-term-provider-station_implementation"),
          fontsLoaded: ["Instrument Sans", "IBM Plex Mono"].every((family) =>
            document.fonts.check(`14px "${family}"`),
          ),
          composerText: document.querySelector('[data-testid="factory-floor-composer"]')
            ?.textContent,
          railWidth: document
            .querySelector('[data-testid="desktop-sidebar-mini-rail"]')
            ?.getBoundingClientRect().width,
          tabs: [...document.querySelectorAll('[role="tab"]')].map((node) => node.textContent),
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(observed.fontsLoaded).toBe(true);
      expect(observed.uiFont).toContain("Instrument Sans");
      expect(observed.dataFont).toContain("IBM Plex Mono");
      expect(observed.overflow).toBeLessThanOrEqual(1);
      if (cell.width > 1000) expect(observed.railWidth).toBe(56);
      const screenshot = path.join(artifactRoot, `${cell.name}.png`);
      await page.screenshot({ path: screenshot, fullPage: true });
      screenshots.push({
        cell,
        screenshot,
        observed,
        sha256: createHash("sha256")
          .update(await readFile(screenshot))
          .digest("hex"),
      });
      if (cell.width < 500) {
        await page
          .getByTestId("factory-term-header-station_implementation")
          .filter({ visible: true })
          .scrollIntoViewIfNeeded();
        const stationScreenshot = path.join(artifactRoot, `${cell.name}-stations.png`);
        await page.screenshot({ path: stationScreenshot, fullPage: true });
        screenshots.push({
          cell,
          screenshot: stationScreenshot,
          scope: "Compact station cards after real scroll",
          sha256: createHash("sha256")
            .update(await readFile(stationScreenshot))
            .digest("hex"),
        });
      }
    }
    expect(wire.blocked).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        [
          "factory-ui.client.tsx",
          "factory-panes.client.tsx",
          "factory-floor-kit.client.tsx",
          "factory-context-board.client.tsx",
          "factory-context-board.shared.ts",
        ].map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, "src", file)))
            .digest("hex"),
        ]),
      ),
    );
    await writeFile(
      path.join(artifactRoot, "full-host-presentation-audit.json"),
      JSON.stringify(
        {
          scope:
            "Synthetic schema-valid Factory RPC DTOs rendered by actual host sidebar/workspace/plugin/composer UI. No agents executed; not orchestration E2E or release proof.",
          daemonPort: port,
          hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
          pluginRevision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: pluginRoot,
            encoding: "utf8",
          }).trim(),
          sourceHashes,
          screenshots,
          wire,
          errors,
        },
        null,
        2,
      ),
    );
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close();
    await workspace.cleanup();
  }
});

for (const width of [1440, 390]) {
  test(`Factory draft survives unavailable stations, reload and replacement at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    expect(getE2EDaemonPort()).not.toBe("6767");
    const pluginRoot = pairedFactoryPluginRoot();
    const artifactRoot = process.env.FACTORY_DRAFT_ARTIFACT_DIR
      ? path.join(process.env.FACTORY_DRAFT_ARTIFACT_DIR, String(width))
      : testInfo.outputPath("draft-recovery");
    await mkdir(artifactRoot, { recursive: true });
    const workspace = await seedWorkspace({
      repoPrefix: "factory-draft-recovery-",
      title: "Draft recovery",
    });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const current = await syntheticSnapshot(pluginRoot, false);
    await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Unrelated project chat",
    });
    for (const task of current.watch.tasks) if (task.agentId) task.agentActivity = "closed";
    const wire = await interceptPresentationReads(page, () => current);
    const sent: Array<{ agentId: string; text: string }> = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", (frame) => {
        const request = parseEnvelope(frame.payload)?.message;
        if (request?.type === "send_agent_message_request")
          sent.push(request as unknown as { agentId: string; text: string });
      }),
    );
    const draft = "Keep my exact repair instructions and continue the Factory.";
    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
      await workspace.client.setWorkspacePinned(workspace.workspaceId, true);
      await page.goto(
        buildHostWorkspaceFactoryPanelRoute(
          process.env.E2E_SERVER_ID!,
          workspace.workspaceId,
          "factory-floor",
        ),
      );
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      const floor = page.getByTestId("factory-floor-composer").filter({ visible: true });
      const input = floor.locator("textarea[data-composer-input]");
      await expect(input).toBeEditable();
      await expect(
        page.getByTestId("factory-composer-unavailable").filter({ visible: true }),
      ).toHaveCount(0);
      await input.fill(draft);
      // A checkpoint written by the actual app, before testing cold plugin binding.
      await expect
        .poll(() => page.evaluate((text) => JSON.stringify(localStorage).includes(text), draft))
        .toBe(true);
      await page.reload();
      await expect(input).toHaveValue(draft);
      await expect(
        page.getByTestId("factory-composer-unavailable").filter({ visible: true }),
      ).toHaveCount(0);
      await page.screenshot({
        path: path.join(artifactRoot, "restored-before-station.png"),
        fullPage: true,
      });

      const agent = await workspace.client.createAgent({
        provider: "mock",
        model: "ten-second-stream",
        modeId: "load-test",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Replacement station",
        featureValues: { mockAssistantResponse: "Repair instructions received." },
        labels: { "openkals.factory.id": current.factoryId, "openkals.factory.role": "governor" },
      });
      Object.assign(current.watch.tasks[0]!, { agentId: agent.id, agentActivity: "idle" });
      // Once bound, this is the normal agent composer, with its own canonical draft key.
      await expect(floor.getByRole("button", { name: /Select model \(Mock/ })).toBeVisible({
        timeout: 30_000,
      });
      await expect
        .poll(() => input.getAttribute("placeholder"))
        .not.toBe("Draft a message for your squad…");
      await expect(input).toHaveValue(draft);
      if (width === 390)
        await floor.getByRole("button", { name: "Send message", exact: true }).click();
      else await input.press("Enter");
      await expect
        .poll(() => sent.filter((message) => message.agentId === agent.id))
        .toHaveLength(1);
      expect(JSON.stringify(sent[0])).toContain(draft);
      await expect(input).toHaveValue("");
      await page.screenshot({
        path: path.join(artifactRoot, "replacement-message-sent.png"),
        fullPage: true,
      });
      expect(wire.blocked).toEqual([]);
      await writeFile(
        path.join(artifactRoot, "draft-recovery-receipt.json"),
        JSON.stringify(
          {
            passed: true,
            width,
            daemonPort: getE2EDaemonPort(),
            scope:
              "Real host/plugin UI and draft persistence with synthetic saved Factory DTOs and one built-in mock station; no external inference or Factory orchestration proof.",
            pluginRoot,
            agentId: agent.id,
            draft,
            sent,
            wire,
          },
          null,
          2,
        ),
      );
    } finally {
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close();
      await workspace.cleanup();
    }
  });
}
