import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, metroTest as test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import {
  FACTORY_PLUGIN_ID,
  archiveFactoryForCleanup,
  openFactoryFloor,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const WIDE = { width: 1280, height: 900 };
const COMPACT = { width: 390, height: 844 };
const WAITING_AMBER = "rgb(255, 209, 102)";
const TERMINAL_BLACK = "rgb(17, 17, 17)";
const GOVERNOR_ID = "station_governor";

interface PublicSnapshot {
  factoryId: string;
  revision: number;
  status: string;
  engineAttached?: boolean;
  goal?: string;
  linkedFromFactoryId?: string | null;
  error?: string | null;
  pendingDecision?: {
    id?: string;
    question?: string;
    options?: Array<{ id?: string; label?: string }>;
  } | null;
  activeStationId?: string | null;
  watch?: {
    tasks?: Array<{
      id: string;
      role?: string;
      status: string;
      agentActivity?: string;
      agentId?: string;
      provider?: string;
    }>;
  };
}

interface PublicResult {
  ok?: boolean;
  snapshot?: PublicSnapshot | null;
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function errorDetail(error: unknown): string | null {
  if (error === null) return null;
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

// eslint-disable-next-line complexity
function taskProjection(snapshot: PublicSnapshot | null) {
  return {
    factoryId: snapshot?.factoryId ?? null,
    revision: snapshot?.revision ?? null,
    status: snapshot?.status ?? null,
    engineAttached: snapshot?.engineAttached ?? null,
    decision: snapshot?.pendingDecision?.id ?? null,
    question: snapshot?.pendingDecision?.question ?? null,
    options: snapshot?.pendingDecision?.options?.map(({ id, label }) => ({ id, label })) ?? [],
    activeStationId: snapshot?.activeStationId ?? null,
    error: snapshot?.error ?? null,
    tasks:
      snapshot?.watch?.tasks?.map(({ id, role, status, agentActivity, agentId, provider }) => ({
        id,
        role,
        status,
        agentActivity,
        agentId,
        provider,
      })) ?? [],
  };
}

function observeFactoryCommands(page: Page) {
  const commands: Array<{ factoryId: string; kind: string; id: string }> = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as { type?: unknown; message?: unknown };
        const message = (envelope.type === "session" ? envelope.message : envelope) as {
          type?: unknown;
          pluginId?: unknown;
          method?: unknown;
          input?: { factoryId?: unknown; command?: { kind?: unknown; id?: unknown } };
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
        // Ignore non-JSON WebSocket frames.
      }
    });
  });
  return commands;
}

async function setAppearance(
  page: Page,
  input: { theme: "light" | "dark"; viewport: typeof WIDE; fontSize: number; grayscale: boolean },
) {
  await page.setViewportSize(input.viewport);
  await page.emulateMedia({ colorScheme: input.theme, reducedMotion: "reduce" });
  await page.evaluate(({ theme, fontSize }) => {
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

async function openGovernorFloor(page: Page, serverId: string, workspaceId: string) {
  await gotoAppShell(page);
  const compact = page.viewportSize()?.width === COMPACT.width;
  const menu = page.getByRole("button", { name: "Open menu", exact: true });
  if (compact) {
    await expect(menu).toBeVisible({ timeout: 30_000 });
    await menu.click();
  }
  await waitForWorkspaceInSidebar(page, { serverId, workspaceId });
  await switchWorkspaceViaSidebar({ page, serverId, workspaceId });
  if (compact) {
    await expect(menu).toBeVisible({ timeout: 30_000 });
    await menu.click();
  }
  await expect(page.getByTestId("sidebar-command-center-search")).toBeVisible({
    timeout: 30_000,
  });
  await openFactoryFloor(page);
  if (compact) {
    const close = page.getByTestId("sidebar-close");
    await expect(close).toBeVisible({ timeout: 30_000 });
    await close.click();
  }
}

async function actionViewportBox(page: Page, label: string, cell: string) {
  const action = page.getByTestId("factory-action-strip").getByRole("button", {
    name: label,
    exact: true,
  });
  await expect(action).toBeVisible();
  await expect(action).toBeEnabled();
  await action.scrollIntoViewIfNeeded();
  await action.click({ trial: true });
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
    throw new Error(`${label} is outside ${cell} viewport`);
  return box;
}

async function governorWaitingAudit(page: Page) {
  const header = page.getByTestId(`factory-term-header-${GOVERNOR_ID}`);
  const badge = header.getByTestId("factory-term-status-waiting");
  await expect(badge).toBeVisible({ timeout: 30_000 });
  await expect(badge).toHaveAttribute("aria-label", "Status waiting");
  await expect(badge).toContainText("WAITING");
  await expect(page.getByText("WORKING", { exact: true })).toHaveCount(0);
  const audit = await badge.evaluate((element) => {
    const headerElement = element.closest<HTMLElement>('[data-testid^="factory-term-header-"]');
    const dot = element.firstElementChild as HTMLElement | null;
    const label = element.lastElementChild as HTMLElement | null;
    if (!headerElement || !dot || !label) throw new Error("Governor WAITING badge is incomplete");
    const badgeStyle = getComputedStyle(element);
    return {
      label: element.getAttribute("aria-label"),
      text: label.textContent?.trim(),
      textColor: getComputedStyle(label).color,
      dotColor: getComputedStyle(dot).backgroundColor,
      borderColor: badgeStyle.borderTopColor,
      borderWidth: badgeStyle.borderTopWidth,
      badgeBackground: badgeStyle.backgroundColor,
      headerBackground: getComputedStyle(headerElement).backgroundColor,
      textFits: label.scrollWidth <= label.clientWidth + 1,
      badgeFits: element.scrollWidth <= element.clientWidth + 1,
    };
  });
  expect(audit).toMatchObject({
    label: "Status waiting",
    text: "WAITING",
    textColor: WAITING_AMBER,
    dotColor: WAITING_AMBER,
    borderColor: WAITING_AMBER,
    borderWidth: "1px",
    badgeBackground: TERMINAL_BLACK,
    headerBackground: TERMINAL_BLACK,
    textFits: true,
    badgeFits: true,
  });
  return audit;
}

// eslint-disable-next-line complexity
test("Governor-only provider wait is reachable through public provider disablement", async ({
  page,
}, testInfo) => {
  test.setTimeout(360_000);
  await page.route(/:(6767)\b/, (route) => route.abort());
  await page.routeWebSocket(/:(6767)\b/, async (socket) =>
    socket.close({ code: 1008, reason: "E2E blocks port 6767" }),
  );
  const artifactRoot = testInfo.outputPath("governor-only-feasibility");
  await mkdir(artifactRoot, { recursive: true });
  const daemonLogPath = path.join(artifactRoot, "isolated-daemon.log");
  const projectRoot = await mkdtemp(path.join(tmpdir(), "factory-governor-only-probe-"));
  const pluginRoot = pairedFactoryPluginRoot();
  const turns: string[] = [];
  const uiCommands = observeFactoryCommands(page);
  const transitions: ReturnType<typeof taskProjection>[] = [];
  const screenshots: Array<{ name: string; sha256: string }> = [];
  const cells: Array<Record<string, unknown>> = [];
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
    getDaemonConfig(): Promise<{ config: { providers?: Record<string, { enabled?: boolean }> } }>;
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
  let factory: PublicSnapshot | null = null;
  let beforeUiSnapshot: PublicSnapshot | null = null;
  let retryEvidence: unknown = null;
  let archiveConfirmed = false;
  let providerDisabled: Record<string, boolean> | null = null;
  let primaryError: unknown = null;

  try {
    const metroPort = process.env.E2E_METRO_PORT;
    if (!metroPort) throw new Error("E2E_METRO_PORT is required");
    await writeFile(path.join(projectRoot, "README.md"), "# Governor-only feasibility\n");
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
          turns.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt));
        },
      }),
    });
    daemon = startedDaemon;
    expect(startedDaemon.port).not.toBe(6767);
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
    await connectedClient.fetchAgents({ subscribe: { subscriptionId: "governor-only-probe" } });
    await connectedClient.patchDaemonConfig({ pluginsEnabled: true });
    await connectedClient.installDirectoryPlugin(pluginRoot);
    const workspaceResult = await connectedClient.createWorkspace({
      source: { kind: "directory", path: projectRoot },
      title: "Governor-only probe",
    });
    if (!workspaceResult.workspace)
      throw new Error(workspaceResult.error ?? "Workspace creation failed");
    const ownedWorkspaceId = workspaceResult.workspace.id;
    workspaceId = ownedWorkspaceId;
    projectId = workspaceResult.workspace.projectId;
    const ref = { cwd: projectRoot, workspaceId: ownedWorkspaceId, factoryId: "" };
    const started = (await connectedClient.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: projectRoot,
      workspaceId: ownedWorkspaceId,
      goal: "Build a focused Governor fallback fixture.",
      packId: "software-application.v1",
      defaultMakerProvider: "codex/gpt-5.4-mini",
      providerPool: ["codex/gpt-5.4-mini"],
    })) as PublicResult;
    if (!started.snapshot) throw new Error("Factory start did not return a snapshot");
    factory = started.snapshot;
    expect(factory.status).toBe("forming");
    ref.factoryId = factory.factoryId;
    await connectedClient.patchDaemonConfig({
      providers: {
        codex: { enabled: false },
        claude: { enabled: false },
        opencode: { enabled: false },
      },
    });
    const providers = (await connectedClient.getDaemonConfig()).config.providers;
    providerDisabled = {
      codex: providers?.codex?.enabled === false,
      claude: providers?.claude?.enabled === false,
      opencode: providers?.opencode?.enabled === false,
    };
    expect(providerDisabled).toEqual({ codex: true, claude: true, opencode: true });
    const accepted = (await connectedClient.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.command", {
      ...ref,
      command: {
        id: "cmd_accept_governor_only_probe",
        kind: "accept_plan",
        expectedRevision: factory.revision,
      },
    })) as PublicResult;
    expect(accepted.ok).toBe(true);

    await expect
      .poll(
        async () => {
          const result = (await connectedClient.invokePluginRpc(
            FACTORY_PLUGIN_ID,
            "factory.snapshot",
            ref,
          )) as PublicResult;
          const snapshot = result.snapshot ?? null;
          const projection = taskProjection(snapshot);
          if (transitions.at(-1)?.status !== projection.status) transitions.push(projection);
          beforeUiSnapshot = snapshot;
          return projection.status;
        },
        { timeout: 30_000, intervals: [100] },
      )
      .toBe("waiting_for_provider");

    const finalResult = (await connectedClient.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.snapshot",
      ref,
    )) as PublicResult;
    const finalSnapshot = finalResult.snapshot;
    if (!finalSnapshot) throw new Error("Public waiting snapshot was absent");
    beforeUiSnapshot = finalSnapshot;
    const goalText = finalSnapshot.goal;
    if (!goalText) throw new Error("Public Factory goal was absent");
    const workers = finalSnapshot.watch?.tasks?.filter((task) => task.role !== "governor") ?? [];
    const governor = finalSnapshot.watch?.tasks?.find((task) => task.role === "governor");
    expect(governor?.status).toBe("waiting");
    expect(finalSnapshot.pendingDecision?.id).toBe("waiting_for_provider");
    expect(finalSnapshot.pendingDecision?.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "retry", label: "Retry" }),
        expect.objectContaining({ id: "stop", label: "Stop" }),
      ]),
    );
    expect(workers.filter((task) => task.status === "failed" || task.status === "waiting")).toEqual(
      [],
    );
    expect(workers.some((task) => task.agentId !== undefined)).toBe(false);
    expect(finalSnapshot.activeStationId ?? null).toBeNull();
    expect(finalSnapshot.engineAttached).toBe(false);
    expect(finalSnapshot.pendingDecision?.question).toBe(
      "Set up an available provider, then Retry.",
    );
    expect(turns).toHaveLength(0);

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
          label: "Governor-only host",
          nowIso: new Date().toISOString(),
        }),
        preferences: buildCreateAgentPreferences(),
      },
    );
    await gotoAppShell(page);
    const publicQuestion = finalSnapshot.pendingDecision?.question;
    if (!publicQuestion) throw new Error("Governor-only public decision question was absent");
    const expectedStripStatus = `Governor waiting · ${publicQuestion.replace(/\.$/, "")} · Retry against live pool`;
    for (const cell of [
      {
        name: "wide-light",
        theme: "light" as const,
        viewport: WIDE,
        fontSize: 14,
        grayscale: false,
      },
      {
        name: "wide-dark-high-text",
        theme: "dark" as const,
        viewport: WIDE,
        fontSize: 21,
        grayscale: false,
      },
      {
        name: "compact-light",
        theme: "light" as const,
        viewport: COMPACT,
        fontSize: 14,
        grayscale: false,
      },
      {
        name: "compact-dark-high-text-grayscale",
        theme: "dark" as const,
        viewport: COMPACT,
        fontSize: 21,
        grayscale: true,
      },
    ]) {
      await setAppearance(page, cell);
      await openGovernorFloor(page, serverId, ownedWorkspaceId);
      if (cell.grayscale)
        await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
      const strip = page.getByTestId("factory-action-strip");
      await expect(strip).toBeVisible({ timeout: 30_000 });
      await expect(strip).toContainText(expectedStripStatus);
      await expect(strip).not.toContainText(/Discovery waiting|Provider could not finish/i);
      const progress = page.getByText(`0 of ${String(workers.length)} stations done`, {
        exact: true,
      });
      await expect(progress).toBeVisible();
      const neutralForeground = await page
        .getByText(goalText, { exact: true })
        .evaluate((element) => getComputedStyle(element).color);
      const progressColor = await progress.evaluate((element) => getComputedStyle(element).color);
      expect(progressColor).toBe(neutralForeground);
      await expect(page.getByTestId("factory-action-strip-retry")).toHaveCount(1);
      await expect(page.getByTestId("factory-action-strip-stop")).toHaveCount(1);
      await expect(page.getByTestId("factory-action-diagnostics")).toHaveCount(1);
      const geometry = [];
      for (const label of ["Retry", "Stop", "Run diagnostics"]) {
        geometry.push({ label, ...(await actionViewportBox(page, label, cell.name)) });
      }
      const retry = strip.getByRole("button", { name: "Retry", exact: true });
      const stop = strip.getByRole("button", { name: "Stop", exact: true });
      const diagnostics = strip.getByRole("button", { name: "Run diagnostics", exact: true });
      await retry.focus();
      await expect(retry).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(stop).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(diagnostics).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(stop).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(retry).toBeFocused();
      const topImage = await page.screenshot({
        path: path.join(artifactRoot, `${cell.name}.png`),
        fullPage: true,
        animations: "disabled",
      });
      screenshots.push({ name: cell.name, sha256: sha256(topImage) });
      const header = page.getByTestId(`factory-term-header-${GOVERNOR_ID}`);
      await header.scrollIntoViewIfNeeded();
      const audit = await governorWaitingAudit(page);
      const stationImage = await page.screenshot({
        path: path.join(artifactRoot, `${cell.name}-governor.png`),
        animations: "disabled",
      });
      screenshots.push({ name: `${cell.name}-governor`, sha256: sha256(stationImage) });
      const overflow = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
      }));
      expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1);
      cells.push({
        name: cell.name,
        theme: cell.theme,
        fontSize: cell.fontSize,
        grayscale: cell.grayscale,
        geometry,
        overflow,
        audit,
        progressColor,
        neutralForeground,
        stripText: await strip.innerText(),
      });
    }

    const beforeRetry = (await connectedClient.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.snapshot",
      ref,
    )) as PublicResult;
    const baselineSnapshot = beforeRetry.snapshot;
    if (!baselineSnapshot) throw new Error("Governor-only Retry baseline snapshot was absent");
    expect(baselineSnapshot.factoryId).toBe(finalSnapshot.factoryId);
    const retry = page.getByTestId("factory-action-strip-retry");
    await retry.scrollIntoViewIfNeeded();
    await expect(retry).toBeInViewport({ ratio: 1 });
    await retry.click();
    await expect
      .poll(
        async () => {
          const result = (await connectedClient.invokePluginRpc(
            FACTORY_PLUGIN_ID,
            "factory.snapshot",
            ref,
          )) as PublicResult;
          if (!result.snapshot) return null;
          factory = result.snapshot;
          const projection = taskProjection(result.snapshot);
          retryEvidence = { before: taskProjection(baselineSnapshot), after: projection };
          return {
            factoryId: projection.factoryId,
            revisionAdvanced: result.snapshot.revision > baselineSnapshot.revision,
            status: projection.status,
            decision: projection.decision,
            governor: projection.tasks.find((task) => task.role === "governor")?.status,
            activeStationId: projection.activeStationId,
            activeWorkers: projection.tasks.filter(
              (task) =>
                task.role !== "governor" &&
                (task.status === "failed" ||
                  task.status === "waiting" ||
                  task.agentId !== undefined),
            ),
          };
        },
        { timeout: 30_000, intervals: [100] },
      )
      .toEqual({
        factoryId: baselineSnapshot.factoryId,
        revisionAdvanced: true,
        status: "waiting_for_provider",
        decision: "waiting_for_provider",
        governor: "waiting",
        activeStationId: null,
        activeWorkers: [],
      });
    expect(uiCommands).toEqual([
      { factoryId: finalSnapshot.factoryId, kind: "accept_plan", id: expect.any(String) },
    ]);
    expect(factory?.goal).toBe(finalSnapshot.goal);
    expect(factory?.linkedFromFactoryId ?? null).toBeNull();
    expect(turns).toHaveLength(0);
  } catch (error) {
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
    if (!archiveConfirmed) cleanupErrors.push("Archive not confirmed by public snapshot");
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
    if (daemon)
      await daemon.close().catch((error) => cleanupErrors.push(`daemonClose: ${String(error)}`));
    const pluginFileSha256 = Object.fromEntries(
      await Promise.all(
        [
          "src/factory-panes.client.tsx",
          "src/projections/watch-squads.shared.ts",
          "src/projections/watch-squads.test.ts",
        ].map(async (relativePath) => [
          relativePath,
          sha256(await readFile(path.join(pluginRoot, relativePath))),
        ]),
      ),
    );
    const manifest = {
      schemaVersion: 1,
      probe: "post-start-public-provider-disable",
      source: {
        host: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        hostDirty: execFileSync("git", ["status", "--short"], { encoding: "utf8" }).trim() !== "",
        plugin: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: pluginRoot,
          encoding: "utf8",
        }).trim(),
        pluginDirty:
          execFileSync("git", ["status", "--short"], {
            cwd: pluginRoot,
            encoding: "utf8",
          }).trim() !== "",
        pluginFileSha256,
        specSha256: sha256(
          await readFile(
            path.join(
              process.cwd(),
              "e2e/browser/software-factory-governor-only-waiting.local.spec.ts",
            ),
          ),
        ),
      },
      port: daemon?.port ?? null,
      factoryId: factory?.factoryId ?? null,
      providerDisabled,
      transitions,
      beforeUiSnapshot: taskProjection(beforeUiSnapshot),
      retryEvidence,
      uiCommands,
      screenshots,
      cells,
      turns: turns.map((turn, index) => ({
        index,
        prefix: turn.slice(0, 120),
        governor: turn.startsWith("You are the Factory Governor"),
        discovery: turn.startsWith("# Product discovery"),
        sha256: sha256(turn),
      })),
      archiveConfirmed,
      cleanupErrors,
      daemonLog: daemon
        ? { path: daemonLogPath, sha256: sha256(await readFile(daemonLogPath)) }
        : null,
      primaryError: errorDetail(primaryError),
    };
    await writeFile(
      path.join(artifactRoot, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    if (archiveConfirmed && cleanupErrors.length === 0 && primaryError === null) {
      if (daemon) {
        await rm(daemon.staticDir, { recursive: true, force: true });
        await rm(path.dirname(daemon.openkalsHome), { recursive: true, force: true });
      }
      await rm(projectRoot, { recursive: true, force: true });
    }
  }
  if (!archiveConfirmed || cleanupErrors.length > 0)
    throw new Error(`Governor-only cleanup failed: ${cleanupErrors.join("; ")}`);
});
