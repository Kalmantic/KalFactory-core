import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { access, copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProviderUsage } from "@openkals/protocol/messages";
import { expect, test, type Page } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  FACTORY_PLUGIN_ID,
  archiveFactoryForCleanup,
  expectIndependentOpenCodeClaudePair,
  expectVerifiedOpenCodeDelivery,
  factoryHostReceiptPathForEvidence,
  firstEligibleClaudeBinding,
  launchCatalogSimpleApp,
  makerHostTurnRunning,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  readFactoryHostEvidenceSource,
  requireOk,
  resolveFactoryHostEvidenceSources,
  simpleAppTemplate,
  snapshotFactory,
  taskByRole,
  waitForFactorySnapshot,
  waitForVerifiedFactoryAfterQuotaWalk,
  type FactorySettingsResult,
  type FactorySnapshot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";

const SPEC_PATH = "packages/app/e2e/browser/software-factory-current-header-live.local.spec.ts";
const PLUGIN_PANES = "src/factory-panes.client.tsx";
const PLUGIN_KIT = "src/factory-floor-kit.client.tsx";
const APP_SETTINGS_KEY = "@openkals:app-settings";
const WIDE = { width: 1280, height: 900 };
const COMPACT = { width: 390, height: 844 };
const TERM_BLACK = "rgb(17, 17, 17)";
const TERM_GREEN = "rgb(119, 216, 138)";
const LIVE_TIMEOUT_MS = 240 * 60 * 1000;
const EXPECTED_CAPTURE_COUNT = 20;

type FactoryClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type SeededWorkspace = Awaited<ReturnType<typeof seedWorkspace>>;
type Theme = "light" | "dark";
type Variant = "wide" | "compact" | "compact-high-text" | "compact-grayscale";
type Phase = "working" | "done";
interface FactoryRef {
  cwd: string;
  workspaceId: string;
  factoryId: string;
}

interface SourceState {
  hostRevision: string;
  pluginRevision: string;
  hostStatus: string[];
  pluginStatus: string[];
  specSha256: string;
  panesSha256: string;
  kitSha256: string;
}

interface Capture {
  name: string;
  sha256: string;
  bytes: number;
  viewport: { width: number; height: number };
  theme: Theme;
  fontSize: 14 | 21;
  grayscale: boolean;
  audit: Record<string, unknown>;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 5_000 }).trim();
}

function safeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/quota|credit|balance|usage exceeded/i.test(message)) return "quota";
  if (/auth|forbidden|unauthoriz|sign.in|access denied|403/i.test(message)) return "auth";
  if (/permission/i.test(message)) return "permission";
  if (/timeout|timed out/i.test(message)) return "timeout";
  return "other";
}

function isStrictChildPath(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function retainedRoot(): string {
  const root = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  if (!root || !path.isAbsolute(root)) {
    throw new Error("A unique absolute OPENKALS_E2E_TEMP_ROOT is required");
  }
  if (process.env.E2E_KEEP_OPENKALS_HOME !== "1") {
    throw new Error("E2E_KEEP_OPENKALS_HOME=1 is required for fail-closed recovery");
  }
  const resolved = path.resolve(root);
  const actual = realpathSync(resolved);
  const artifactParent = realpathSync("/Users/k/OpenkTest");
  if (actual !== resolved || !isStrictChildPath(artifactParent, actual)) {
    throw new Error("The artifact root must be a real directory under /Users/k/OpenkTest");
  }
  if (!/^factory-current-header-(?:[a-z]+-)?[A-Za-z0-9]{6,}$/.test(path.basename(actual))) {
    throw new Error("The artifact root requires a unique factory-current-header suffix");
  }
  if ((statSync(actual).mode & 0o777) !== 0o700) {
    throw new Error("The artifact root must have mode 0700");
  }
  for (const forbidden of [
    path.resolve(process.cwd(), "../.."),
    "/Users/k/work/Software-Factory-Plugins-0791-local-e2e",
    "/Users/k/.openkals",
  ]) {
    const forbiddenReal = realpathSync(forbidden);
    if (
      actual === forbiddenReal ||
      isStrictChildPath(actual, forbiddenReal) ||
      isStrictChildPath(forbiddenReal, actual)
    ) {
      throw new Error("The artifact root overlaps a source checkout or source home");
    }
  }
  return actual;
}

// Opt-in runs validate the private root before Playwright can start the isolated worker.
if (process.env.E2E_FACTORY_PREFLIGHT === "1" || process.env.E2E_FACTORY_LIVE_APPROVED === "1") {
  retainedRoot();
}

async function assertStrictOwnedChild(parent: string, child: string): Promise<void> {
  const [parentReal, childReal] = await Promise.all([realpath(parent), realpath(child)]);
  expect(isStrictChildPath(parentReal, childReal)).toBe(true);
}

async function assertOwnedFactoryProject(
  client: FactoryClient,
  input: {
    factory: FactoryRef;
    factoryProjectId: string;
    seedRepoPath: string;
    baselineProjectIds: ReadonlySet<string>;
  },
): Promise<void> {
  const { factory, factoryProjectId, seedRepoPath, baselineProjectIds } = input;
  const freshProjects = (await client.listProjects()).projects;
  const freshWorkspaces = (await client.fetchWorkspaces()).entries;
  expect(baselineProjectIds.has(factoryProjectId)).toBe(false);
  expect(freshProjects.filter((project) => project.projectId === factoryProjectId)).toHaveLength(1);
  const ownedFactoryWorkspace = freshWorkspaces.filter(
    (entry) => entry.id === factory.workspaceId && entry.projectId === factoryProjectId,
  );
  expect(ownedFactoryWorkspace).toHaveLength(1);
  await assertStrictOwnedChild(seedRepoPath, factory.cwd);
  await assertStrictOwnedChild(seedRepoPath, ownedFactoryWorkspace[0]!.projectRootPath);
  await assertStrictOwnedChild(seedRepoPath, ownedFactoryWorkspace[0]!.workspaceDirectory);
}

async function sourceState(hostRoot: string, pluginRoot: string): Promise<SourceState> {
  return {
    hostRevision: git(hostRoot, "rev-parse", "HEAD"),
    pluginRevision: git(pluginRoot, "rev-parse", "HEAD"),
    hostStatus: git(hostRoot, "status", "--short").split("\n").filter(Boolean),
    pluginStatus: git(pluginRoot, "status", "--short").split("\n").filter(Boolean),
    specSha256: sha256(await readFile(path.join(hostRoot, SPEC_PATH))),
    panesSha256: sha256(await readFile(path.join(pluginRoot, PLUGIN_PANES))),
    kitSha256: sha256(await readFile(path.join(pluginRoot, PLUGIN_KIT))),
  };
}

async function exactSourcePreflight(hostRoot: string, pluginRoot: string): Promise<SourceState> {
  expect(pluginRoot).toBe("/Users/k/work/Software-Factory-Plugins-0791-local-e2e");
  expect(git(hostRoot, "rev-parse", "HEAD")).toBe(git(hostRoot, "rev-parse", "origin/main"));
  expect(git(pluginRoot, "rev-parse", "HEAD")).toBe(git(pluginRoot, "rev-parse", "origin/main"));
  const state = await sourceState(hostRoot, pluginRoot);
  expect(state.hostStatus).toEqual([]);
  expect(state.pluginStatus).toEqual([]);
  expect(state.hostRevision).toBe(process.env.E2E_EXPECTED_HOST_REVISION);
  expect(state.pluginRevision).toBe(process.env.E2E_EXPECTED_PLUGIN_REVISION);
  expect(state.specSha256).toBe(process.env.E2E_EXPECTED_SPEC_SHA256);
  expect(state.panesSha256).toBe(process.env.E2E_EXPECTED_PANES_SHA256);
  expect(state.kitSha256).toBe(process.env.E2E_EXPECTED_KIT_SHA256);
  expect(process.env.E2E_FORK_OPENKALS_HOME_FROM).toBe("/Users/k/.openkals");
  await access("/Users/k/.openkals/config.json");
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const daemonPort = Number(getE2EDaemonPort());
  expect(daemonPort).toBeGreaterThan(10_000);
  expect(daemonPort).not.toBe(6767);
  const targetHome = process.env.E2E_OPENKALS_HOME?.trim();
  expect(targetHome).toBeTruthy();
  const actualHome = realpathSync(targetHome!);
  expect(isStrictChildPath(retainedRoot(), actualHome)).toBe(true);
  expect(actualHome).not.toBe(realpathSync("/Users/k/.openkals"));
  return state;
}

async function retainDaemonLog(directory: string) {
  const home = process.env.E2E_OPENKALS_HOME?.trim();
  if (!home) throw new Error("The isolated daemon home is unavailable");
  const destination = path.join(directory, "isolated-daemon.log");
  await copyFile(path.join(home, "daemon.log"), destination);
  const bytes = await readFile(destination);
  return { name: "isolated-daemon.log", bytes: bytes.length, sha256: sha256(bytes) };
}

async function installFactory(client: FactoryClient, pluginRoot: string) {
  const previous = (await client.getDaemonConfig()).config.pluginsEnabled ?? false;
  await client.patchDaemonConfig({ pluginsEnabled: true });
  try {
    await client.installDirectoryPlugin(pluginRoot);
  } catch (error) {
    await client.patchDaemonConfig({ pluginsEnabled: previous }).catch(() => undefined);
    throw error;
  }
  return previous;
}

async function removeFactory(client: FactoryClient, previousPluginsEnabled: boolean) {
  await client.removePlugin(FACTORY_PLUGIN_ID);
  await client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled });
  const applied = await client.getDaemonConfig();
  expect(applied.config.pluginsEnabled ?? false).toBe(previousPluginsEnabled);
}

interface OpenCodeProviderReadiness {
  previousEnabled: boolean;
  configReadbackEnabled: boolean;
  snapshotStatus: string;
  snapshotModelIds: string[];
  selectedMakerReady: boolean;
}

async function enableIsolatedOpenCodeProvider(
  client: FactoryClient,
  selectedMaker: string,
  previousEnabled: boolean,
): Promise<OpenCodeProviderReadiness> {
  await client.patchDaemonConfig({ providers: { opencode: { enabled: true } } });
  const readback = await client.getDaemonConfig();
  if (readback.config.providers.opencode?.enabled !== true) {
    throw new Error("The isolated daemon did not apply opencode provider enablement.");
  }

  const refresh = await client.refreshProvidersSnapshot({ providers: ["opencode"] });
  if (!refresh.acknowledged) {
    throw new Error("The isolated daemon did not acknowledge the global OpenCode catalog refresh.");
  }
  const deadline = Date.now() + 30_000;
  let entry: Awaited<ReturnType<FactoryClient["getProvidersSnapshot"]>>["entries"][number] | null =
    null;
  while (Date.now() < deadline) {
    const snapshot = await client.getProvidersSnapshot();
    entry = snapshot.entries.find(({ provider }) => provider === "opencode") ?? null;
    if (entry?.enabled && entry.status === "ready") break;
    if (!entry || entry.status !== "loading") {
      throw new Error(
        "The global OpenCode catalog is not ready after isolated provider enablement.",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!entry || !entry.enabled || entry.status !== "ready") {
    throw new Error(
      "The global OpenCode catalog did not become ready after isolated provider enablement.",
    );
  }
  const modelIds = (entry.models ?? []).map(({ id }) => id).sort();
  const selectedModelId = selectedMaker.slice("opencode/".length);
  if (!modelIds.includes(selectedModelId)) {
    throw new Error("The selected OpenCode Maker binding is absent from the ready global catalog.");
  }

  return {
    previousEnabled,
    configReadbackEnabled: true,
    snapshotStatus: entry.status,
    snapshotModelIds: modelIds,
    selectedMakerReady: true,
  };
}

async function readIsolatedOpenCodeEnabled(client: FactoryClient): Promise<boolean> {
  const before = await client.getDaemonConfig();
  const configured = before.config.providers.opencode;
  if (!configured || typeof configured.enabled !== "boolean") {
    throw new Error("The isolated daemon requires an explicit opencode provider enabled setting.");
  }
  return configured.enabled;
}

async function restoreIsolatedOpenCodeProvider(
  client: FactoryClient,
  previousEnabled: boolean,
): Promise<void> {
  await client.patchDaemonConfig({ providers: { opencode: { enabled: previousEnabled } } });
  const readback = await client.getDaemonConfig();
  if (readback.config.providers.opencode?.enabled !== previousEnabled) {
    throw new Error("The isolated daemon did not restore the original opencode provider setting.");
  }
}

function catalogSettings(client: FactoryClient) {
  return client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {}) as Promise<
    Omit<FactorySettingsResult, "liveProviders"> & {
      liveProviders: Array<{ provider: string; independenceClass?: string }>;
    }
  >;
}

async function publicProviderPreflight(client: FactoryClient) {
  const settings = requireOk(await catalogSettings(client), "factory.settings.get");
  const usageClient = client as FactoryClient & {
    listProviderUsage?: () => Promise<{ providers: ProviderUsage[] }>;
  };
  if (typeof usageClient.listProviderUsage !== "function") {
    throw new Error("Public provider usage is unavailable for Factory readiness preflight");
  }
  const usage = await usageClient.listProviderUsage();
  const checker = firstEligibleClaudeBinding(settings.liveProviders, usage.providers);
  const makerBindings = settings.liveProviders
    .filter(({ provider }) => /^opencode\/(opencode|opencode-go)\//.test(provider))
    .map(({ provider, independenceClass }) => ({
      provider,
      independenceClass: independenceClass ?? null,
    }));
  expect(makerBindings.length).toBeGreaterThan(0);
  const selectedMaker = process.env.E2E_FACTORY_MAKER_PROVIDER?.trim();
  expect(selectedMaker).toMatch(/^opencode\/(opencode|opencode-go)\//);
  expect(makerBindings.some(({ provider }) => provider === selectedMaker)).toBe(true);
  expect(makerBindings.find(({ provider }) => provider === selectedMaker)?.independenceClass).toBe(
    "opencode-agent",
  );
  expect(checker).toMatch(/^claude\//);
  expect(usage.providers.find(({ providerId }) => providerId === "claude")?.status).toBe(
    "available",
  );
  const openCodeUsage = usage.providers.filter(({ providerId }) => providerId === "opencode");
  if (openCodeUsage.length > 1) {
    throw new Error("Public provider usage returned multiple OpenCode records.");
  }
  const openCodeUsageEntry = openCodeUsage[0];
  if (openCodeUsageEntry?.status === "error") {
    const category = safeFailure(openCodeUsageEntry.error);
    throw new Error(`OpenCode public usage is not ready: ${category}.`);
  }
  if (
    openCodeUsageEntry?.status === "available" &&
    ([...openCodeUsageEntry.windows, ...(openCodeUsageEntry.balances ?? [])].some(
      (item) =>
        item.tone === "danger" ||
        ("remainingPct" in item && item.remainingPct === 0) ||
        ("usedPct" in item && item.usedPct === 100) ||
        ("remaining" in item && item.remaining === 0),
    ) as boolean)
  ) {
    throw new Error("OpenCode public usage reports exhausted quota.");
  }
  return {
    makerBindings,
    selectedMaker,
    checkerBinding: checker,
    claudeUsageStatus: usage.providers.find(({ providerId }) => providerId === "claude")?.status,
    openCodeUsageStatus: openCodeUsageEntry?.status ?? "unknown",
    openCodeUsageVerified: openCodeUsageEntry?.status === "available",
    providerUsageCount: usage.providers.length,
  };
}

// A Factory that failed to return an ID must not be inferred absent from project listings.
// The shared project-ownership fixture would remove that possibly live Factory's project.
const factoryTest = test.extend<{ projectOwnership: void }>({
  projectOwnership: async ({ e2eWorkerClient }, provide) => {
    void e2eWorkerClient;
    await provide();
  },
});
factoryTest.use({ e2eForkProviders: ["opencode"] });

factoryTest.describe("current-source Factory header preflight", () => {
  factoryTest.skip(process.env.E2E_FACTORY_PREFLIGHT !== "1", "Explicit isolated preflight only");

  // The preflight owns independent provider restoration and evidence retention.
  // eslint-disable-next-line complexity
  factoryTest("reads only the public catalog and usage, without launching a Factory", async () => {
    factoryTest.setTimeout(120_000);
    const hostRoot = path.resolve(process.cwd(), "../..");
    const pluginRoot = pairedFactoryPluginRoot();
    const directory = path.join(retainedRoot(), "current-header-preflight");
    await mkdir(directory, { recursive: true });
    const audit = {
      sourceBefore: await exactSourcePreflight(hostRoot, pluginRoot),
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      factoryLaunchAttempted: false,
      pluginInstallAttempted: false,
      openCodeProvider: null as OpenCodeProviderReadiness | null,
      publicProviderPreflight: null as Awaited<ReturnType<typeof publicProviderPreflight>> | null,
      cleanup: {
        pluginRemoved: false,
        configRestored: false,
        openCodeProviderRestored: false,
        clientClosed: false,
        retainedForRecovery: false,
      },
      daemonLog: null as Awaited<ReturnType<typeof retainDaemonLog>> | null,
      sourceAfter: null as SourceState | null,
      failureCategory: null as string | null,
      completed: false,
    };
    let client: FactoryClient | null = null;
    let previousPluginsEnabled: boolean | null = null;
    let previousOpenCodeEnabled: boolean | null = null;
    let failure: unknown = null;
    const recoveryMarker = path.join(directory, "RECOVERY_REQUIRED.json");
    try {
      client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
      const selectedMaker = process.env.E2E_FACTORY_MAKER_PROVIDER?.trim();
      expect(selectedMaker).toMatch(/^opencode\/(opencode|opencode-go)\//);
      previousOpenCodeEnabled = await readIsolatedOpenCodeEnabled(client);
      audit.openCodeProvider = await enableIsolatedOpenCodeProvider(
        client,
        selectedMaker!,
        previousOpenCodeEnabled,
      );
      audit.pluginInstallAttempted = true;
      previousPluginsEnabled = await installFactory(client, pluginRoot);
      audit.publicProviderPreflight = await publicProviderPreflight(client);
    } catch (error) {
      audit.failureCategory = safeFailure(error);
      failure = error;
    } finally {
      if (client && previousOpenCodeEnabled !== null) {
        try {
          await restoreIsolatedOpenCodeProvider(client, previousOpenCodeEnabled);
          audit.cleanup.openCodeProviderRestored = true;
        } catch {
          audit.failureCategory ??= "opencode_restore";
          audit.cleanup.retainedForRecovery = true;
        }
      }
      if (client && previousPluginsEnabled !== null) {
        try {
          await removeFactory(client, previousPluginsEnabled);
          audit.cleanup.pluginRemoved = true;
          audit.cleanup.configRestored = true;
        } catch {
          audit.failureCategory ??= "cleanup";
          audit.cleanup.retainedForRecovery = true;
        }
      }
      if (audit.pluginInstallAttempted && previousPluginsEnabled === null) {
        audit.cleanup.retainedForRecovery = true;
        audit.failureCategory ??= "plugin_install";
      }
      if (audit.cleanup.retainedForRecovery) {
        await writeFile(
          recoveryMarker,
          `${JSON.stringify({ reason: audit.failureCategory, daemonHome: audit.daemonHome }, null, 2)}\n`,
        );
      }
      if (client) {
        await client.close();
        audit.cleanup.clientClosed = true;
      }
      try {
        audit.daemonLog = await retainDaemonLog(directory);
      } catch {
        audit.failureCategory ??= "daemon_log";
      }
      audit.sourceAfter = await sourceState(hostRoot, pluginRoot);
      audit.completed =
        failure === null &&
        audit.failureCategory === null &&
        audit.publicProviderPreflight !== null &&
        audit.cleanup.pluginRemoved &&
        audit.cleanup.configRestored &&
        audit.cleanup.openCodeProviderRestored &&
        audit.cleanup.clientClosed &&
        !audit.cleanup.retainedForRecovery &&
        Boolean(audit.daemonLog?.bytes) &&
        JSON.stringify(audit.sourceAfter) === JSON.stringify(audit.sourceBefore);
      await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
    }
    if (failure) throw failure;
    expect(audit.completed).toBe(true);
  });
});

// eslint-disable-next-line complexity
function factoryState(snapshot: FactorySnapshot) {
  const maker = taskByRole(snapshot, "implementation");
  const checker = taskByRole(snapshot, "checking");
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    status: snapshot.status,
    deliveryLabel: snapshot.deliveryLabel ?? null,
    decision: snapshot.pendingDecision?.id ?? null,
    hasError: snapshot.error !== null && snapshot.error !== undefined,
    maker: {
      id: maker?.id ?? null,
      status: maker?.status ?? null,
      activity: maker?.agentActivity ?? null,
      provider: maker?.provider ?? null,
      attentionReason: maker?.attentionReason ?? null,
    },
    checker: {
      id: checker?.id ?? null,
      status: checker?.status ?? null,
      activity: checker?.agentActivity ?? null,
      provider: checker?.provider ?? null,
    },
  };
}

async function setAppearance(
  page: Page,
  theme: Theme,
  variant: Variant,
): Promise<{ width: number; height: number; fontSize: 14 | 21 }> {
  const viewport = variant === "wide" ? WIDE : COMPACT;
  const fontSize = variant === "compact-high-text" ? 21 : 14;
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.evaluate(
    ({ key, selectedTheme, size }) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme: selectedTheme, uiBaseFontSize: size }),
      );
    },
    { key: APP_SETTINGS_KEY, selectedTheme: theme, size: fontSize },
  );
  await page.reload({ waitUntil: "commit" });
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
        return {
          theme: settings.theme,
          fontSize: settings.uiBaseFontSize,
          width: window.innerWidth,
          height: window.innerHeight,
          dark: window.matchMedia("(prefers-color-scheme: dark)").matches,
          reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        };
      }, APP_SETTINGS_KEY),
    )
    .toEqual({
      theme,
      fontSize,
      width: viewport.width,
      height: viewport.height,
      dark: theme === "dark",
      reduced: true,
    });
  return { ...viewport, fontSize };
}

function assertOriginalPageOpen(page: Page): void {
  if (page.isClosed()) throw new Error("The guarded original Factory page closed");
}

async function showFloor(page: Page): Promise<void> {
  assertOriginalPageOpen(page);
  const floorTab = page.getByTestId("factory-stage-floor");
  await expect(floorTab).toBeVisible({ timeout: 60_000 });
  await floorTab.click();
}

async function headerAudit(page: Page, taskId: string, phase: Phase) {
  const colorBudget = await auditQuietFactoryColorBudget(page);
  const geometry = await page.evaluate(
    ({ id, expectedPhase, settingsKey }) => {
      const header = document.querySelector<HTMLElement>(
        `[data-testid="${CSS.escape(`factory-term-header-${id}`)}"]`,
      );
      if (!header) throw new Error("Current Maker terminal header is absent");
      const provider = header.querySelector<HTMLElement>(
        `[data-testid="${CSS.escape(`factory-term-provider-${id}`)}"]`,
      );
      const badge = header.querySelector<HTMLElement>(
        `[data-testid="factory-term-status-${expectedPhase}"]`,
      );
      const top = header.firstElementChild as HTMLElement | null;
      const body = header.nextElementSibling as HTMLElement | null;
      const text = badge?.lastElementChild as HTMLElement | null;
      const dot = badge?.firstElementChild as HTMLElement | null;
      if (!provider || !badge || !top || !body || !text || !dot) {
        throw new Error("Current Maker terminal header has incomplete tracks");
      }
      const controls = [...top.querySelectorAll<HTMLElement>('button, [role="button"]')];
      const rect = (element: HTMLElement) => element.getBoundingClientRect();
      const headerRect = rect(header);
      const topRect = rect(top);
      const providerRect = rect(provider);
      const badgeRect = rect(badge);
      const bodyRect = rect(body);
      const controlRects = controls.map(rect);
      const within = (candidate: DOMRect, parent: DOMRect) =>
        candidate.left >= parent.left - 1 &&
        candidate.right <= parent.right + 1 &&
        candidate.top >= parent.top - 1 &&
        candidate.bottom <= parent.bottom + 1;
      const overlap = (first: DOMRect, second: DOMRect) =>
        Math.min(first.right, second.right) - Math.max(first.left, second.left) > 1 &&
        Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 1;
      const channel = (value: string) =>
        value
          .match(/\d+(?:\.\d+)?/g)
          ?.slice(0, 3)
          .map(Number) ?? [0, 0, 0];
      const luminance = (value: string) => {
        const [red = 0, green = 0, blue = 0] = channel(value).map((amount) => {
          const normalized = amount / 255;
          return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return red * 0.2126 + green * 0.7152 + blue * 0.0722;
      };
      const contrast = (first: string, second: string) => {
        const a = luminance(first);
        const b = luminance(second);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      const grayscale = (value: string) => {
        const [red = 0, green = 0, blue = 0] = channel(value);
        const gray = red * 0.2126 + green * 0.7152 + blue * 0.0722;
        return `rgb(${gray}, ${gray}, ${gray})`;
      };
      const badgeStyle = getComputedStyle(badge);
      const background = badgeStyle.backgroundColor;
      const textColor = getComputedStyle(text).color;
      const dotColor = getComputedStyle(dot).backgroundColor;
      const borderColor = badgeStyle.borderTopColor;
      const stored = JSON.parse(localStorage.getItem(settingsKey) ?? "{}") as Record<
        string,
        unknown
      >;
      return {
        providerLabel: provider.innerText.replace(/\s+/g, " ").trim(),
        providerVisible: providerRect.width > 0 && providerRect.height > 0,
        providerWithinHeader: within(providerRect, headerRect),
        providerOverflow: provider.scrollWidth - provider.clientWidth,
        controls: controls.map((control) => control.getAttribute("aria-label") ?? ""),
        controlsVisible: controlRects.every(
          (candidate) => candidate.width > 0 && candidate.height > 0,
        ),
        controlsWithinHeader: controlRects.every((candidate) => within(candidate, headerRect)),
        topTrackWithinHeader: within(topRect, headerRect),
        topTrackNonoverlap: [providerRect, ...controlRects].every((candidate, index, all) =>
          all.slice(index + 1).every((other) => !overlap(candidate, other)),
        ),
        badgeWithinHeader: within(badgeRect, headerRect),
        badgeBelowTopTrack: badgeRect.top >= topRect.bottom - 1,
        bodyBelowHeader: bodyRect.top >= headerRect.bottom - 1,
        badgeInViewport:
          badgeRect.left >= 0 &&
          badgeRect.right <= window.innerWidth &&
          badgeRect.top >= 0 &&
          badgeRect.bottom <= window.innerHeight,
        badgeLabel: text.innerText.trim(),
        badgeAccessibleLabel: badge.getAttribute("aria-label"),
        badgeTextOverflowX: text.scrollWidth - text.clientWidth,
        badgeTextOverflowY: text.scrollHeight - text.clientHeight,
        badgeBackground: background,
        headerBackground: getComputedStyle(header).backgroundColor,
        textColor,
        dotColor,
        borderColor,
        borderWidth: Number.parseFloat(badgeStyle.borderTopWidth),
        textContrast: contrast(textColor, background),
        dotContrast: contrast(dotColor, background),
        borderContrast: contrast(borderColor, background),
        grayscaleTextContrast: contrast(grayscale(textColor), grayscale(background)),
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        storedTheme: stored.theme ?? null,
        storedFontSize: stored.uiBaseFontSize ?? null,
        rootFilter: getComputedStyle(document.documentElement).filter,
      };
    },
    { id: taskId, expectedPhase: phase, settingsKey: APP_SETTINGS_KEY },
  );
  return {
    ...geometry,
    accent: { lemon: colorBudget.lemon.length, tangerine: colorBudget.tangerine.length },
  };
}

function expectHeaderAudit(
  audit: Awaited<ReturnType<typeof headerAudit>>,
  phase: Phase,
  theme: Theme,
  variant: Variant,
) {
  const viewport = variant === "wide" ? WIDE : COMPACT;
  expect(audit.viewport).toEqual(viewport);
  expect(audit.storedTheme).toBe(theme);
  expect(audit.storedFontSize).toBe(variant === "compact-high-text" ? 21 : 14);
  expect(audit.providerLabel).toMatch(/OpenCode/i);
  expect(audit.providerVisible).toBe(true);
  expect(audit.providerWithinHeader).toBe(true);
  expect(audit.providerOverflow).toBeLessThanOrEqual(1);
  expect(audit.controls).toEqual(expect.arrayContaining(["Pin", "Layout", "Expand"]));
  expect(audit.controlsVisible).toBe(true);
  expect(audit.controlsWithinHeader).toBe(true);
  expect(audit.topTrackWithinHeader).toBe(true);
  expect(audit.topTrackNonoverlap).toBe(true);
  expect(audit.badgeWithinHeader).toBe(true);
  expect(audit.badgeBelowTopTrack).toBe(true);
  expect(audit.bodyBelowHeader).toBe(true);
  expect(audit.badgeInViewport).toBe(true);
  expect(audit.badgeLabel).toBe(phase.toUpperCase());
  expect(audit.badgeAccessibleLabel).toBe(`Status ${phase}`);
  expect(audit.badgeTextOverflowX).toBeLessThanOrEqual(1);
  expect(audit.badgeTextOverflowY).toBeLessThanOrEqual(1);
  expect(audit.badgeBackground).toBe(TERM_BLACK);
  expect(audit.headerBackground).toBe(TERM_BLACK);
  expect(audit.textColor).toBe(TERM_GREEN);
  expect(audit.dotColor).toBe(TERM_GREEN);
  expect(audit.borderColor).toBe(TERM_GREEN);
  expect(audit.borderWidth).toBe(1);
  expect(audit.textContrast).toBeGreaterThanOrEqual(4.5);
  expect(audit.dotContrast).toBeGreaterThanOrEqual(3);
  expect(audit.borderContrast).toBeGreaterThanOrEqual(3);
  if (variant === "compact-grayscale") {
    expect(audit.grayscaleTextContrast).toBeGreaterThanOrEqual(4.5);
  }
  expect(audit.scrollWidth).toBeLessThanOrEqual(viewport.width + 1);
  expect(audit.accent.lemon).toBeLessThanOrEqual(1);
  expect(audit.accent.tangerine).toBeLessThanOrEqual(1);
}

async function capture(
  page: Page,
  directory: string,
  name: string,
  theme: Theme,
  variant: Variant,
  audit: Record<string, unknown>,
): Promise<Capture> {
  const grayscale = variant === "compact-grayscale";
  const filename = `${name}.png`;
  const style = grayscale
    ? await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" })
    : null;
  try {
    const bytes = await page.screenshot({ path: path.join(directory, filename) });
    return {
      name: filename,
      sha256: sha256(bytes),
      bytes: bytes.length,
      viewport: variant === "wide" ? WIDE : COMPACT,
      theme,
      fontSize: variant === "compact-high-text" ? 21 : 14,
      grayscale,
      audit,
    };
  } finally {
    await style?.evaluate((element) => element.parentNode?.removeChild(element));
  }
}

async function retainReceipt(directory: string, snapshot: FactorySnapshot, factoryId: string) {
  const home = process.env.E2E_OPENKALS_HOME?.trim();
  if (!home) throw new Error("Cannot retain Host receipt without isolated daemon home");
  const receiptPath = factoryHostReceiptPathForEvidence(snapshot);
  if (!receiptPath) throw new Error("Verified Factory has no Host receipt path");
  const sources = await resolveFactoryHostEvidenceSources({
    openKalsHome: home,
    receiptPath,
    expectedFactoryId: factoryId,
  });
  expect(sources.requiredPaths.map((value) => path.basename(value))).toEqual(
    expect.arrayContaining(["request.v1.json", "receipt.v1.json"]),
  );
  expect(sources.requiredPaths.length).toBeGreaterThanOrEqual(4);
  expect(sources.requiredPaths.length).toBeLessThanOrEqual(8);
  const destination = path.join(directory, "host-receipt");
  await mkdir(destination, { recursive: true });
  const retained = [];
  for (const source of sources.requiredSources) {
    const bytes = await readFactoryHostEvidenceSource(source);
    const name = path.basename(source.path);
    await writeFile(path.join(destination, name), bytes);
    retained.push({ name, bytes: bytes.length, sha256: sha256(bytes) });
  }
  expect(retained).toHaveLength(sources.requiredPaths.length);
  return retained;
}

factoryTest.describe("current-source live Factory station header", () => {
  factoryTest.skip(
    process.env.E2E_FACTORY_LIVE_APPROVED !== "1",
    "A live Maker→Checker run requires separate approval",
  );
  factoryTest.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  factoryTest(
    "real Working→Verified header uses readable two-track status in 20 representative captures",
    // This one run owns the real launch, both public state boundaries, visual cells, and archive-gated teardown.
    // eslint-disable-next-line complexity
    async ({ page }) => {
      const hostRoot = path.resolve(process.cwd(), "../..");
      const pluginRoot = pairedFactoryPluginRoot();
      const directory = path.join(retainedRoot(), "current-header-live");
      await mkdir(directory, { recursive: true });
      const sourceBefore = await exactSourcePreflight(hostRoot, pluginRoot);
      const selectedMaker = process.env.E2E_FACTORY_MAKER_PROVIDER?.trim();
      expect(selectedMaker).toMatch(/^opencode\/(opencode|opencode-go)\//);
      const audit = {
        schemaVersion: 1,
        scope: "one real catalog Simple app; current Maker Working and Done two-track header",
        sourceBefore,
        sourceAfter: null as SourceState | null,
        daemonPort: Number(getE2EDaemonPort()),
        daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
        makerBinding: selectedMaker,
        checkerBinding: null as string | null,
        publicProviderPreflight: null as Awaited<ReturnType<typeof publicProviderPreflight>> | null,
        openCodeProvider: null as OpenCodeProviderReadiness | null,
        pluginInstallAttempted: false,
        factoryId: null as string | null,
        factoryProjectId: null as string | null,
        launchAttempted: false,
        working: null as ReturnType<typeof factoryState> | null,
        verified: null as ReturnType<typeof factoryState> | null,
        snapshots: [] as Array<ReturnType<typeof factoryState>>,
        captures: [] as Capture[],
        hostReceipt: [] as Array<{ name: string; bytes: number; sha256: string }>,
        defaultPortAccessed: false,
        cleanup: {
          archiveConfirmed: false,
          factoryProjectRemoved: false,
          seedProjectRemoved: false,
          seedRepoAbsent: false,
          baselineProjectsRestored: false,
          pluginRemoved: false,
          configRestored: false,
          openCodeProviderRestored: false,
          clientClosed: false,
          retainedForRecovery: false,
        },
        daemonLog: null as Awaited<ReturnType<typeof retainDaemonLog>> | null,
        failureCategory: null as string | null,
        completed: false,
      };
      page.on("request", (request) => {
        if (/:6767(?:\/|$)/.test(request.url())) audit.defaultPortAccessed = true;
      });
      page.on("websocket", (socket) => {
        if (/:6767(?:\/|$)/.test(socket.url())) audit.defaultPortAccessed = true;
      });
      let client: FactoryClient | null = null;
      let workspace: SeededWorkspace | null = null;
      let previousPluginsEnabled: boolean | null = null;
      let previousOpenCodeEnabled: boolean | null = null;
      let factory: FactoryRef | null = null;
      let baselineProjectIds: Set<string> | null = null;
      let primaryError: unknown = null;
      const recoveryMarker = path.join(directory, "RECOVERY_REQUIRED.json");
      try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
        previousOpenCodeEnabled = await readIsolatedOpenCodeEnabled(client);
        audit.openCodeProvider = await enableIsolatedOpenCodeProvider(
          client,
          selectedMaker!,
          previousOpenCodeEnabled,
        );
        baselineProjectIds = new Set(
          (await client.listProjects()).projects.map((project) => project.projectId),
        );
        workspace = await seedWorkspace({ repoPrefix: "current-header-live-" });
        audit.pluginInstallAttempted = true;
        previousPluginsEnabled = await installFactory(client, pluginRoot);
        audit.publicProviderPreflight = await publicProviderPreflight(client);
        expect(audit.publicProviderPreflight.selectedMaker).toBe(selectedMaker);
        const pinned = await pinOpenCodeClaudeSlots(client, { makerProvider: selectedMaker });
        expect(pinned.opencode).toBe(selectedMaker);
        expect(pinned.claude).toBe(audit.publicProviderPreflight.checkerBinding);
        audit.checkerBinding = pinned.claude;
        const settings = requireOk(await catalogSettings(client), "factory.settings.get");
        expect(
          settings.liveProviders.find(({ provider }) => provider === selectedMaker)
            ?.independenceClass,
        ).toBe("opencode-agent");
        const template = await simpleAppTemplate(client);
        expect(template).toMatchObject({ limits: { stationTimeoutMinutes: 60 } });

        audit.launchAttempted = true;
        const launched = await launchCatalogSimpleApp(client, {
          requestPrefix: `current-header-${workspace.workspaceId}`,
          parentDirectory: workspace.repoPath,
          name: "current-header-live-product",
        });
        factory = launched;
        audit.factoryId = launched.factoryId;
        const factoryWorkspace = (await client.fetchWorkspaces()).entries.find(
          (entry) => entry.id === launched.workspaceId,
        );
        if (!factoryWorkspace) throw new Error("Public Factory workspace identity is unavailable");
        audit.factoryProjectId = factoryWorkspace.projectId;
        expect(audit.factoryProjectId).not.toBe(workspace.projectId);
        await assertOwnedFactoryProject(client, {
          factory,
          factoryProjectId: audit.factoryProjectId,
          seedRepoPath: workspace.repoPath,
          baselineProjectIds,
        });

        const working = await waitForFactorySnapshot(
          client,
          factory,
          makerHostTurnRunning,
          20 * 60 * 1000,
          "OpenCode Maker host turn did not start",
          page,
        );
        const maker = taskByRole(working, "implementation");
        expect(working.status).toBe("running");
        expect(maker).toMatchObject({
          status: "started",
          agentActivity: "running",
          provider: selectedMaker,
        });
        expect(taskByRole(working, "checking")?.provider).toBe(pinned.claude);
        if (!maker?.id) throw new Error("Working Maker task identity is missing");
        audit.working = factoryState(working);
        audit.snapshots.push(factoryState(working));
        assertOriginalPageOpen(page);
        await openWorkspaceFactoryFloor(page, launched.workspaceId);

        for (const theme of ["light", "dark"] as const) {
          for (const variant of [
            "wide",
            "compact",
            "compact-high-text",
            "compact-grayscale",
          ] as const) {
            assertOriginalPageOpen(page);
            await setAppearance(page, theme, variant);
            await showFloor(page);
            const header = page.getByTestId(`factory-term-header-${maker.id}`);
            await expect(header).toBeVisible({ timeout: 60_000 });
            await header.scrollIntoViewIfNeeded();
            await expect(header.getByTestId("factory-term-status-working")).toBeInViewport();
            const before = await snapshotFactory(client, factory);
            expect(makerHostTurnRunning(before)).toBe(true);
            expect(before.status).toBe("running");
            audit.snapshots.push(factoryState(before));
            const geometry = await headerAudit(page, maker.id, "working");
            expectHeaderAudit(geometry, "working", theme, variant);
            const captured = await capture(
              page,
              directory,
              `floor-working-${theme}-${variant}`,
              theme,
              variant,
              { ...geometry, beforeRevision: before.revision },
            );
            audit.captures.push(captured);
            const after = await snapshotFactory(client, factory);
            captured.audit.afterRevision = after.revision;
            audit.snapshots.push(factoryState(after));
            expect(after.status).toBe("running");
            expect(makerHostTurnRunning(after)).toBe(true);
          }
        }

        const verified = await waitForVerifiedFactoryAfterQuotaWalk(
          client,
          factory,
          130 * 60 * 1000,
          "Factory did not reach Verified without a provider retry",
          page,
          { maxAcceptedProviderRetries: 0 },
        );
        expect(verified.status).toBe("verified");
        await expectVerifiedOpenCodeDelivery(verified, launched.cwd);
        expectIndependentOpenCodeClaudePair(verified);
        expect(taskByRole(verified, "implementation")?.provider).toBe(selectedMaker);
        expect(taskByRole(verified, "checking")?.provider).toBe(pinned.claude);
        const completedMaker = taskByRole(verified, "implementation");
        if (!completedMaker?.id) throw new Error("Verified Maker task identity is missing");
        audit.verified = factoryState(verified);
        audit.snapshots.push(factoryState(verified));

        for (const theme of ["light", "dark"] as const) {
          for (const variant of [
            "wide",
            "compact",
            "compact-high-text",
            "compact-grayscale",
          ] as const) {
            assertOriginalPageOpen(page);
            await setAppearance(page, theme, variant);
            await showFloor(page);
            const header = page.getByTestId(`factory-term-header-${completedMaker.id}`);
            await expect(header).toBeVisible({ timeout: 60_000 });
            await header.scrollIntoViewIfNeeded();
            await expect(header.getByTestId("factory-term-status-done")).toBeInViewport();
            const geometry = await headerAudit(page, completedMaker.id, "done");
            expectHeaderAudit(geometry, "done", theme, variant);
            audit.captures.push(
              await capture(
                page,
                directory,
                `floor-done-${theme}-${variant}`,
                theme,
                variant,
                geometry,
              ),
            );
          }
        }

        for (const theme of ["light", "dark"] as const) {
          for (const surface of ["output", "verification"] as const) {
            const variant: Variant = surface === "output" ? "wide" : "compact-high-text";
            assertOriginalPageOpen(page);
            await setAppearance(page, theme, variant);
            await page.getByTestId(`factory-stage-${surface}`).click();
            const target =
              surface === "output"
                ? page.getByTestId("factory-output-run")
                : page.getByTestId("factory-verification-findings");
            await expect(target).toBeVisible({ timeout: 30_000 });
            await target.scrollIntoViewIfNeeded();
            await expect(target).toBeInViewport();
            if (surface === "output") {
              await expect(page.getByText("The app is verified.", { exact: true })).toBeVisible();
              await expect(page.getByTestId("factory-output-deploy")).toBeVisible();
            } else {
              await expect(target.getByText("OpenCode → Claude · independent")).toBeVisible();
              await expect(page.getByTestId("factory-verification-pairs")).toBeVisible();
            }
            const colors = await auditQuietFactoryColorBudget(page);
            expect(colors.lemon.length).toBeLessThanOrEqual(1);
            expect(colors.tangerine.length).toBeLessThanOrEqual(1);
            const bounds = await target.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              return {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                scrollWidth: Math.max(
                  document.documentElement.scrollWidth,
                  document.body.scrollWidth,
                ),
                viewportWidth: window.innerWidth,
              };
            });
            expect(bounds.left).toBeGreaterThanOrEqual(0);
            expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth);
            expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.viewportWidth + 1);
            audit.captures.push(
              await capture(page, directory, `verified-${surface}-${theme}`, theme, variant, {
                bounds,
                colorBudget: { lemon: colors.lemon.length, tangerine: colors.tangerine.length },
              }),
            );
          }
        }

        const finalSnapshot = await snapshotFactory(client, factory);
        expect(finalSnapshot.status).toBe("verified");
        await expectVerifiedOpenCodeDelivery(finalSnapshot, launched.cwd);
        audit.snapshots.push(factoryState(finalSnapshot));
        audit.hostReceipt = await retainReceipt(directory, finalSnapshot, launched.factoryId);
        expect(audit.captures).toHaveLength(EXPECTED_CAPTURE_COUNT);
        expect(audit.defaultPortAccessed).toBe(false);
      } catch (error) {
        audit.failureCategory = safeFailure(error);
        primaryError = error;
      } finally {
        let mayCleanResources = !audit.launchAttempted;
        if (audit.pluginInstallAttempted && previousPluginsEnabled === null) {
          mayCleanResources = false;
          audit.cleanup.retainedForRecovery = true;
          audit.failureCategory ??= "plugin_install";
        }
        if (audit.launchAttempted && !factory) {
          audit.cleanup.retainedForRecovery = true;
        }
        if (factory && client) {
          try {
            const archived = await archiveFactoryForCleanup(client, factory);
            expect(archived.status).toBe("archived");
            audit.cleanup.archiveConfirmed = true;
            mayCleanResources = true;
          } catch {
            audit.cleanup.retainedForRecovery = true;
            audit.failureCategory ??= "archive_cleanup";
          }
        }
        if (mayCleanResources && client && audit.factoryProjectId) {
          try {
            expect(Boolean(workspace && factory && baselineProjectIds)).toBe(true);
            await assertOwnedFactoryProject(client, {
              factory: factory!,
              factoryProjectId: audit.factoryProjectId,
              seedRepoPath: workspace!.repoPath,
              baselineProjectIds: baselineProjectIds!,
            });
            await client.removeProject(audit.factoryProjectId);
            const remaining = (await client.listProjects()).projects;
            const workspaces = (await client.fetchWorkspaces()).entries;
            expect(remaining.some((project) => project.projectId === audit.factoryProjectId)).toBe(
              false,
            );
            expect(workspaces.some((entry) => entry.projectId === audit.factoryProjectId)).toBe(
              false,
            );
            audit.cleanup.factoryProjectRemoved = true;
          } catch {
            mayCleanResources = false;
            audit.cleanup.retainedForRecovery = true;
            audit.failureCategory ??= "factory_project_cleanup";
          }
        } else if (factory) {
          mayCleanResources = false;
          audit.cleanup.retainedForRecovery = true;
        }
        if (mayCleanResources && workspace && client) {
          try {
            const seedProjectId = workspace.projectId;
            const seedWorkspaceId = workspace.workspaceId;
            const freshProjects = (await client.listProjects()).projects;
            const freshWorkspaces = (await client.fetchWorkspaces()).entries;
            expect(baselineProjectIds?.has(seedProjectId)).toBe(false);
            expect(
              freshProjects.filter((project) => project.projectId === seedProjectId),
            ).toHaveLength(1);
            const ownedSeedWorkspace = freshWorkspaces.filter(
              (entry) => entry.id === seedWorkspaceId && entry.projectId === seedProjectId,
            );
            expect(ownedSeedWorkspace).toHaveLength(1);
            expect(ownedSeedWorkspace[0]).toBeDefined();
            await assertStrictOwnedChild(retainedRoot(), workspace.repoPath);
            expect(await realpath(ownedSeedWorkspace[0]!.projectRootPath)).toBe(
              await realpath(workspace.repoPath),
            );
            await client.removeProject(seedProjectId);
            const projects = (await client.listProjects()).projects;
            const workspaces = (await client.fetchWorkspaces()).entries;
            expect(projects.some((project) => project.projectId === seedProjectId)).toBe(false);
            expect(workspaces.some((entry) => entry.projectId === seedProjectId)).toBe(false);
            audit.cleanup.seedProjectRemoved = true;
            await workspace.cleanup();
            const repoAbsent = await access(workspace.repoPath).then(
              () => false,
              () => true,
            );
            expect(repoAbsent).toBe(true);
            audit.cleanup.seedRepoAbsent = true;
          } catch {
            mayCleanResources = false;
            audit.cleanup.retainedForRecovery = true;
            audit.failureCategory ??= "seed_cleanup";
          }
        }
        if (mayCleanResources && client && baselineProjectIds) {
          try {
            const finalIds = new Set(
              (await client.listProjects()).projects.map((project) => project.projectId),
            );
            expect(finalIds).toEqual(baselineProjectIds);
            audit.cleanup.baselineProjectsRestored = true;
          } catch {
            mayCleanResources = false;
            audit.cleanup.retainedForRecovery = true;
            audit.failureCategory ??= "project_inventory";
          }
        }
        if (mayCleanResources && client && previousPluginsEnabled !== null) {
          try {
            await removeFactory(client, previousPluginsEnabled);
            audit.cleanup.pluginRemoved = true;
            audit.cleanup.configRestored = true;
          } catch {
            audit.cleanup.retainedForRecovery = true;
            audit.failureCategory ??= "plugin_cleanup";
          }
        }
        if (client && previousOpenCodeEnabled !== null) {
          try {
            await restoreIsolatedOpenCodeProvider(client, previousOpenCodeEnabled);
            audit.cleanup.openCodeProviderRestored = true;
          } catch {
            audit.cleanup.retainedForRecovery = true;
            audit.failureCategory ??= "opencode_restore";
          }
        }
        if (audit.cleanup.retainedForRecovery) {
          await writeFile(
            recoveryMarker,
            `${JSON.stringify(
              {
                reason: audit.failureCategory,
                daemonHome: audit.daemonHome,
                factory,
                factoryProjectId: audit.factoryProjectId,
                seedRepoPath: workspace?.repoPath ?? null,
              },
              null,
              2,
            )}\n`,
          );
        }
        if (client) {
          try {
            await client.close();
            audit.cleanup.clientClosed = true;
          } catch {
            audit.failureCategory ??= "client_cleanup";
          }
        }
        try {
          audit.daemonLog = await retainDaemonLog(directory);
        } catch {
          audit.failureCategory ??= "daemon_log";
        }
        audit.sourceAfter = await sourceState(hostRoot, pluginRoot);
        audit.completed =
          primaryError === null &&
          audit.failureCategory === null &&
          audit.verified?.status === "verified" &&
          audit.captures.length === EXPECTED_CAPTURE_COUNT &&
          audit.hostReceipt.length >= 4 &&
          !audit.defaultPortAccessed &&
          audit.cleanup.archiveConfirmed &&
          audit.cleanup.factoryProjectRemoved &&
          audit.cleanup.seedProjectRemoved &&
          audit.cleanup.seedRepoAbsent &&
          audit.cleanup.baselineProjectsRestored &&
          audit.cleanup.pluginRemoved &&
          audit.cleanup.configRestored &&
          audit.cleanup.openCodeProviderRestored &&
          audit.cleanup.clientClosed &&
          !audit.cleanup.retainedForRecovery &&
          Boolean(audit.daemonLog?.bytes) &&
          JSON.stringify(audit.sourceAfter) === JSON.stringify(sourceBefore);
        await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
      }
      if (primaryError) throw primaryError;
      expect(audit.completed).toBe(true);
    },
  );
});
