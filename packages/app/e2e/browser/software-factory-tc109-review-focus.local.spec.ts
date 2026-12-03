import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import {
  configureNativeFactoryCodex,
  configureScriptedFactoryCodex,
  scriptedFactoryCodexCommand,
} from "./factory-boundary-codex-mode";
import {
  FACTORY_PLUGIN_ID,
  invokeFactoryIntake,
  pairedFactoryPluginRoot,
  requireOk,
  writeIntakeArtifacts,
  type FactoryIntakeResult,
  type FactoryIntakeState,
  type FactorySettingsResult,
} from "../support/helpers/factory-local";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openSettingsSection } from "../support/helpers/settings";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";

const WIDE = { width: 1280, height: 800 };
const COMPACT = { width: 390, height: 844 };
const SETTINGS_KEY = "@openkals:app-settings";
const INK = "rgb(20, 18, 13)";
const PAPER = "rgb(250, 253, 247)";
const SPEC_PATH = "packages/app/e2e/browser/software-factory-tc109-review-focus.local.spec.ts";

interface PublicIntakeState extends FactoryIntakeState {
  plannerAgentId?: string | null;
  status?: string;
  approval?: unknown;
  factoryId?: string | null;
}

interface IntakeGetResult extends FactoryIntakeResult {
  readiness?: { phase: string; question: string | null; message: string | null };
}

interface FocusCell {
  theme: "light" | "dark";
  viewport: { width: number; height: number };
  baseSize: 14 | 21;
  route: string;
  before: { fill: string; outlineWidth: string; labelColor: string; height: number };
  focused: {
    outlineWidth: string;
    outlineStyle: string;
    outlineColor: string;
    outlineOffset: string;
    fill: string;
    labelColor: string;
    active: boolean;
  };
  screenshot: { path: string; bytes: number; sha256: string };
}

interface CleanupReceipt {
  retainedDaemonHome: string;
  plannerIdRecovered: string | null;
  plannerArchived: boolean;
  pluginRemoved: boolean;
  factoryProjectRemoved: boolean;
  seededWorkspaceRemoved: boolean;
  clientClosed: boolean;
  daemonStopped: boolean;
  portClosed: boolean;
  daemonLog: { path: string; bytes: number; sha256: string } | null;
  errors: string[];
}

interface ScenarioState {
  pluginInstalled: boolean;
  prepareAttempted: boolean;
  intakeCwd: string | null;
  intakeId: string | null;
  plannerId: string | null;
  factoryProjectId: string | null;
}

interface ScenarioEvidence {
  boundary: {
    providerBinding: string | null;
    workspaceId: string | null;
    intakeId: string | null;
    plannerId: string | null;
    factoryProjectId: string | null;
    defaultPortAccesses: string[];
  };
  readiness: IntakeGetResult["readiness"] | null;
  cells: FocusCell[];
  afterEnter: {
    reviewOpened: boolean;
    approval: unknown;
    factoryId: string | null;
    agentIdsBefore: string[];
    agentIdsAfter: string[];
  } | null;
}

type Client = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type Seed = Awaited<ReturnType<typeof seedWorkspace>>;

function revision(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function sha256File(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function writeScriptedCodex(openkalsHome: string): Promise<string> {
  const filename = path.join(openkalsHome, "fixtures", "fake-leaking-codex.cjs");
  const script = `#!/usr/bin/env node
let buffer = "";
let threadId = "tc109-thread";
let turns = 0;
function send(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }
function resultFor(method) {
  if (method === "initialize") return {};
  if (method === "collaborationMode/list") return { data: [] };
  if (method === "config/read" || method === "getUserSavedConfig") return { config: {} };
  if (method === "model/list") return { data: [{ id: "gpt-5.4", isDefault: true, defaultReasoningEffort: "medium" }] };
  if (method === "skills/list" || method === "thread/loaded/list") return { data: [] };
  if (method === "thread/start") return { thread: { id: threadId } };
  if (method === "thread/resume") return {};
  if (method === "thread/read") return { thread: { id: threadId, turns: [] } };
  return {};
}
function completeTurn(params) {
  turns += 1;
  const currentThread = params && typeof params.threadId === "string" ? params.threadId : threadId;
  const id = "tc109-turn-" + turns;
  send({ method: "turn/started", params: { threadId: currentThread, turn: { id } } });
  send({ method: "item/completed", params: { threadId: currentThread, item: {
    type: "agentMessage", id: "tc109-message-" + turns, text: "Brief ready for review."
  } } });
  send({ method: "turn/completed", params: { threadId: currentThread, turn: {
    id, status: "completed", error: null
  } } });
}
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  for (;;) {
    const newline = buffer.indexOf("\\n");
    if (newline === -1) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id !== undefined) send({ id: message.id, result: resultFor(message.method) });
    if (message.method === "turn/start") setTimeout(() => completeTurn(message.params), 10);
  }
});
`;
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, script);
  await chmod(filename, 0o755);
  return filename;
}

async function portIsClosed(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === "ECONNREFUSED") resolve(true);
      else reject(error);
    });
  });
}

async function seedBrowserHost(page: Page, daemon: IsolatedHostDaemon): Promise<void> {
  await page.setViewportSize(WIDE);
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(
    ({ host, preferences, settingsKey }) => {
      localStorage.setItem("@openkals:e2e", "1");
      localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
      localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
      if (!sessionStorage.getItem("@openkals:tc109-settings-once")) {
        const current = JSON.parse(localStorage.getItem(settingsKey) ?? "{}");
        localStorage.setItem(
          settingsKey,
          JSON.stringify({ ...current, theme: "auto", uiBaseFontSize: 14 }),
        );
        sessionStorage.setItem("@openkals:tc109-settings-once", "1");
      }
    },
    {
      host: buildSeededHost({
        serverId: daemon.serverId,
        endpoint: `127.0.0.1:${daemon.port}`,
        label: "TC-109 focus evidence host",
        nowIso: new Date().toISOString(),
      }),
      preferences: buildCreateAgentPreferences(),
      settingsKey: SETTINGS_KEY,
    },
  );
}

function requireContainedArtifactPaths(
  cwd: string,
  intake: PublicIntakeState,
  seedRepoPath: string,
): void {
  const root = path.resolve(cwd);
  const seedParent = path.dirname(path.resolve(seedRepoPath));
  if (!root.startsWith(`${seedParent}${path.sep}`)) {
    throw new Error(`Intake cwd is outside the disposable seeded-project parent: ${root}`);
  }
  for (const relative of [intake.briefPath, intake.recommendationPath]) {
    const target = path.resolve(root, relative);
    if (path.isAbsolute(relative) || !target.startsWith(`${root}${path.sep}`)) {
      throw new Error(`Intake artifact path escapes the returned project: ${relative}`);
    }
  }
}

async function waitForScriptedPlanner(
  client: Client,
  seed: Seed,
  cwd: string,
  onPlannerId: (id: string) => void,
): Promise<PublicIntakeState> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const result = (await invokeFactoryIntake(client, "factory.intake.get", {
      cwd,
    })) as IntakeGetResult;
    const intake = result.intake as PublicIntakeState | null;
    if (!result.ok || !intake) throw new Error(result.message ?? "Public intake get failed");
    if (intake.plannerAgentId) {
      onPlannerId(intake.plannerAgentId);
      const agent = await seed.client.fetchAgent({ agentId: intake.plannerAgentId });
      if (agent?.agent.status === "idle") return intake;
      if (agent?.agent.status === "error" || agent?.agent.status === "stopped") {
        throw new Error(`Scripted planner ended as ${agent.agent.status}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Scripted public planner did not reach idle within 90 seconds");
}

async function waitForReadyBrief(client: Client, cwd: string): Promise<IntakeGetResult> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = (await invokeFactoryIntake(client, "factory.intake.get", {
      cwd,
    })) as IntakeGetResult;
    if (result.ok && result.readiness?.phase === "ready_for_review") return result;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Public intake did not become ready_for_review after user-facing artifacts");
}

async function focusReviewByTab(page: Page, review: Locator): Promise<void> {
  await review.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await page.keyboard.press("Tab");
    const focused = await review.evaluate((element) => element === document.activeElement);
    if (focused) return;
  }
  throw new Error("Review brief was not reachable in 50 natural Tab presses");
}

async function captureFocusCell(
  page: Page,
  testInfo: TestInfo,
  theme: "light" | "dark",
  viewport: typeof WIDE,
  baseSize: 14 | 21,
): Promise<FocusCell> {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme });
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  await expect(planning).toBeVisible({ timeout: 30_000 });
  const review = planning.getByRole("button", { name: "Review brief", exact: true });
  await expect(review).toBeEnabled({ timeout: 30_000 });
  const expectedColor = theme === "light" ? INK : PAPER;
  await expect
    .poll(() =>
      planning
        .getByText("Plan your Factory", { exact: true })
        .evaluate((element) => getComputedStyle(element).color),
    )
    .toBe(expectedColor);
  const storedSize = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
    SETTINGS_KEY,
  );
  expect(storedSize).toBe(baseSize);
  await review.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const before = await review.evaluate((element) => {
    const style = getComputedStyle(element);
    const label = element.firstElementChild;
    if (label?.textContent?.trim() !== "Review brief") {
      throw new Error("Review brief action has no exact visible label child");
    }
    return {
      fill: style.backgroundColor,
      outlineWidth: style.outlineWidth,
      labelColor: getComputedStyle(label).color,
      height: element.getBoundingClientRect().height,
    };
  });
  expect(before.height).toBeGreaterThanOrEqual(44);
  expect(before.outlineWidth).not.toBe("2px");
  await focusReviewByTab(page, review);
  const focused = await review.evaluate((element) => {
    const style = getComputedStyle(element);
    const label = element.firstElementChild;
    if (label?.textContent?.trim() !== "Review brief") {
      throw new Error("Focused Review brief action has no exact visible label child");
    }
    return {
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      fill: style.backgroundColor,
      labelColor: getComputedStyle(label).color,
      active: element === document.activeElement,
    };
  });
  expect(focused).toEqual({
    outlineWidth: "2px",
    outlineStyle: "solid",
    outlineColor: expectedColor,
    outlineOffset: "2px",
    fill: before.fill,
    labelColor: before.labelColor,
    active: true,
  });
  const filename = testInfo.outputPath(`tc109-review-${theme}-${viewport.width}-${baseSize}.png`);
  const image = await page.screenshot({ path: filename });
  await testInfo.attach(path.basename(filename), { body: image, contentType: "image/png" });
  return {
    theme,
    viewport,
    baseSize,
    route: new URL(page.url()).pathname,
    before,
    focused,
    screenshot: {
      path: filename,
      bytes: image.length,
      sha256: createHash("sha256").update(image).digest("hex"),
    },
  };
}

async function setHighTextThroughAppearance(page: Page, planningRoute: string): Promise<void> {
  await page.setViewportSize(WIDE);
  await openSettings(page);
  await openSettingsSection(page, "appearance");
  const size = page.getByLabel("Size", { exact: true });
  await size.fill("21");
  await size.press("Tab");
  await expect(size).toHaveValue("21");
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
        SETTINGS_KEY,
      ),
    )
    .toBe(21);
  await page.goBack();
  await expect(page).toHaveURL(
    new RegExp(`${planningRoute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  );
  await expect(
    page.getByTestId("factory-planning").filter({ visible: true }).first(),
  ).toBeVisible();
}

interface CleanupInput {
  daemon: IsolatedHostDaemon;
  client: Client | null;
  seed: Seed | null;
  prepareAttempted: boolean;
  intakeCwd: string | null;
  intakeId: string | null;
  plannerId: string | null;
  factoryProjectId: string | null;
  pluginInstalled: boolean;
  receipt: CleanupReceipt;
  testInfo: TestInfo;
}

async function recoverPlannerId(input: CleanupInput): Promise<string | null> {
  const { client, prepareAttempted, intakeCwd, intakeId, receipt } = input;
  if (input.plannerId) return input.plannerId;
  if (prepareAttempted && client && intakeCwd && intakeId) {
    try {
      const result = (await invokeFactoryIntake(client, "factory.intake.get", {
        cwd: intakeCwd,
      })) as IntakeGetResult;
      const intake = result.intake as PublicIntakeState | null;
      if (!result.ok || intake?.id !== intakeId || !intake.plannerAgentId) {
        throw new Error(`Exact public intake ${intakeId} has no recoverable planner ID`);
      }
      receipt.plannerIdRecovered = intake.plannerAgentId;
      return intake.plannerAgentId;
    } catch (error) {
      receipt.errors.push(`recoverPlannerId: ${String(error)}`);
    }
  }
  return null;
}

async function archiveAndRemoveFactory(input: CleanupInput): Promise<boolean> {
  const { client, seed, prepareAttempted, factoryProjectId, pluginInstalled, receipt } = input;
  const plannerId = await recoverPlannerId(input);
  if (plannerId && seed) {
    try {
      await seed.client.archiveAgent(plannerId);
      const archived = await seed.client.fetchAgent({ agentId: plannerId });
      if (!archived?.agent.archivedAt) throw new Error(`Planner ${plannerId} has no archivedAt`);
      receipt.plannerArchived = true;
    } catch (error) {
      receipt.errors.push(`archivePlanner: ${String(error)}`);
    }
  } else if (prepareAttempted) {
    receipt.errors.push("Planner ID unavailable; preserving public project and fixture directory");
  }
  const safeToRemove = !prepareAttempted || receipt.plannerArchived;
  if (safeToRemove && client) {
    try {
      if (pluginInstalled) await client.removePlugin(FACTORY_PLUGIN_ID);
      receipt.pluginRemoved = true;
    } catch (error) {
      receipt.errors.push(`removePlugin: ${String(error)}`);
    }
  }
  if (receipt.pluginRemoved && client && (factoryProjectId || !prepareAttempted)) {
    try {
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId);
        const remaining = await client.fetchWorkspaces();
        if (remaining.entries.some((entry) => entry.projectId === factoryProjectId)) {
          throw new Error(`Factory project ${factoryProjectId} remains after public removal`);
        }
      }
      receipt.factoryProjectRemoved = true;
    } catch (error) {
      receipt.errors.push(`removeFactoryProject: ${String(error)}`);
    }
  }
  return safeToRemove;
}

async function removeSeededFixture(input: CleanupInput, safeToRemove: boolean): Promise<void> {
  const { seed, client, receipt } = input;
  if (receipt.factoryProjectRemoved && seed && client) {
    try {
      await seed.cleanup();
      const remaining = await client.fetchWorkspaces();
      if (remaining.entries.some((entry) => entry.projectId === seed.projectId)) {
        throw new Error(`Seed project ${seed.projectId} remains after public cleanup`);
      }
      const repoStillExists = await access(seed.repoPath).then(
        () => true,
        () => false,
      );
      if (repoStillExists) throw new Error(`Seed repo remains after cleanup: ${seed.repoPath}`);
      receipt.seededWorkspaceRemoved = true;
    } catch (error) {
      receipt.errors.push(`removeSeededWorkspace: ${String(error)}`);
    }
  }
  if (safeToRemove && seed && !client) {
    try {
      await seed.client.removeProject(seed.projectId);
      const projects = await seed.client.listProjects();
      if (projects.projects.some((project) => project.projectId === seed.projectId)) {
        throw new Error(`Seed project ${seed.projectId} remains after public removal`);
      }
      await seed.cleanup();
      const repoStillExists = await access(seed.repoPath).then(
        () => true,
        () => false,
      );
      if (repoStillExists) throw new Error(`Seed repo remains after cleanup: ${seed.repoPath}`);
      receipt.seededWorkspaceRemoved = true;
    } catch (error) {
      receipt.errors.push(`removeSeededWorkspace: ${String(error)}`);
    }
  }
}

async function closeAndRetainDaemon(input: CleanupInput): Promise<void> {
  const { client, daemon, receipt, testInfo } = input;
  if (client) {
    try {
      await client.close();
      receipt.clientClosed = true;
    } catch (error) {
      receipt.errors.push(`closeClient: ${String(error)}`);
    }
  }
  try {
    await daemon.close();
    receipt.daemonStopped = true;
    receipt.portClosed = await portIsClosed(daemon.port);
    if (!receipt.portClosed) receipt.errors.push(`Isolated port ${daemon.port} remains reachable`);
  } catch (error) {
    receipt.errors.push(`stopDaemon: ${String(error)}`);
  }
  try {
    const target = testInfo.outputPath("isolated-daemon.log");
    await copyFile(path.join(daemon.openkalsHome, "daemon.log"), target);
    const contents = await readFile(target);
    receipt.daemonLog = {
      path: target,
      bytes: contents.length,
      sha256: createHash("sha256").update(contents).digest("hex"),
    };
  } catch (error) {
    receipt.errors.push(`copyDaemonLog: ${String(error)}`);
  }
}

async function cleanupBoundary(input: CleanupInput): Promise<void> {
  const safeToRemove = await archiveAndRemoveFactory(input);
  await removeSeededFixture(input, safeToRemove);
  await closeAndRetainDaemon(input);
}

async function runPublicFocusScenario(input: {
  page: Page;
  testInfo: TestInfo;
  daemon: IsolatedHostDaemon;
  client: Client;
  seed: Seed;
  daemonHome: string;
  pluginRoot: string;
  evidence: ScenarioEvidence;
  state: ScenarioState;
}): Promise<void> {
  const { page, testInfo, daemon, client, seed, daemonHome, pluginRoot, evidence, state } = input;
  await seedBrowserHost(page, daemon);
  await configureNativeFactoryCodex(client);
  await configureScriptedFactoryCodex(client, { openkalsHome: daemonHome, enabled: true });
  await client.patchDaemonConfig({ pluginsEnabled: true });
  await client.installDirectoryPlugin(pluginRoot);
  state.pluginInstalled = true;
  const providerSnapshot = await client.getProvidersSnapshot({ cwd: seed.repoPath });
  const settings = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as FactorySettingsResult,
    "factory.settings.get",
  );
  const binding = settings.liveProviders.find((entry) =>
    entry.provider.startsWith("codex/"),
  )?.provider;
  if (!binding) {
    throw new Error(
      `Scripted Codex absent from public Factory provider catalog: ${JSON.stringify({ providerSnapshot, liveProviders: settings.liveProviders })}`,
    );
  }
  evidence.boundary.providerBinding = binding;
  state.prepareAttempted = true;
  const prepared = requireOk(
    await invokeFactoryIntake(client, "factory.intake.prepare", {
      requestId: `tc109-${seed.workspaceId}`,
      title: "Review focus evidence",
      shortGoal: "Build a small reading queue for a local preview.",
      project: {
        kind: "new",
        name: `tc109-focus-${randomUUID().slice(0, 8)}`,
        parentDirectory: path.dirname(seed.repoPath),
      },
      preferredPlannerProvider: binding,
    }),
    "factory.intake.prepare",
  );
  const intake = prepared.intake as PublicIntakeState | null;
  if (!intake) throw new Error("Public prepare returned no intake");
  evidence.boundary.workspaceId = intake.workspaceId;
  evidence.boundary.intakeId = intake.id;
  state.intakeCwd = intake.cwd;
  state.intakeId = intake.id;
  state.plannerId = intake.plannerAgentId ?? null;
  evidence.boundary.plannerId = state.plannerId;
  const factoryWorkspace = (await client.fetchWorkspaces()).entries.find(
    (entry) => entry.id === intake.workspaceId,
  );
  state.factoryProjectId = factoryWorkspace?.projectId ?? null;
  evidence.boundary.factoryProjectId = state.factoryProjectId;
  if (!state.factoryProjectId) throw new Error("Prepared Factory has no public project owner");
  requireContainedArtifactPaths(intake.cwd, intake, seed.repoPath);
  const idleIntake = await waitForScriptedPlanner(client, seed, intake.cwd, (id) => {
    state.plannerId = id;
    evidence.boundary.plannerId = id;
  });
  state.plannerId = idleIntake.plannerAgentId ?? null;
  evidence.boundary.plannerId = state.plannerId;
  if (!state.plannerId) throw new Error("Scripted planner reached idle without a public agent ID");
  await writeIntakeArtifacts(intake.cwd, idleIntake, {
    goal: "Build a small reading queue for a local preview.",
  });
  const ready = await waitForReadyBrief(client, intake.cwd);
  evidence.readiness = ready.readiness;
  const beforeReview = ready.intake as PublicIntakeState | null;
  expect(beforeReview?.review ?? null).toBeNull();
  expect(beforeReview?.plannerAgentId).toBe(state.plannerId);

  await gotoAppShell(page);
  const planningRoute = buildHostWorkspaceRoute(daemon.serverId, intake.workspaceId);
  await page.goto(planningRoute);
  await expect(page.getByTestId("factory-planning").filter({ visible: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  for (const { theme, viewport } of [
    { theme: "light" as const, viewport: WIDE },
    { theme: "light" as const, viewport: COMPACT },
    { theme: "dark" as const, viewport: COMPACT },
    { theme: "dark" as const, viewport: WIDE },
  ]) {
    evidence.cells.push(await captureFocusCell(page, testInfo, theme, viewport, 14));
  }
  await setHighTextThroughAppearance(page, planningRoute);
  for (const theme of ["light", "dark"] as const) {
    evidence.cells.push(await captureFocusCell(page, testInfo, theme, COMPACT, 21));
  }
  const agentIdsBefore = (await seed.client.fetchAgents({ scope: "active" })).entries
    .map(({ agent }) => agent.id)
    .sort();
  await page.keyboard.press("Enter");
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  await expect(planning.getByText("Review your brief", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const reviewed = (await invokeFactoryIntake(client, "factory.intake.get", {
    cwd: intake.cwd,
  })) as IntakeGetResult;
  const afterIntake = reviewed.intake as PublicIntakeState | null;
  if (!reviewed.ok || !afterIntake)
    throw new Error(reviewed.message ?? "Public intake disappeared after Enter");
  const agentIdsAfter = (await seed.client.fetchAgents({ scope: "active" })).entries
    .map(({ agent }) => agent.id)
    .sort();
  evidence.afterEnter = {
    reviewOpened: true,
    approval: afterIntake.approval ?? null,
    factoryId: afterIntake.factoryId ?? null,
    agentIdsBefore,
    agentIdsAfter,
  };
  expect(afterIntake.review).not.toBeNull();
  expect(evidence.afterEnter.approval).toBeNull();
  expect(evidence.afterEnter.factoryId).toBeNull();
  expect(agentIdsAfter).toEqual(agentIdsBefore);
  expect(evidence.cells).toHaveLength(6);
  expect(evidence.boundary.defaultPortAccesses).toEqual([]);
}

test.describe("Software Factory TC-109 Review focus", () => {
  test.describe.configure({ timeout: 180_000 });

  test("uses the neutral focus ring on Review brief through a public scripted planner", async ({
    page,
  }, testInfo) => {
    const tempRoot = process.env.OPENKALS_E2E_TEMP_ROOT;
    if (!tempRoot) throw new Error("OPENKALS_E2E_TEMP_ROOT must point to disposable evidence");
    await mkdir(tempRoot, { recursive: true });
    const daemonHome = await mkdtemp(path.join(tempRoot, "tc109-daemon-home-"));
    const scriptPath = await writeScriptedCodex(daemonHome);
    const hostRoot = path.resolve(__dirname, "../../../..");
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const daemon = await startIsolatedHostDaemon(`srv_tc109_${randomUUID().slice(0, 12)}`, {
      openkalsHome: daemonHome,
      preserveHome: true,
    });
    expect(daemon.port).not.toBe(6767);
    let seed: Seed | null = null;
    let client: Client | null = null;
    const evidencePath = testInfo.outputPath("tc109-review-focus-manifest.json");
    const receipt: CleanupReceipt = {
      retainedDaemonHome: daemonHome,
      plannerIdRecovered: null,
      plannerArchived: false,
      pluginRemoved: false,
      factoryProjectRemoved: false,
      seededWorkspaceRemoved: false,
      clientClosed: false,
      daemonStopped: false,
      portClosed: false,
      daemonLog: null,
      errors: [],
    };
    const evidence = {
      schemaVersion: 1,
      completed: false,
      scope:
        "Scripted local Codex provider, public Factory intake and browser UI; no real authentication",
      sources: {
        hostRevision: revision(hostRoot),
        pluginRevision: revision(pluginRoot),
        specSha256: await sha256File(path.join(hostRoot, SPEC_PATH)),
        pluginPanelSha256: await sha256File(path.join(pluginRoot, "src/intake/panel.client.tsx")),
        pluginTestSha256: await sha256File(
          path.join(pluginRoot, "src/intake/panel.client.test.ts"),
        ),
        scriptSha256: await sha256File(scriptPath),
      },
      boundary: {
        daemonHome,
        daemonPort: daemon.port,
        daemonPid: daemon.getPid() ?? null,
        scriptedCommand: scriptedFactoryCodexCommand(daemonHome),
        providerBinding: null as string | null,
        defaultPortAccesses: [] as string[],
        workspaceId: null as string | null,
        intakeId: null as string | null,
        plannerId: null as string | null,
        factoryProjectId: null as string | null,
      },
      readiness: null as IntakeGetResult["readiness"] | null,
      cells: [] as FocusCell[],
      afterEnter: null as {
        reviewOpened: boolean;
        approval: unknown;
        factoryId: string | null;
        agentIdsBefore: string[];
        agentIdsAfter: string[];
      } | null,
      cleanup: receipt,
      failure: null as string | null,
    };
    const observePort = (url: string) => {
      if (new URL(url).port === "6767") evidence.boundary.defaultPortAccesses.push(url);
    };
    page.on("request", (request) => observePort(request.url()));
    page.on("websocket", (socket) => observePort(socket.url()));
    const state: ScenarioState = {
      pluginInstalled: false,
      prepareAttempted: false,
      intakeCwd: null,
      intakeId: null,
      plannerId: null,
      factoryProjectId: null,
    };
    let failure: unknown = null;
    try {
      seed = await seedWorkspace({ repoPrefix: "factory-tc109-", port: daemon.port });
      const disposableParent = await realpath(tempRoot);
      if (path.dirname(path.resolve(seed.repoPath)) !== disposableParent) {
        throw new Error(`Seed repo is outside disposable root: ${seed.repoPath}`);
      }
      client = await connectNewWorkspaceDaemonClient({ port: daemon.port, ownProjects: false });
      await runPublicFocusScenario({
        page,
        testInfo,
        daemon,
        client,
        seed,
        daemonHome,
        pluginRoot,
        evidence,
        state,
      });
    } catch (error) {
      failure = error;
      evidence.failure = error instanceof Error ? error.message : String(error);
    } finally {
      await cleanupBoundary({
        daemon,
        client,
        seed,
        prepareAttempted: state.prepareAttempted,
        intakeCwd: state.intakeCwd,
        intakeId: state.intakeId,
        plannerId: state.plannerId,
        factoryProjectId: state.factoryProjectId,
        pluginInstalled: state.pluginInstalled,
        receipt,
        testInfo,
      });
      evidence.completed =
        failure === null &&
        evidence.cells.length === 6 &&
        evidence.afterEnter?.reviewOpened === true &&
        evidence.boundary.defaultPortAccesses.length === 0 &&
        receipt.errors.length === 0 &&
        receipt.plannerArchived &&
        receipt.pluginRemoved &&
        receipt.factoryProjectRemoved &&
        receipt.seededWorkspaceRemoved &&
        receipt.clientClosed &&
        receipt.daemonStopped &&
        receipt.portClosed &&
        receipt.daemonLog !== null;
      await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      await testInfo.attach("TC-109 Review focus manifest", {
        path: evidencePath,
        contentType: "application/json",
      });
    }
    if (failure) throw failure;
    expect(receipt.errors).toEqual([]);
    expect(evidence.completed).toBe(true);
  });
});
