import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type TestInfo } from "@playwright/test";
import {
  FACTORY_PLUGIN_ID,
  archiveFactoryForCleanup,
  catalogTemplate,
  invokeFactoryRpc,
  launchCatalogSimpleApp,
  pairedFactoryPluginRoot,
  snapshotFactory,
  type FactoryPluginClient,
  type FactorySnapshot,
} from "../support/helpers/factory-local";

const TEST_TIMEOUT_MS = 180_000;
const SLC = "Simple, Lovable, Complete (SLC)";
const GOAL = "Build a small, tested focus-list app for people organizing today's tasks.";
const TEMPLATE_ID = "software-application.v1";

interface BoundaryDaemon {
  port: number;
  openkalsHome: string;
  staticDir: string;
  close(): Promise<void>;
}

interface BoundaryClient extends FactoryPluginClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  fetchAgents(input: unknown): Promise<unknown>;
  fetchWorkspaces(): Promise<{
    entries: Array<{ id: string; projectId: string | null }>;
  }>;
  patchDaemonConfig(input: unknown): Promise<unknown>;
  installDirectoryPlugin(root: string): Promise<unknown>;
  removePlugin(pluginId: string): Promise<unknown>;
  removeProject(projectId: string): Promise<unknown>;
}

interface BoundaryState {
  daemon: BoundaryDaemon | null;
  client: BoundaryClient | null;
  launched: { cwd: string; workspaceId: string; factoryId: string } | null;
  lastSnapshot: FactorySnapshot | null;
  projectId: string | null;
  providerTurns: string[];
  archived: boolean;
  cleanupErrors: string[];
}

function discoveryTask(snapshot: FactorySnapshot) {
  return snapshot.watch.tasks.find((task) => task.id === "station_discovery");
}

function discoveryProviderTurn(turns: string[]): string | undefined {
  return turns.find(
    (turn) =>
      turn.includes("Factory goal:") && turn.includes("Discovery goal:") && turn.includes(SLC),
  );
}

async function startBoundary(
  state: BoundaryState,
  pluginRoot: string,
  daemonLogPath: string,
): Promise<BoundaryClient> {
  const daemonModule = await import(
    path.resolve(process.cwd(), "../server/src/server/test-utils/openkals-daemon.ts")
  );
  const agentModule = await import(
    path.resolve(process.cwd(), "../server/src/server/test-utils/fake-agent-client.ts")
  );
  const clientModule = await import(
    path.resolve(process.cwd(), "../server/src/server/test-utils/daemon-client.ts")
  );
  const loggerModule = await import(path.resolve(process.cwd(), "../server/src/server/logger.ts"));
  const daemon: BoundaryDaemon = await daemonModule.createTestopenKalsDaemon({
    mcpEnabled: false,
    cleanup: false,
    logger: loggerModule.createRootLogger({
      log: { console: { level: "fatal" }, file: { level: "info", path: daemonLogPath } },
    }),
    agentClients: agentModule.createTestAgentClients({
      onStartTurn(prompt: unknown) {
        state.providerTurns.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt));
      },
    }),
  });
  state.daemon = daemon;
  expect(daemon.port).toBeGreaterThan(0);
  expect(daemon.port).not.toBe(6767);
  const client: BoundaryClient = new clientModule.DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.79.1",
  });
  state.client = client;
  await client.connect();
  await client.fetchAgents({ subscribe: { subscriptionId: "factory-station-goal-boundary" } });
  await client.patchDaemonConfig({ pluginsEnabled: true });
  await client.installDirectoryPlugin(pluginRoot);
  return client;
}

async function waitForCommissionedDiscovery(
  state: BoundaryState,
  client: BoundaryClient,
  factory: NonNullable<BoundaryState["launched"]>,
): Promise<void> {
  const deadline = Date.now() + 90_000;
  const acceptedRevisions = new Set<number>();
  while (Date.now() < deadline) {
    const snapshot = await snapshotFactory(client, factory);
    state.lastSnapshot = snapshot;
    if (
      discoveryTask(snapshot)?.instructions?.includes(SLC) &&
      discoveryProviderTurn(state.providerTurns)
    )
      return;
    if (
      snapshot.pendingDecision?.id === "accept_plan" &&
      !acceptedRevisions.has(snapshot.revision)
    ) {
      acceptedRevisions.add(snapshot.revision);
      const accepted = await invokeFactoryRpc(client, "factory.command", {
        ...factory,
        command: {
          id: `cmd_accept_station_goal_${snapshot.revision}`,
          kind: "accept_plan",
          expectedRevision: snapshot.revision,
        },
      });
      if (!accepted.ok && accepted.code !== "stale_revision") {
        throw new Error(accepted.message ?? `accept_plan failed: ${accepted.code}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Commissioned Discovery instructions did not reach Watch and fake provider");
}

async function proveBoundary(
  state: BoundaryState,
  client: BoundaryClient,
  projectParent: string,
  testInfo: TestInfo,
): Promise<void> {
  const template = await catalogTemplate(client, TEMPLATE_ID);
  expect(template.revision).toBe(3);
  const stations = template.stations as Array<{ id: string; instructions: string }>;
  expect(stations.find((station) => station.id === "discovery")?.instructions).toContain(SLC);

  const factory = await launchCatalogSimpleApp(client, {
    requestPrefix: `station-goal-${testInfo.parallelIndex}`,
    parentDirectory: projectParent,
    name: "station-goal-proof",
    title: "Station Goal proof",
    shortGoal: GOAL,
    templateId: TEMPLATE_ID,
    templateSelection: "catalog",
  });
  state.launched = factory;
  const listed = await client.fetchWorkspaces();
  state.projectId =
    listed.entries.find((entry) => entry.id === factory.workspaceId)?.projectId ?? null;
  await waitForCommissionedDiscovery(state, client, factory);

  const snapshot = state.lastSnapshot;
  if (!snapshot) throw new Error("Public Factory snapshot was not available");
  const instructions = discoveryTask(snapshot)?.instructions;
  expect(instructions).toContain(SLC);
  expect(instructions).toContain("docs/requirements.md");
  expect(snapshot.goal).toContain(GOAL);
  expect(snapshot.goal).not.toContain(SLC);
  const providerTurn = discoveryProviderTurn(state.providerTurns);
  if (!providerTurn) throw new Error("Fake provider did not receive the Discovery Goal");
  expect(providerTurn).toContain("Factory goal:");
  expect(providerTurn).toContain("Discovery goal:");
  expect(providerTurn).toContain(SLC);
}

async function closeBoundary(state: BoundaryState): Promise<void> {
  const { client, launched } = state;
  if (client && launched) {
    try {
      const result = await archiveFactoryForCleanup(client, launched);
      state.archived = result.status === "archived";
    } catch (error) {
      state.cleanupErrors.push(`archive: ${String(error)}`);
    }
    if (!state.archived) state.cleanupErrors.push("Fresh public snapshot did not confirm archive");
  }
  if (client && state.archived) {
    await client
      .removePlugin(FACTORY_PLUGIN_ID)
      .catch((error) => state.cleanupErrors.push(`removePlugin: ${String(error)}`));
    if (state.projectId) {
      await client
        .removeProject(state.projectId)
        .catch((error) => state.cleanupErrors.push(`removeProject: ${String(error)}`));
    }
  }
  if (client)
    await client
      .close()
      .catch((error) => state.cleanupErrors.push(`clientClose: ${String(error)}`));
  if (state.daemon)
    await state.daemon
      .close()
      .catch((error) => state.cleanupErrors.push(`daemonClose: ${String(error)}`));
}

function errorMessage(error: unknown): string | null {
  if (error === null) return null;
  return error instanceof Error ? error.message : String(error);
}

async function writeBoundaryManifest(
  state: BoundaryState,
  pluginRoot: string,
  projectParent: string,
  artifactRoot: string,
  error: unknown,
  testInfo: TestInfo,
): Promise<void> {
  const manifest = {
    boundary: "public catalog/intake/snapshot RPC on isolated daemon with fake providers",
    daemonPort: state.daemon?.port ?? null,
    pluginRoot,
    projectParent,
    catalogTemplateId: TEMPLATE_ID,
    catalogRevision: 3,
    factoryId: state.launched?.factoryId ?? null,
    snapshotStatus: state.lastSnapshot?.status ?? null,
    discoveryInstructions: state.lastSnapshot
      ? (discoveryTask(state.lastSnapshot)?.instructions ?? null)
      : null,
    discoveryProviderTurns: state.providerTurns
      .filter((turn) => turn.includes("Discovery goal:"))
      .map((turn) => ({ sha256: createHash("sha256").update(turn).digest("hex"), text: turn })),
    archived: state.archived,
    cleanupErrors: state.cleanupErrors,
    error: errorMessage(error),
  };
  const manifestPath = path.join(artifactRoot, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await testInfo.attach("station-goal-public-boundary", {
    path: manifestPath,
    contentType: "application/json",
  });
}

async function removeSuccessfulFixture(state: BoundaryState, projectParent: string): Promise<void> {
  if (state.daemon) {
    await rm(state.daemon.staticDir, { recursive: true, force: true });
    await rm(path.dirname(state.daemon.openkalsHome), { recursive: true, force: true });
  }
  await rm(projectParent, { recursive: true, force: true });
}

test("revision-3 Discovery Station Goal reaches saved Watch and the fake provider turn", async ({
  browserName,
}, testInfo) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  expect(browserName).toBe("chromium");
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const projectParent = await mkdtemp(path.join(tmpdir(), "factory-station-goal-boundary-"));
  const artifactRoot = testInfo.outputPath("station-goal-public-boundary");
  await mkdir(artifactRoot, { recursive: true });
  const state: BoundaryState = {
    daemon: null,
    client: null,
    launched: null,
    lastSnapshot: null,
    projectId: null,
    providerTurns: [],
    archived: false,
    cleanupErrors: [],
  };
  let primaryError: unknown = null;
  try {
    const client = await startBoundary(
      state,
      pluginRoot,
      path.join(artifactRoot, "isolated-daemon.log"),
    );
    await proveBoundary(state, client, projectParent, testInfo);
  } catch (error) {
    primaryError = error;
  }
  await closeBoundary(state);
  await writeBoundaryManifest(
    state,
    pluginRoot,
    projectParent,
    artifactRoot,
    primaryError,
    testInfo,
  );
  if (primaryError === null && state.archived && state.cleanupErrors.length === 0) {
    await removeSuccessfulFixture(state, projectParent);
  }
  if (primaryError !== null) throw primaryError;
  if (state.cleanupErrors.length > 0)
    throw new Error(`Station Goal fixture cleanup failed: ${state.cleanupErrors.join("; ")}`);
});
