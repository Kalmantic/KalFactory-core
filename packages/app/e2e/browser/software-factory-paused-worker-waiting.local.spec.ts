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
  openFactoryFloor,
  pairedFactoryPluginRoot,
  stationControl,
  stationControls,
} from "../support/helpers/factory-local";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const WIDE = { width: 1280, height: 900 };
const COMPACT = { width: 390, height: 844 };
const WAITING_AMBER = "rgb(255, 209, 102)";
const TERMINAL_BLACK = "rgb(17, 17, 17)";
const STATION_ID = "station_discovery";

interface PublicSnapshot {
  factoryId: string;
  revision: number;
  activityRevision?: number;
  status: string;
  error?: string | null;
  engineAttached?: boolean;
  pendingDecision?: { id?: string } | null;
  watch?: {
    tasks?: Array<{
      id: string;
      status: string;
      agentId?: string;
      agentActivity?: string;
      provider?: string;
    }>;
  };
}

interface PublicResult {
  ok?: boolean;
  snapshot?: PublicSnapshot | null;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function errorDetail(error: unknown): string | null {
  if (error === null) return null;
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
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

async function openPausedFloor(page: Page, serverId: string, workspaceId: string) {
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
    await expect(menu).toBeVisible({ timeout: 30_000 });
  }
}

async function waitingBadgeAudit(page: Page) {
  const header = page.getByTestId(`factory-term-header-${STATION_ID}`);
  const badge = header.getByTestId("factory-term-status-waiting");
  await expect(badge).toBeVisible({ timeout: 30_000 });
  await expect(badge).toHaveAttribute("aria-label", "Status waiting");
  await expect(badge).toContainText("WAITING");
  await expect(header.getByText("WORKING", { exact: true })).toHaveCount(0);
  const audit = await badge.evaluate((element) => {
    const headerElement = element.closest<HTMLElement>('[data-testid^="factory-term-header-"]');
    const dot = element.firstElementChild as HTMLElement | null;
    const label = element.lastElementChild as HTMLElement | null;
    if (!headerElement || !dot || !label) throw new Error("WAITING badge is incomplete");
    const badgeStyle = getComputedStyle(element);
    const labelStyle = getComputedStyle(label);
    return {
      accessibleLabel: element.getAttribute("aria-label"),
      text: label.textContent?.trim(),
      textColor: labelStyle.color,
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
    accessibleLabel: "Status waiting",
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

function observeStationCommands(page: Page) {
  const commands: Array<{ factoryId: string; stationId: string; kind: string; id: string }> = [];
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
          input?: {
            factoryId?: unknown;
            command?: { stationId?: unknown; kind?: unknown; id?: unknown };
          };
        };
        if (
          message.type !== "plugin.rpc.invoke.request" ||
          message.pluginId !== FACTORY_PLUGIN_ID ||
          message.method !== "factory.station.control"
        )
          return;
        commands.push({
          factoryId: String(message.input?.factoryId),
          stationId: String(message.input?.command?.stationId),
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

function observeFactoryCommands(page: Page) {
  const commands: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as { type?: unknown; message?: unknown };
        const message = (envelope.type === "session" ? envelope.message : envelope) as {
          type?: unknown;
          pluginId?: unknown;
          method?: unknown;
          input?: { command?: { kind?: unknown } };
        };
        if (
          message.type === "plugin.rpc.invoke.request" &&
          message.pluginId === FACTORY_PLUGIN_ID &&
          message.method === "factory.command"
        )
          commands.push(String(message.input?.command?.kind));
      } catch {
        // Ignore non-JSON WebSocket frames.
      }
    });
  });
  return commands;
}

async function settledSheetAudit(page: Page) {
  const resume = page.getByTestId(`factory-station-${STATION_ID}-resume`).filter({ visible: true });
  const audit = () =>
    resume.evaluate((element) => {
      const ancestors: Array<{
        node: HTMLElement;
        opacity: number;
        background: string;
        zIndex: string;
      }> = [];
      let node: HTMLElement | null = element as HTMLElement;
      while (node) {
        const style = getComputedStyle(node);
        ancestors.push({
          node,
          opacity: Number(style.opacity),
          background: style.backgroundColor,
          zIndex: style.zIndex,
        });
        node = node.parentElement;
      }
      const isOpaque = (color: string) =>
        color.startsWith("rgb(") ||
        (color.startsWith("rgba(") && Number(color.split(",").at(-1)?.replace(")", "")) >= 0.999);
      const sheet = ancestors.find(({ node: ancestor, background }) => {
        if (ancestor.tagName === "BODY" || ancestor.tagName === "HTML") return false;
        const box = ancestor.getBoundingClientRect();
        return (
          box.width >= window.innerWidth * 0.8 &&
          box.height >= window.innerHeight * 0.5 &&
          box.left >= 4 &&
          box.top >= 4 &&
          box.right <= window.innerWidth - 4 &&
          box.bottom <= window.innerHeight - 4 &&
          isOpaque(background)
        );
      });
      const sheetBox = sheet?.node.getBoundingClientRect();
      const centerHit = sheetBox
        ? document.elementFromPoint(
            sheetBox.left + sheetBox.width / 2,
            sheetBox.top + sheetBox.height / 2,
          )
        : null;
      return {
        allAncestorsFullyOpaque: ancestors.every(({ opacity }) => opacity >= 0.999),
        sheetBackground: sheet?.background ?? null,
        sheetBox: sheetBox
          ? {
              x: sheetBox.x,
              y: sheetBox.y,
              width: sheetBox.width,
              height: sheetBox.height,
            }
          : null,
        centerHitInsideSheet: Boolean(centerHit && sheet?.node.contains(centerHit)),
        titleVisibleInSheet: Boolean(sheet?.node.textContent?.includes("Product Sam")),
        ancestors: ancestors.map(({ node: ancestor, opacity, background, zIndex }) => ({
          tag: ancestor.tagName.toLowerCase(),
          opacity,
          background,
          zIndex,
        })),
      };
    });
  await expect
    .poll(async () => {
      const state = await audit();
      return {
        allAncestorsFullyOpaque: state.allAncestorsFullyOpaque,
        hasOpaqueSheet: state.sheetBackground !== null,
        centerHitInsideSheet: state.centerHitInsideSheet,
        titleVisibleInSheet: state.titleVisibleInSheet,
      };
    })
    .toEqual({
      allAncestorsFullyOpaque: true,
      hasOpaqueSheet: true,
      centerHitInsideSheet: true,
      titleVisibleInSheet: true,
    });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  return audit();
}

// eslint-disable-next-line complexity
async function runPausedWorkerBoundary(
  page: Page,
  testInfo: TestInfo,
  scenario: "sheet-matrix" | "compact-card" | "compact-card-light",
) {
  test.setTimeout(180_000);
  const metroPort = process.env.E2E_METRO_PORT;
  if (!metroPort) throw new Error("E2E_METRO_PORT is required");
  const pluginRoot = pairedFactoryPluginRoot();
  const artifactRoot = testInfo.outputPath("paused-worker-evidence");
  await mkdir(artifactRoot, { recursive: true });
  const daemonLogPath = path.join(artifactRoot, "isolated-daemon.log");
  const projectRoot = await mkdtemp(path.join(tmpdir(), "factory-paused-worker-browser-"));
  const providerTurns: string[] = [];
  const uiStationCommands = observeStationCommands(page);
  const uiFactoryCommands = observeFactoryCommands(page);
  let heldDiscoveryTurns = 0;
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
  let beforePause: unknown = null;
  let pauseResult: unknown = null;
  let paused: unknown = null;
  let afterResume: unknown = null;
  let archiveConfirmed = false;
  let primaryError: unknown = null;

  try {
    await writeFile(path.join(projectRoot, "README.md"), "# Paused Factory Floor\n");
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
        holdTurnAfterStart(prompt: unknown) {
          if (
            heldDiscoveryTurns !== 0 ||
            typeof prompt !== "string" ||
            !prompt.startsWith("# Product discovery")
          )
            return false;
          heldDiscoveryTurns += 1;
          return true;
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
    await connectedClient.fetchAgents({ subscribe: { subscriptionId: "factory-paused-worker" } });
    await connectedClient.patchDaemonConfig({ pluginsEnabled: true });
    await connectedClient.installDirectoryPlugin(pluginRoot);
    const workspaceResult = await connectedClient.createWorkspace({
      source: { kind: "directory", path: projectRoot },
      title: "Paused Worker fixture",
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
      goal: "Build a sample that explains the reason for each change.",
      packId: "software-application.v1",
      defaultMakerProvider: "opencode/test-model",
      providerPool: ["opencode/test-model"],
    })) as PublicResult;
    if (!started.snapshot) throw new Error("Factory start did not return a snapshot");
    factory = started.snapshot;
    ref.factoryId = factory.factoryId;

    const accepted = (await connectedClient.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.command", {
      ...ref,
      command: {
        id: "cmd_accept_paused_worker_browser",
        kind: "accept_plan",
        expectedRevision: factory.revision,
      },
    })) as PublicResult;
    expect(accepted.ok).toBe(true);

    await expect
      .poll(
        async () => {
          const controls = await stationControls(connectedClient, ref);
          const discovery = controls.controls.find((control) => control.stationId === STATION_ID);
          return {
            ok: controls.ok,
            status: discovery?.status,
            controlState: discovery?.controlState,
            provider: discovery?.provider,
          };
        },
        { timeout: 30_000, intervals: [100] },
      )
      .toEqual({
        ok: true,
        status: "started",
        controlState: null,
        provider: "opencode/test-model",
      });
    const runningControls = await stationControls(connectedClient, ref);
    const discovery = runningControls.controls.find((control) => control.stationId === STATION_ID);
    if (!discovery || runningControls.snapshot?.activityRevision === undefined)
      throw new Error("Discovery running control or activity revision was absent");
    beforePause = { snapshot: runningControls.snapshot, control: discovery };
    expect(providerTurns.some((turn) => turn.startsWith("# Product discovery"))).toBe(true);

    const pause = await stationControl(connectedClient, {
      ...ref,
      command: {
        id: `cmd_pause_${factory.factoryId}`,
        kind: "pause",
        stationId: discovery.stationId,
        expectedGeneration: discovery.generation,
        expectedActivityRevision: runningControls.snapshot.activityRevision,
      },
    });
    pauseResult = pause;
    expect(pause.ok).toBe(true);
    await expect
      .poll(
        async () => {
          const controls = await stationControls(connectedClient, ref);
          const task = controls.snapshot?.watch?.tasks?.find((item) => item.id === STATION_ID);
          const control = controls.controls.find((item) => item.stationId === STATION_ID);
          paused = { snapshot: controls.snapshot, control };
          return {
            factoryId: controls.snapshot?.factoryId,
            stationId: control?.stationId,
            generation: control?.generation,
            controlState: control?.controlState,
            controlStatus: control?.status,
            taskStatus: task?.status,
            engineAttached: controls.snapshot?.engineAttached,
          };
        },
        { timeout: 30_000, intervals: [100] },
      )
      .toEqual({
        factoryId: ref.factoryId,
        stationId: STATION_ID,
        generation: discovery.generation,
        controlState: "paused",
        controlStatus: "waiting",
        taskStatus: "waiting",
        engineAttached: true,
      });
    const pausedSnapshot = (await connectedClient.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.snapshot",
      ref,
    )) as PublicResult;
    expect(pausedSnapshot.snapshot?.factoryId).toBe(ref.factoryId);
    expect(
      pausedSnapshot.snapshot?.watch?.tasks?.find((task) => task.id === STATION_ID)?.status,
    ).toBe("waiting");
    factory = pausedSnapshot.snapshot ?? factory;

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
          label: "Paused Worker host",
          nowIso: new Date().toISOString(),
        }),
        preferences: buildCreateAgentPreferences(),
      },
    );
    await gotoAppShell(page);

    const appearanceCells = [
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
    ];
    const directCardResume = scenario === "compact-card" || scenario === "compact-card-light";
    let selectedCells = appearanceCells;
    if (scenario === "compact-card")
      selectedCells = appearanceCells.filter(
        (candidate) => candidate.name === "compact-dark-high-text-grayscale",
      );
    else if (scenario === "compact-card-light")
      selectedCells = appearanceCells.filter((candidate) => candidate.name === "compact-light");
    for (const cell of selectedCells) {
      await setAppearance(page, cell);
      await openPausedFloor(page, serverId, ownedWorkspaceId);
      if (cell.grayscale)
        await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
      const topImage = await page.screenshot({
        path: path.join(artifactRoot, `${cell.name}.png`),
        fullPage: true,
      });
      screenshots.push({ name: cell.name, sha256: sha256(topImage) });
      const header = page.getByTestId(`factory-term-header-${STATION_ID}`);
      await header.scrollIntoViewIfNeeded();
      const audit = await waitingBadgeAudit(page);
      const stationImage = await page.screenshot({
        path: path.join(artifactRoot, `${cell.name}-station.png`),
      });
      screenshots.push({ name: `${cell.name}-station`, sha256: sha256(stationImage) });
      if (directCardResume) {
        const card = header.locator("..");
        const cardResume = card.getByTestId(`factory-watch-${STATION_ID}-resume`);
        await expect(cardResume).toBeVisible();
        await expect(cardResume).toHaveAccessibleName("Resume station · Product Sam");
        await expect(cardResume).toBeEnabled();
        await expect(
          page.getByTestId(`factory-station-${STATION_ID}-controls`).filter({ visible: true }),
        ).toHaveCount(0);
        const sheetBack = page.getByRole("button", { name: "Back (Escape)", exact: true });
        await expect(sheetBack).toHaveCount(0);
        const inspect = card.getByRole("button", { name: "Product Sam", exact: true });
        await inspect.focus();
        await page.keyboard.press("Tab");
        await expect(cardResume).toBeFocused();
        await cardResume.scrollIntoViewIfNeeded();
        await cardResume.click({ trial: true });
        await expect(cardResume).toBeInViewport({ ratio: 1 });
        const actionStyle = await cardResume.evaluate((element) => {
          const label = element.firstElementChild as HTMLElement | null;
          const footer = element.parentElement?.parentElement
            ?.lastElementChild as HTMLElement | null;
          if (!label || !footer) throw new Error("Compact Resume label or card footer is absent");
          const backgroundColor = getComputedStyle(element).backgroundColor;
          const textColor = getComputedStyle(label).color;
          const neutralSurfaceColor = getComputedStyle(footer).backgroundColor;
          const luminance = (color: string) => {
            const channels = color
              .match(/\d+(?:\.\d+)?/g)
              ?.slice(0, 3)
              .map(Number);
            if (!channels || channels.length !== 3)
              throw new Error(`Unparseable Resume color: ${color}`);
            const linear = channels.map((channel) => {
              const normalized = channel / 255;
              return normalized <= 0.04045
                ? normalized / 12.92
                : ((normalized + 0.055) / 1.055) ** 2.4;
            });
            return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
          };
          const textLuminance = luminance(textColor);
          const backgroundLuminance = luminance(backgroundColor);
          return {
            labelText: label.textContent?.trim(),
            backgroundColor,
            textColor,
            neutralSurfaceColor,
            contrast:
              (Math.max(textLuminance, backgroundLuminance) + 0.05) /
              (Math.min(textLuminance, backgroundLuminance) + 0.05),
          };
        });
        expect(actionStyle.labelText).toBe("Resume station · Product Sam");
        expect(actionStyle.backgroundColor).toBe(actionStyle.neutralSurfaceColor);
        expect(actionStyle.contrast).toBeGreaterThanOrEqual(4.5);
        const resumeBox = await cardResume.boundingBox();
        if (
          !resumeBox ||
          resumeBox.x < 0 ||
          resumeBox.y < 0 ||
          resumeBox.x + resumeBox.width > cell.viewport.width ||
          resumeBox.y + resumeBox.height > cell.viewport.height
        )
          throw new Error("Compact card Resume is outside the viewport");
        const actionImage = await page.screenshot({
          path: path.join(artifactRoot, `${cell.name}-card-resume.png`),
        });
        screenshots.push({ name: `${cell.name}-card-resume`, sha256: sha256(actionImage) });
        cells.push({
          name: cell.name,
          theme: cell.theme,
          fontSize: cell.fontSize,
          grayscale: cell.grayscale,
          resumeBox,
          actionStyle,
          audit,
          sheetOpened: (await sheetBack.count()) > 0,
        });
        continue;
      }
      if (cell.viewport.width === COMPACT.width) {
        await header
          .locator("..")
          .getByRole("button", { name: "Product Sam", exact: true })
          .click();
      }
      const toggle = page
        .getByTestId(`factory-station-${STATION_ID}-controls`)
        .filter({ visible: true });
      await expect(toggle).toBeVisible({ timeout: 30_000 });
      await toggle.click();
      const resume = page
        .getByTestId(`factory-station-${STATION_ID}-resume`)
        .filter({ visible: true });
      await expect(resume).toBeVisible({ timeout: 30_000 });
      await expect(resume).toHaveAccessibleName("Resume station");
      await expect(resume).toBeEnabled();
      await resume.scrollIntoViewIfNeeded();
      let keyboardTabsToResume = 0;
      if (cell.viewport.width === COMPACT.width) {
        await toggle.focus();
        await expect(toggle).toBeFocused();
        for (
          let attempt = 0;
          attempt < 12 && !(await resume.evaluate((element) => document.activeElement === element));
          attempt += 1
        ) {
          await page.keyboard.press("Tab");
          keyboardTabsToResume += 1;
        }
      } else {
        await resume.focus();
      }
      await expect(resume).toBeFocused();
      await resume.click({ trial: true });
      await expect(resume).toBeInViewport({ ratio: 1 });
      const sheetAudit =
        cell.viewport.width === COMPACT.width ? await settledSheetAudit(page) : null;
      const resumeBox = await resume.boundingBox();
      if (
        !resumeBox ||
        resumeBox.x < 0 ||
        resumeBox.y < 0 ||
        resumeBox.x + resumeBox.width > cell.viewport.width ||
        resumeBox.y + resumeBox.height > cell.viewport.height
      )
        throw new Error(`Station Resume is outside ${cell.name} viewport`);
      const actionImage = await page.screenshot({
        path: path.join(artifactRoot, `${cell.name}-resume.png`),
      });
      screenshots.push({ name: `${cell.name}-resume`, sha256: sha256(actionImage) });
      cells.push({
        name: cell.name,
        theme: cell.theme,
        fontSize: cell.fontSize,
        grayscale: cell.grayscale,
        resumeBox,
        keyboardTabsToResume,
        audit,
        sheetAudit,
      });
    }

    const discoveryTurnsBeforeResume = providerTurns.filter((turn) =>
      turn.startsWith("# Product discovery"),
    ).length;
    const activityRevisionBeforeResume = pausedSnapshot.snapshot?.activityRevision;
    if (activityRevisionBeforeResume === undefined)
      throw new Error("Paused activity revision was absent");
    const resume = directCardResume
      ? page.getByTestId(`factory-watch-${STATION_ID}-resume`)
      : page.getByTestId(`factory-station-${STATION_ID}-resume`).filter({ visible: true });
    await expect(resume).toBeVisible();
    if (directCardResume) expect(uiFactoryCommands).toEqual([]);
    await resume.click();
    if (directCardResume)
      await expect(page.getByRole("button", { name: "Back (Escape)", exact: true })).toHaveCount(0);
    await expect
      .poll(
        async () => {
          const controls = await stationControls(connectedClient, ref);
          const control = controls.controls.find((item) => item.stationId === STATION_ID);
          afterResume = { snapshot: controls.snapshot, control };
          return {
            factoryId: controls.snapshot?.factoryId,
            stationId: control?.stationId,
            generation: control?.generation,
            controlState: control?.controlState,
            status: control?.status,
            factoryStatus: controls.snapshot?.status,
            error: controls.snapshot?.error,
          };
        },
        { timeout: 30_000, intervals: [100] },
      )
      .toEqual({
        factoryId: ref.factoryId,
        stationId: STATION_ID,
        generation: discovery.generation + 1,
        controlState: null,
        status: "failed",
        factoryStatus: "needs_attention",
        error: expect.stringContaining("incomplete_station_contract"),
      });
    expect(providerTurns.filter((turn) => turn.startsWith("# Product discovery")).length).toBe(
      discoveryTurnsBeforeResume + 1,
    );
    expect(
      (afterResume as { snapshot?: PublicSnapshot }).snapshot?.activityRevision,
    ).toBeGreaterThan(activityRevisionBeforeResume);
    expect(uiStationCommands).toEqual([
      {
        factoryId: ref.factoryId,
        stationId: STATION_ID,
        kind: "resume",
        id: expect.any(String),
      },
    ]);
    if (directCardResume) expect(uiFactoryCommands).toEqual([]);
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
    if (daemon) {
      await daemon.close().catch((error) => cleanupErrors.push(`daemonClose: ${String(error)}`));
      await readFile(daemonLogPath).catch((error) =>
        cleanupErrors.push(`daemonLog: ${String(error)}`),
      );
    }
    const manifest = {
      schemaVersion: 1,
      scenario,
      publicMethods: [
        "factory.start",
        "factory.command",
        "factory.station.controls.get",
        "factory.station.control",
        "factory.snapshot",
      ],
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
        specSha256: sha256(
          await readFile(
            path.join(
              process.cwd(),
              "e2e/browser/software-factory-paused-worker-waiting.local.spec.ts",
            ),
          ),
        ),
        pluginPanesSha256: sha256(
          await readFile(path.join(pluginRoot, "src/factory-panes.client.tsx")),
        ),
        pluginPanesTestSha256: sha256(
          await readFile(path.join(pluginRoot, "src/factory-panes-permission.client.test.ts")),
        ),
        fakeAgentClientSha256: sha256(
          await readFile(
            path.resolve(process.cwd(), "../server/src/server/test-utils/fake-agent-client.ts"),
          ),
        ),
        fakeAgentClientTestSha256: sha256(
          await readFile(
            path.resolve(
              process.cwd(),
              "../server/src/server/test-utils/fake-agent-client-hold.test.ts",
            ),
          ),
        ),
      },
      port: daemon?.port ?? null,
      factoryId: factory?.factoryId ?? null,
      heldDiscoveryTurns,
      beforePause,
      pauseResult,
      paused,
      afterResume,
      uiStationCommands,
      uiFactoryCommands,
      providerTurns: providerTurns.map((turn) => ({
        sha256: sha256(Buffer.from(turn)),
        discovery: turn.startsWith("# Product discovery"),
        slash: turn.startsWith("/"),
      })),
      screenshots,
      cells,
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
    throw new Error(`Paused-worker cleanup failed: ${cleanupErrors.join("; ")}`);
}

test("paused Discovery worker shows amber WAITING and a reachable Resume", async ({
  page,
}, testInfo) => runPausedWorkerBoundary(page, testInfo, "sheet-matrix"));

test("compact Watch card offers direct Resume station", async ({ page }, testInfo) =>
  runPausedWorkerBoundary(page, testInfo, "compact-card"));

test("compact Light Watch card offers direct Resume station", async ({ page }, testInfo) =>
  runPausedWorkerBoundary(page, testInfo, "compact-card-light"));
