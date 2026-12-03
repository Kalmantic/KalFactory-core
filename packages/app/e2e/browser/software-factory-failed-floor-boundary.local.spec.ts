import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { expect, metroTest as test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import {
  FACTORY_PLUGIN_ID,
  archiveFactoryForCleanup,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";

const WIDE = { width: 1280, height: 900 };
const COMPACT = { width: 390, height: 844 };
const VISUAL_CELLS = [
  { name: "wide-light", theme: "light", viewport: WIDE, fontSize: 14, grayscale: false },
  {
    name: "wide-dark-high-text",
    theme: "dark",
    viewport: WIDE,
    fontSize: 21,
    grayscale: false,
  },
  { name: "compact-light", theme: "light", viewport: COMPACT, fontSize: 14, grayscale: false },
  {
    name: "compact-dark-grayscale",
    theme: "dark",
    viewport: COMPACT,
    fontSize: 21,
    grayscale: true,
  },
] as const;
type VisualCellName = (typeof VISUAL_CELLS)[number]["name"];

interface FactorySnapshot {
  factoryId: string;
  revision: number;
  status: string;
  goal?: string;
  activityRevision?: number;
  linkedFromFactoryId?: string | null;
  error?: string | null;
  pendingDecision?: { id?: string; options?: Array<{ id?: string; label?: string }> } | null;
  workEstimate?: { overallMinutes: number | null; remainingIfResumedMinutes?: number | null };
  watch?: {
    tasks?: Array<{ id?: string; status?: string; agentActivity?: string; agentId?: string }>;
  };
}

interface FactoryRpcResult {
  ok?: boolean;
  snapshot?: FactorySnapshot;
}

interface FailedProjection {
  factoryId: string;
  revision: number;
  status: string;
  decision: string | undefined;
  retry: string | undefined;
  stop: string | undefined;
  discovery: string | undefined;
  activity: string | undefined;
  agentId: string | undefined;
  error: string | null | undefined;
}

function failedProjection(snapshot: FactorySnapshot): FailedProjection {
  const discovery = snapshot.watch?.tasks?.find((task) => task.id === "station_discovery");
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    status: snapshot.status,
    decision: snapshot.pendingDecision?.id,
    retry: snapshot.pendingDecision?.options?.find((option) => option.id === "retry")?.label,
    stop: snapshot.pendingDecision?.options?.find((option) => option.id === "stop")?.label,
    discovery: discovery?.status,
    activity: discovery?.agentActivity,
    agentId: discovery?.agentId,
    error: snapshot.error,
  };
}

function publicFailureProjection(snapshot: FactorySnapshot | null, scenario: FailureScenario) {
  const discovery = snapshot?.watch?.tasks?.find((task) => task.id === "station_discovery");
  const base = {
    status: snapshot?.status,
    decision: snapshot?.pendingDecision?.id,
    retry: snapshot?.pendingDecision?.options?.find((option) => option.id === "retry")?.label,
    discovery: discovery?.status,
    activity: discovery?.agentActivity,
    error: snapshot?.error,
  };
  return scenario === "provider-stalled"
    ? {
        ...base,
        stop: snapshot?.pendingDecision?.options?.find((option) => option.id === "stop")?.label,
        agentId: discovery?.agentId,
      }
    : base;
}

async function actionViewportBox(
  page: Page,
  action: ReturnType<Page["getByRole"]>,
  label: string,
  cell: string,
) {
  await expect(action).toBeInViewport({ ratio: 1 });
  const box = await action.boundingBox();
  const viewport = page.viewportSize();
  if (
    !box ||
    !viewport ||
    box.x < 0 ||
    box.y < 0 ||
    box.x + box.width > viewport.width ||
    box.y + box.height > viewport.height
  )
    throw new Error(`${label} is not fully in viewport for ${cell}`);
  return box;
}

function observeFactoryCommands(page: Page) {
  const commands: Array<{ factoryId: string; kind: string; id: string }> = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: unknown;
        };
        const message = (envelope.type === "session" ? envelope.message : envelope) as {
          type?: unknown;
          pluginId?: unknown;
          method?: unknown;
          input?: { factoryId?: unknown; command?: { id?: unknown; kind?: unknown } };
        };
        if (
          message.type !== "plugin.rpc.invoke.request" ||
          message.pluginId !== FACTORY_PLUGIN_ID ||
          message.method !== "factory.command"
        )
          return;
        commands.push({
          factoryId: String(message.input?.factoryId),
          kind: String(message.input?.command?.kind),
          id: String(message.input?.command?.id),
        });
      } catch {
        // Non-JSON WebSocket frames do not carry plugin RPC requests.
      }
    });
  });
  return commands;
}

function sourceHash(file: string): Promise<string> {
  return readFile(file).then((content) => createHash("sha256").update(content).digest("hex"));
}

function errorDetail(error: unknown): string | null {
  if (error === null) return null;
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

function discoveryFailureTurns(turns: readonly string[]): number {
  return turns.filter(
    (turn) => turn.startsWith("# Product discovery") && turn.includes("emit a turn failure"),
  ).length;
}

async function seedAppearance(page: Page, input: (typeof VISUAL_CELLS)[number]) {
  await page.setViewportSize(input.viewport);
  await page.emulateMedia({ colorScheme: input.theme, reducedMotion: "reduce" });
  await page.addInitScript(({ theme, fontSize }) => {
    const current = JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}") as Record<
      string,
      unknown
    >;
    localStorage.setItem(
      "@openkals:app-settings",
      JSON.stringify({ ...current, theme, uiBaseFontSize: fontSize }),
    );
  }, input);
}

type FailureScenario = "station-contract" | "provider-stalled";

// eslint-disable-next-line complexity
async function exerciseFailedFloorBoundary(
  page: Page,
  testInfo: TestInfo,
  scenario: FailureScenario,
  selectedCell: VisualCellName,
) {
  test.setTimeout(180_000);
  const selectedVisualCell = VISUAL_CELLS.find((candidate) => candidate.name === selectedCell);
  if (!selectedVisualCell) throw new Error(`Unknown Failed Floor cell: ${selectedCell}`);
  const metroPort = process.env.E2E_METRO_PORT;
  if (!metroPort)
    throw new Error("E2E_METRO_PORT is required for the in-process Factory browser boundary");
  const pluginRoot = pairedFactoryPluginRoot();
  const artifactRoot = testInfo.outputPath(`${scenario}-floor-evidence`);
  await mkdir(artifactRoot, { recursive: true });
  const daemonLogPath = path.join(artifactRoot, "isolated-daemon.log");
  const projectRoot = await mkdtemp(path.join(tmpdir(), "factory-failed-floor-browser-"));
  const providerTurns: string[] = [];
  const uiCommands = observeFactoryCommands(page);
  const cleanupErrors: string[] = [];
  let daemon: {
    port: number;
    openkalsHome: string;
    staticDir: string;
    close(): Promise<void>;
  } | null = null;
  let client: {
    connect(): Promise<void>;
    close(): Promise<void>;
    fetchAgents(input: unknown): Promise<unknown>;
    patchDaemonConfig(input: unknown): Promise<unknown>;
    installDirectoryPlugin(root: string): Promise<unknown>;
    createWorkspace(input: unknown): Promise<{
      workspace: { id: string; projectId: string } | null;
      error: string | null;
    }>;
    invokePluginRpc(pluginId: string, method: string, params: unknown): Promise<unknown>;
    removePlugin(pluginId: string): Promise<unknown>;
    removeProject(projectId: string): Promise<unknown>;
  } | null = null;
  let workspaceId: string | null = null;
  let projectId: string | null = null;
  let factory: FactorySnapshot | null = null;
  let beforeUiSnapshot: FactorySnapshot | null = null;
  const screenshots: Array<{ name: string; sha256: string }> = [];
  const stripStatusTexts: Array<{ cell: string; text: string }> = [];
  const actionGeometry: Array<{
    cell: string;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }> = [];
  let retryEvidence:
    | {
        before: FailedProjection;
        after: FailedProjection;
        beforeProviderTurns: number;
        afterProviderTurns: number;
        beforeDiscoveryTurns: number;
        afterDiscoveryTurns: number;
      }
    | undefined;
  let estimateEvidence:
    | {
        before: FailedProjection;
        after: FailedProjection;
        remainingIfResumedMinutes: number;
        providerTurnsBefore: number;
        providerTurnsAfter: number;
        uiCommandsBefore: number;
        uiCommandsAfter: number;
      }
    | undefined;
  let archiveConfirmed = false;
  let primaryError: unknown = null;
  let cleanupFailure: Error | null = null;

  try {
    await writeFile(path.join(projectRoot, "README.md"), "# Failed Factory Floor\n");
    execFileSync("git", ["init", "-b", "main"], { cwd: projectRoot, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "factory-test@openkals.local"], {
      cwd: projectRoot,
      stdio: "pipe",
    });
    execFileSync("git", ["config", "user.name", "Factory Test"], {
      cwd: projectRoot,
      stdio: "pipe",
    });
    execFileSync("git", ["add", "."], { cwd: projectRoot, stdio: "pipe" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "fixture"], {
      cwd: projectRoot,
      stdio: "pipe",
    });

    const daemonModule = await import(
      path.resolve(process.cwd(), "../server/src/server/test-utils/openkals-daemon.ts")
    );
    const agentModule = await import(
      path.resolve(process.cwd(), "../server/src/server/test-utils/fake-agent-client.ts")
    );
    const clientModule = await import(
      path.resolve(process.cwd(), "../server/src/server/test-utils/daemon-client.ts")
    );
    const loggerModule = await import(
      path.resolve(process.cwd(), "../server/src/server/logger.ts")
    );
    const startedDaemon = await daemonModule.createTestopenKalsDaemon({
      mcpEnabled: false,
      cleanup: false,
      corsAllowedOrigins: [`http://localhost:${metroPort}`],
      logger: loggerModule.createRootLogger({
        log: { console: { level: "fatal" }, file: { level: "info", path: daemonLogPath } },
      }),
      agentClients: agentModule.createTestAgentClients({
        onStartTurn(prompt: unknown) {
          providerTurns.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt));
        },
      }),
    });
    daemon = startedDaemon;
    const serverId = (
      await readFile(path.join(startedDaemon.openkalsHome, "server-id"), "utf8")
    ).trim();
    if (!serverId) throw new Error("Isolated daemon did not persist a server ID");
    const connectedClient = new clientModule.DaemonClient({
      url: `ws://127.0.0.1:${startedDaemon.port}/ws`,
      appVersion: "0.79.1",
    });
    client = connectedClient;
    await connectedClient.connect();
    await connectedClient.fetchAgents({
      subscribe: { subscriptionId: "factory-failed-floor-browser" },
    });
    await connectedClient.patchDaemonConfig({ pluginsEnabled: true });
    await connectedClient.installDirectoryPlugin(pluginRoot);
    const workspaceResult = await connectedClient.createWorkspace({
      source: { kind: "directory", path: projectRoot },
      title: "Failed Floor fixture",
    });
    if (!workspaceResult.workspace)
      throw new Error(workspaceResult.error ?? "Workspace creation failed");
    const ownedWorkspaceId = workspaceResult.workspace.id;
    workspaceId = ownedWorkspaceId;
    projectId = workspaceResult.workspace.projectId;
    const started = (await connectedClient.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: projectRoot,
      workspaceId: ownedWorkspaceId,
      goal:
        scenario === "provider-stalled"
          ? "Build a focused fixture; emit a turn failure."
          : "Build a focused fixture that must fail its station contract.",
      packId: "software-application.v1",
      defaultMakerProvider: "codex/gpt-5.4-mini",
      providerPool: ["codex/gpt-5.4-mini"],
    })) as FactoryRpcResult;
    if (!started.snapshot) throw new Error("Factory start did not return a snapshot");
    factory = started.snapshot;
    await connectedClient.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.command", {
      cwd: projectRoot,
      workspaceId: ownedWorkspaceId,
      factoryId: factory.factoryId,
      command: {
        id: "cmd_accept_failed_floor_browser",
        kind: "accept_plan",
        expectedRevision: factory.revision,
      },
    });
    await expect
      .poll(
        async () => {
          const result = (await connectedClient.invokePluginRpc(
            FACTORY_PLUGIN_ID,
            "factory.snapshot",
            {
              cwd: projectRoot,
              workspaceId: ownedWorkspaceId,
              factoryId: factory!.factoryId,
            },
          )) as FactoryRpcResult;
          factory = result.snapshot ?? null;
          return publicFailureProjection(factory, scenario);
        },
        { timeout: 20_000, intervals: [100] },
      )
      .toEqual(
        scenario === "provider-stalled"
          ? {
              status: "waiting_for_provider",
              decision: "waiting_for_provider",
              retry: "Retry",
              stop: "Stop",
              discovery: "failed",
              activity: "error",
              agentId: expect.any(String),
              error: "A provider could not complete this station.",
            }
          : {
              status: "needs_attention",
              decision: "station_failed",
              retry: "Retry",
              discovery: "failed",
              activity: "finished",
              error: expect.stringContaining("incomplete_station_contract"),
            },
      );
    beforeUiSnapshot = factory;
    expect(
      providerTurns.some((turn) =>
        turn.includes(
          scenario === "provider-stalled" ? "emit a turn failure" : "not the required contract",
        ),
      ),
    ).toBe(true);
    expect(factory?.factoryId).toEqual(started.snapshot.factoryId);
    expect(factory?.revision).toBeGreaterThan(started.snapshot.revision);

    await seedAppearance(page, selectedVisualCell);
    await page.route(/:(6767)\b/, (route) => route.abort());
    await page.routeWebSocket(/:(6767)\b/, async (socket) =>
      socket.close({ code: 1008, reason: "E2E blocks port 6767" }),
    );
    await page.addInitScript(
      ({ host, preferences }) => {
        localStorage.setItem("@openkals:e2e", "1");
        localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
        localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
      },
      {
        host: buildSeededHost({
          serverId,
          endpoint: `127.0.0.1:${startedDaemon.port}`,
          label: "Failed Floor host",
          nowIso: new Date().toISOString(),
        }),
        preferences: buildCreateAgentPreferences(),
      },
    );
    await gotoAppShell(page);

    if (scenario === "provider-stalled") {
      // Bare factory.start does not select a catalog template; this checks the installed pack asset.
      expect(
        providerTurns.some((turn) =>
          turn.includes("Jason Cohen's Simple, Lovable, Complete (SLC)"),
        ),
      ).toBe(true);
      const operationsSummary = (await connectedClient.invokePluginRpc(
        FACTORY_PLUGIN_ID,
        "factory.sidebar.summary",
        {},
      )) as {
        coverage: string;
        rows: Array<{
          factoryId: string;
          status: string;
          pendingDecisionId: string | null;
          workspaceId: string | null;
          name: string;
        }>;
      };
      const operationRow = operationsSummary.rows.find(
        (row) => row.factoryId === factory?.factoryId,
      );
      expect(operationsSummary.coverage).toBe("complete");
      expect(operationRow?.status).toBe("waiting_for_provider");
      expect(operationRow?.pendingDecisionId).toBe(factory?.pendingDecision?.id);
      expect(operationRow?.workspaceId).toBe(ownedWorkspaceId);
      const impact = (await connectedClient.invokePluginRpc(
        FACTORY_PLUGIN_ID,
        "factory.impact.get",
        {},
      )) as {
        current: {
          coverage: string;
          savedFactories: number;
          needsAttention: number;
          providerWaits: number;
          occupyingSlots: number;
        };
      };
      expect(impact.current).toMatchObject({
        coverage: "complete",
        savedFactories: 1,
        needsAttention: 1,
        providerWaits: 1,
        occupyingSlots: 0,
      });

      await page.setViewportSize(WIDE);
      const attentionFilter = page.getByTestId("factory-sidebar-filter-attention");
      await expect(attentionFilter).toHaveAttribute("aria-label", /1 Factory runs/, {
        timeout: 30_000,
      });
      await attentionFilter.click();
      const attentionCard = page
        .getByTestId(
          `factory-attention-card-${encodeURIComponent(projectRoot)}-${factory?.factoryId}`,
        )
        .filter({ visible: true });
      await expect(attentionCard).toBeVisible({ timeout: 30_000 });
      await expect(attentionCard).toContainText("Waiting for an agent provider");
      await expect(page.getByText("1 item needs review")).toBeVisible();
      const attentionScreenshot = path.join(artifactRoot, "provider-stalled-attention.png");
      await page.screenshot({ path: attentionScreenshot });
      screenshots.push({
        name: "provider-stalled-attention",
        sha256: await sourceHash(attentionScreenshot),
      });
      await page.getByTestId("sidebar-factory-impact").click();
      await expect(page.getByTestId("factory-impact-observed-kpis")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("factory-impact-attention-hero")).toContainText(
        "Provider waits",
      );
      await expect(page.getByTestId("factory-impact-value-provider_waits")).toHaveText("1");
      const attentionShare = page
        .getByTestId("factory-impact-inventory-share")
        .getByRole("progressbar");
      await expect(attentionShare).toHaveAttribute(
        "aria-label",
        "Factories needing attention: 1 of 1. Current inventory snapshot.",
      );
      await expect(attentionShare).toHaveAttribute("aria-valuemax", "1");
      await expect(attentionShare).toHaveAttribute("aria-valuenow", "1");
      const impactScreenshot = path.join(artifactRoot, "provider-stalled-impact.png");
      await page.screenshot({ path: impactScreenshot });
      screenshots.push({
        name: "provider-stalled-impact",
        sha256: await sourceHash(impactScreenshot),
      });
      await page.getByTestId("factory-sidebar-filter-attention").click();
      await expect(attentionCard).toBeVisible({ timeout: 30_000 });
      await attentionCard.getByRole("button", { name: /Open Agent Squad/ }).click();
      await expect(page.getByTestId("factory-term-header-station_discovery")).toBeVisible({
        timeout: 30_000,
      });
    } else {
      await page.setViewportSize(WIDE);
      const attentionFilter = page.getByTestId("factory-sidebar-filter-attention");
      await expect(attentionFilter).toBeVisible({ timeout: 30_000 });
      await attentionFilter.click();
      const attentionCard = page
        .getByTestId(
          `factory-attention-card-${encodeURIComponent(projectRoot)}-${factory?.factoryId}`,
        )
        .filter({ visible: true });
      await expect(attentionCard).toBeVisible({ timeout: 30_000 });
      await attentionCard.getByRole("button", { name: /Open Agent Squad/ }).click();
      await expect(page.getByTestId("factory-term-header-station_discovery")).toBeVisible({
        timeout: 30_000,
      });
    }

    for (const cell of [selectedVisualCell]) {
      await page.setViewportSize(cell.viewport);
      // Every visual cell owns a fresh isolated daemon and renderer. Attention
      // already opened this exact Agent Factory, so a reload here would test host
      // re-navigation rather than the failure presentation boundary.
      if (cell.viewport.width === COMPACT.width) {
        const closeSidebar = page.getByTestId("sidebar-close");
        if (await closeSidebar.isVisible()) await closeSidebar.click();
      }
      if (cell.grayscale)
        await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
      const header = page.getByTestId("factory-term-header-station_discovery");
      const status = header.getByTestId("factory-term-status-failed");
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await expect(header).toBeVisible({ timeout: 30_000 });
      const tabFontSize = await page
        .getByRole("tablist")
        .getByText("Agent Squad", { exact: true })
        .evaluate((element) => getComputedStyle(element).fontSize);
      const appearance = await page.evaluate(() => {
        const surface =
          document.querySelector('[data-testid="factory-action-strip"]') ??
          document.querySelector('[data-testid="factory-term-header-station_discovery"]');
        return {
          saved: JSON.parse(localStorage.getItem("@openkals:app-settings") ?? "{}") as Record<
            string,
            unknown
          >,
          prefersDark: matchMedia("(prefers-color-scheme: dark)").matches,
          surfaceBackground: surface ? getComputedStyle(surface).backgroundColor : null,
        };
      });
      const appearanceEvidence = { ...appearance, tabFontSize };
      await writeFile(
        path.join(artifactRoot, `${cell.name}-appearance.json`),
        `${JSON.stringify(appearanceEvidence, null, 2)}\n`,
      );
      expect(appearance.saved).toMatchObject({
        theme: cell.theme,
        uiBaseFontSize: cell.fontSize,
      });
      expect(appearance.prefersDark).toBe(cell.theme === "dark");
      expect(tabFontSize).toBe(`${cell.fontSize}px`);
      const surfaceRed = Number(appearance.surfaceBackground?.match(/\d+/)?.[0]);
      expect(Number.isFinite(surfaceRed)).toBe(true);
      if (cell.theme === "dark") expect(surfaceRed).toBeLessThan(100);
      else expect(surfaceRed).toBeGreaterThan(150);
      const composerInput = page.getByTestId("composer-input-field");
      await expect(composerInput).toBeVisible();
      await expect
        .poll(() =>
          composerInput.evaluate((element) => getComputedStyle(element).borderTopLeftRadius),
        )
        .toBe("5px");
      await expect(status).toBeVisible();
      await expect(retry).toBeVisible();
      await expect(retry).toBeEnabled();
      if (!client || !factory || !workspaceId)
        throw new Error("Estimate proof lost its public Factory client");
      const beforeEstimateResult = (await client.invokePluginRpc(
        FACTORY_PLUGIN_ID,
        "factory.snapshot",
        { cwd: projectRoot, workspaceId, factoryId: factory.factoryId },
      )) as FactoryRpcResult;
      const beforeEstimate = beforeEstimateResult.snapshot;
      if (!beforeEstimate) throw new Error("Estimate baseline snapshot is absent");
      const remainingIfResumedMinutes = beforeEstimate.workEstimate?.remainingIfResumedMinutes;
      expect(remainingIfResumedMinutes).toBeGreaterThan(0);
      expect(beforeEstimate.workEstimate?.overallMinutes).toBeNull();
      const providerTurnsBeforeEstimate = providerTurns.length;
      const uiCommandsBeforeEstimate = uiCommands.length;
      const overallEstimate = page.getByTestId("factory-overall-estimate");
      const estimateAction = overallEstimate.getByRole("button", {
        name: "Estimate remaining build work",
      });
      await expect(estimateAction).toBeVisible();
      if (cell.name.includes("dark")) {
        await estimateAction.focus();
        await page.keyboard.press("Enter");
      } else {
        await estimateAction.click();
      }
      await expect(overallEstimate).toContainText(/of station work if unblocked/);
      const afterEstimateResult = (await client.invokePluginRpc(
        FACTORY_PLUGIN_ID,
        "factory.snapshot",
        { cwd: projectRoot, workspaceId, factoryId: beforeEstimate.factoryId },
      )) as FactoryRpcResult;
      const afterEstimate = afterEstimateResult.snapshot;
      if (!afterEstimate) throw new Error("Estimate follow-up snapshot is absent");
      expect(failedProjection(afterEstimate)).toEqual(failedProjection(beforeEstimate));
      expect(afterEstimate.watch?.tasks).toEqual(beforeEstimate.watch?.tasks);
      expect(providerTurns.length).toBe(providerTurnsBeforeEstimate);
      expect(uiCommands.length).toBe(uiCommandsBeforeEstimate);
      estimateEvidence = {
        before: failedProjection(beforeEstimate),
        after: failedProjection(afterEstimate),
        remainingIfResumedMinutes: remainingIfResumedMinutes!,
        providerTurnsBefore: providerTurnsBeforeEstimate,
        providerTurnsAfter: providerTurns.length,
        uiCommandsBefore: uiCommandsBeforeEstimate,
        uiCommandsAfter: uiCommands.length,
      };
      await retry.click({ trial: true, timeout: 10_000 });
      if (scenario === "provider-stalled") {
        const strip = page.getByTestId("factory-action-strip");
        await expect(strip).toBeVisible();
        await expect(strip).toContainText(/waiting.*Provider could not finish/i);
        stripStatusTexts.push({ cell: cell.name, text: await strip.innerText() });
        const labels = ["Retry", "Stop", "Run diagnostics"] as const;
        for (const label of labels) {
          const action = strip.getByRole("button", { name: label, exact: true });
          await expect(action).toBeVisible();
          await expect(action).toBeEnabled();
          await action.click({ trial: true });
          const box = await actionViewportBox(page, action, label, cell.name);
          actionGeometry.push({ cell: cell.name, label, ...box });
        }
        await strip.getByRole("button", { name: "Retry", exact: true }).focus();
        await page.keyboard.press("Tab");
        await expect(strip.getByRole("button", { name: "Stop", exact: true })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(
          strip.getByRole("button", { name: "Run diagnostics", exact: true }),
        ).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(strip.getByRole("button", { name: "Stop", exact: true })).toBeFocused();
        await expect(page.getByText("WORKING", { exact: true })).toHaveCount(0);
      } else {
        await expect(page.getByTestId("factory-action-strip")).toHaveCount(0);
      }
      const retryBox = await retry.boundingBox();
      if (
        !retryBox ||
        retryBox.x < 0 ||
        retryBox.y < 0 ||
        retryBox.x + retryBox.width > cell.viewport.width ||
        retryBox.y + retryBox.height > cell.viewport.height
      )
        throw new Error(`Retry is not in viewport for ${cell.name}`);
      const image = await page.screenshot({
        path: path.join(artifactRoot, `${cell.name}.png`),
        fullPage: true,
      });
      screenshots.push({
        name: cell.name,
        sha256: createHash("sha256").update(image).digest("hex"),
      });
      if (cell.viewport.width === COMPACT.width) {
        await header.scrollIntoViewIfNeeded();
        await expect(status).toBeInViewport({ ratio: 0.9 });
        const stationImage = await page.screenshot({
          path: path.join(artifactRoot, `${cell.name}-station.png`),
        });
        screenshots.push({
          name: `${cell.name}-station`,
          sha256: createHash("sha256").update(stationImage).digest("hex"),
        });
      }
    }
    if (!client || !factory || !workspaceId)
      throw new Error("Failed Floor Retry proof lost its public Factory client");
    const beforeRetryResult = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.snapshot", {
      cwd: projectRoot,
      workspaceId,
      factoryId: factory.factoryId,
    })) as FactoryRpcResult;
    if (!beforeRetryResult.snapshot)
      throw new Error("Failed Floor Retry baseline snapshot is absent");
    const beforeRetry = failedProjection(beforeRetryResult.snapshot);
    const beforeProviderTurns = providerTurns.length;
    const beforeDiscoveryTurns = discoveryFailureTurns(providerTurns);
    const retry =
      scenario === "provider-stalled"
        ? page.getByTestId("factory-action-strip-retry")
        : page.getByRole("button", { name: "Retry", exact: true });
    await retry.scrollIntoViewIfNeeded();
    await expect(retry).toBeInViewport({ ratio: 0.9 });
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect
      .poll(
        async () => {
          const result = (await client!.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.snapshot", {
            cwd: projectRoot,
            workspaceId,
            factoryId: beforeRetry.factoryId,
          })) as FactoryRpcResult;
          if (!result.snapshot) return null;
          factory = result.snapshot;
          const projection = failedProjection(result.snapshot);
          if (
            projection.factoryId !== beforeRetry.factoryId ||
            projection.revision <= beforeRetry.revision ||
            (scenario === "provider-stalled"
              ? discoveryFailureTurns(providerTurns) <= beforeDiscoveryTurns
              : providerTurns.length <= beforeProviderTurns)
          ) {
            return null;
          }
          return projection;
        },
        { timeout: 30_000, intervals: [100] },
      )
      .toMatchObject(
        scenario === "provider-stalled"
          ? {
              factoryId: beforeRetry.factoryId,
              status: "waiting_for_provider",
              decision: "waiting_for_provider",
              retry: "Retry",
              stop: "Stop",
              discovery: "failed",
              activity: "error",
              agentId: expect.any(String),
              error: "A provider could not complete this station.",
            }
          : {
              factoryId: beforeRetry.factoryId,
              status: "needs_attention",
              decision: "station_failed",
              retry: "Retry",
              discovery: "failed",
              activity: "finished",
              error: expect.stringContaining("incomplete_station_contract"),
            },
      );
    if (!factory) throw new Error("Failed Floor Retry did not retain a public snapshot");
    retryEvidence = {
      before: beforeRetry,
      after: failedProjection(factory),
      beforeProviderTurns,
      afterProviderTurns: providerTurns.length,
      beforeDiscoveryTurns,
      afterDiscoveryTurns: discoveryFailureTurns(providerTurns),
    };
    if (scenario === "provider-stalled") {
      expect(beforeDiscoveryTurns).toBeGreaterThan(0);
      expect(discoveryFailureTurns(providerTurns)).toBeGreaterThan(beforeDiscoveryTurns);
      expect(factory.goal).toBe(beforeRetryResult.snapshot.goal);
      expect(factory.linkedFromFactoryId ?? null).toBeNull();
      expect(factory.watch?.tasks?.map((task) => task.id)).toEqual(
        beforeRetryResult.snapshot.watch?.tasks?.map((task) => task.id),
      );
      expect(uiCommands).toEqual([
        { factoryId: beforeRetry.factoryId, kind: "accept_plan", id: expect.any(String) },
      ]);
      expect(discoveryFailureTurns(providerTurns) - beforeDiscoveryTurns).toBeGreaterThan(0);
      for (const entry of stripStatusTexts) {
        expect(entry.text, `${entry.cell} names the failed Discovery station`).toMatch(
          /discovery waiting.*provider could not finish/i,
        );
      }
    }
  } catch (error) {
    const rendererState = await page
      .evaluate(() => {
        const store = (
          globalThis as unknown as {
            __openkalsHostRuntimeStore?: {
              getHosts(): Array<{ serverId: string }>;
              getSnapshot(serverId: string): {
                connectionStatus?: string;
                lastError?: string | null;
                activeConnectionId?: string | null;
                clientGeneration?: number;
                client?: { getConnectionState(): { status: string } } | null;
              } | null;
            };
          }
        ).__openkalsHostRuntimeStore;
        return store?.getHosts().map((host) => {
          const snapshot = store.getSnapshot(host.serverId);
          return {
            serverId: host.serverId,
            connectionStatus: snapshot?.connectionStatus,
            lastError: snapshot?.lastError,
            activeConnectionId: snapshot?.activeConnectionId,
            clientGeneration: snapshot?.clientGeneration,
            clientState: snapshot?.client?.getConnectionState().status,
          };
        });
      })
      .catch((readError) => ({ readError: String(readError) }));
    await writeFile(
      path.join(artifactRoot, "renderer-state-on-failure.json"),
      `${JSON.stringify(rendererState, null, 2)}\n`,
    );
    primaryError = error;
    throw error;
  } finally {
    if (client && factory && workspaceId) {
      try {
        const archived = await archiveFactoryForCleanup(client, {
          cwd: projectRoot,
          workspaceId,
          factoryId: factory.factoryId,
        });
        archiveConfirmed = archived.status === "archived";
      } catch (error) {
        cleanupErrors.push(`archive: ${String(error)}`);
      }
    }
    if (!archiveConfirmed) {
      cleanupErrors.push("Factory archive was not confirmed by a fresh public snapshot");
    }
    if (client && archiveConfirmed) {
      await client
        .removePlugin(FACTORY_PLUGIN_ID)
        .catch((error) => cleanupErrors.push(`removePlugin: ${String(error)}`));
      if (projectId)
        await client
          .removeProject(projectId)
          .catch((error) => cleanupErrors.push(`removeProject: ${String(error)}`));
    }
    if (client)
      await client.close().catch((error) => cleanupErrors.push(`clientClose: ${String(error)}`));
    if (daemon) {
      await daemon.close().catch((error) => cleanupErrors.push(`daemonClose: ${String(error)}`));
      await readFile(daemonLogPath).catch((error) => {
        cleanupErrors.push(`daemonLog: ${String(error)}`);
      });
    }
    if (!archiveConfirmed || cleanupErrors.length > 0) {
      const reason = `Cleanup was not fully confirmed: ${cleanupErrors.join("; ")}\n`;
      await writeFile(path.join(projectRoot, "FAILED_FLOOR_RECOVERY.txt"), reason).catch((error) =>
        cleanupErrors.push(`projectRecoveryMarker: ${String(error)}`),
      );
      if (daemon) {
        await writeFile(path.join(daemon.openkalsHome, "FAILED_FLOOR_RECOVERY.txt"), reason).catch(
          (error) => cleanupErrors.push(`daemonRecoveryMarker: ${String(error)}`),
        );
        await writeFile(path.join(daemon.staticDir, "FAILED_FLOOR_RECOVERY.txt"), reason).catch(
          (error) => cleanupErrors.push(`staticRecoveryMarker: ${String(error)}`),
        );
      }
    }
    await writeFile(
      path.join(artifactRoot, "manifest.json"),
      `${JSON.stringify({ scenario, source: { host: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), plugin: execFileSync("git", ["rev-parse", "HEAD"], { cwd: pluginRoot, encoding: "utf8" }).trim(), specSha256: await sourceHash(path.join(process.cwd(), "e2e/browser/software-factory-failed-floor-boundary.local.spec.ts")) }, beforeUiSnapshot, publicSnapshot: factory ? { factoryId: factory.factoryId, revision: factory.revision, status: factory.status, error: factory.error, pendingDecision: factory.pendingDecision, discovery: factory.watch?.tasks?.find((task) => task.id === "station_discovery") } : null, estimate: estimateEvidence, retry: retryEvidence, providerTurnCount: providerTurns.length, providerTurns: providerTurns.map((turn, index) => ({ index, sha256: createHash("sha256").update(turn).digest("hex"), prefix: turn.slice(0, 180), marker: turn.includes("emit a turn failure"), discovery: /discovery|product sam/i.test(turn), slash: turn.startsWith("/") })), uiCommands, screenshots, stripStatusTexts, actionGeometry, daemonLog: daemon ? { path: daemonLogPath, sha256: await sourceHash(daemonLogPath).catch(() => null) } : null, archiveConfirmed, cleanupErrors, primaryError: errorDetail(primaryError) }, null, 2)}\n`,
    );
    if (archiveConfirmed && cleanupErrors.length === 0 && primaryError === null) {
      if (daemon) {
        await rm(daemon.staticDir, { recursive: true, force: true });
        await rm(path.dirname(daemon.openkalsHome), { recursive: true, force: true });
      }
      await rm(projectRoot, { recursive: true, force: true });
    }
    if (cleanupErrors.length > 0 && primaryError === null) {
      cleanupFailure = new Error(`Failed Floor fixture cleanup: ${cleanupErrors.join("; ")}`);
    }
  }
  if (cleanupFailure) throw cleanupFailure;
}

for (const { name: cell } of VISUAL_CELLS) {
  test(`Factory failed Floor projects Retry from an invalid station contract [${cell}]`, async ({
    page,
  }, testInfo) => {
    await exerciseFailedFloorBoundary(page, testInfo, "station-contract", cell);
  });

  test(`Factory provider-stalled Floor exposes Retry and preserves its checkpoint [${cell}]`, async ({
    page,
  }, testInfo) => {
    await exerciseFailedFloorBoundary(page, testInfo, "provider-stalled", cell);
  });
}
