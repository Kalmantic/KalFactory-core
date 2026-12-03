import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { access, copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, TestInfo } from "@playwright/test";
import type { ProviderUsage } from "@openkals/protocol/messages";
import { expect, test, type Page } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  FACTORY_PLUGIN_ID,
  FACTORY_LIVE_GOAL,
  archiveFactoryForCleanup,
  firstEligibleClaudeBinding,
  invokeFactoryIntake,
  launchCatalogSimpleApp,
  makerHostTurnRunning,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  requireOk,
  snapshotFactory,
  taskByRole,
  waitForFactorySnapshot,
  type FactorySettingsResult,
  type FactoryIntakeState,
  type FactorySnapshot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";

const SPEC_PATH = "packages/app/e2e/browser/software-factory-tc117-working-live.local.spec.ts";
const FONT_LOADER = "packages/app/src/styles/load-quiet-factory-fonts.ts";
const PLUGIN_PANES = "src/factory-panes.client.tsx";
const PLUGIN_KIT = "src/factory-floor-kit.client.tsx";
const PLUGIN_TYPOGRAPHY = "src/factory-typography.client.ts";
const VIEWPORT = { width: 1280, height: 900 };
const LIVE_TIMEOUT_MS = 45 * 60 * 1000;
const SETTINGS_KEY = "@openkals:app-settings";
const MISSING_CELLS = [
  { name: "dark-compact-high-text", theme: "dark", width: 390, height: 844, fontSize: 21 },
  { name: "dark-wide-high-text", theme: "dark", width: 1280, height: 900, fontSize: 21 },
  { name: "dark-wide-normal", theme: "dark", width: 1280, height: 900, fontSize: 14 },
  { name: "dark-compact-normal", theme: "dark", width: 390, height: 844, fontSize: 14 },
  { name: "light-compact-normal", theme: "light", width: 390, height: 844, fontSize: 14 },
  { name: "light-compact-high-text", theme: "light", width: 390, height: 844, fontSize: 21 },
  { name: "light-wide-high-text", theme: "light", width: 1280, height: 900, fontSize: 21 },
] as const;

type FactoryClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
type SeededWorkspace = Awaited<ReturnType<typeof seedWorkspace>>;
type Family = "Instrument Sans" | "IBM Plex Mono";
interface FactoryRef {
  cwd: string;
  workspaceId: string;
  factoryId: string;
}
interface TextSample {
  text: string;
  fontFamily: string;
  fontSize: string;
}

function hash(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 5_000 }).trim();
}

function errorCategory(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/quota|credit|balance|usage exceeded/i.test(message)) return "quota";
  if (/auth|forbidden|unauthoriz|sign.in|access denied|403/i.test(message)) return "auth";
  if (/permission/i.test(message)) return "permission";
  if (/timeout|timed out/i.test(message)) return "timeout";
  return "other";
}

function safeFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .split("\n")[0]!
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(
      /\b([A-Za-z_]*(?:api[_-]?key|access[_-]?token|secret|password)[A-Za-z_]*)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    )
    .replace(/\/Users\/k\/\.openkals\/[^\s)]+/g, "[user-home]")
    .slice(0, 500);
}

function strictChild(parent: string, child: string): boolean {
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
  if (!root || !path.isAbsolute(root) || process.env.E2E_KEEP_OPENKALS_HOME !== "1") {
    throw new Error("A unique absolute artifact root and retained disposable home are required");
  }
  const resolved = path.resolve(root);
  const actual = realpathSync(resolved);
  const parent = realpathSync("/Users/k/OpenkTest");
  if (
    actual !== resolved ||
    !strictChild(parent, actual) ||
    !/^factory-tc117-live-[A-Za-z0-9]{6,}$/.test(path.basename(actual)) ||
    (statSync(actual).mode & 0o777) !== 0o700
  ) {
    throw new Error("The artifact root must be a unique real mode-0700 Factory test directory");
  }
  for (const forbidden of [
    path.resolve(process.cwd(), "../.."),
    "/Users/k/work/Software-Factory-Plugins-0791-local-e2e",
    "/Users/k/.openkals",
  ]) {
    const source = realpathSync(forbidden);
    if (actual === source || strictChild(actual, source) || strictChild(source, actual)) {
      throw new Error("The artifact root overlaps source or the installed-app home");
    }
  }
  return actual;
}

if (process.env.E2E_FACTORY_TC117_LIVE_APPROVED === "1") retainedRoot();

async function sourceState(hostRoot: string, pluginRoot: string) {
  return {
    hostRevision: git(hostRoot, "rev-parse", "HEAD"),
    pluginRevision: git(pluginRoot, "rev-parse", "HEAD"),
    hostStatus: git(hostRoot, "status", "--short").split("\n").filter(Boolean),
    pluginStatus: git(pluginRoot, "status", "--short").split("\n").filter(Boolean),
    specSha256: hash(await readFile(path.join(hostRoot, SPEC_PATH))),
    fontLoaderSha256: hash(await readFile(path.join(hostRoot, FONT_LOADER))),
    panesSha256: hash(await readFile(path.join(pluginRoot, PLUGIN_PANES))),
    kitSha256: hash(await readFile(path.join(pluginRoot, PLUGIN_KIT))),
    typographySha256: hash(await readFile(path.join(pluginRoot, PLUGIN_TYPOGRAPHY))),
  };
}

async function sourcePreflight(hostRoot: string, pluginRoot: string) {
  expect(pluginRoot).toBe("/Users/k/work/Software-Factory-Plugins-0791-local-e2e");
  expect(git(hostRoot, "branch", "--show-current")).toBe("main");
  expect(git(pluginRoot, "branch", "--show-current")).toBe("main");
  expect(git(hostRoot, "rev-parse", "HEAD")).toBe(git(hostRoot, "rev-parse", "origin/main"));
  expect(git(pluginRoot, "rev-parse", "HEAD")).toBe(git(pluginRoot, "rev-parse", "origin/main"));
  const state = await sourceState(hostRoot, pluginRoot);
  expect(state.hostStatus).toEqual([]);
  expect(state.pluginStatus).toEqual([]);
  expect(state.hostRevision).toBe(process.env.E2E_EXPECTED_HOST_REVISION);
  expect(state.pluginRevision).toBe(process.env.E2E_EXPECTED_PLUGIN_REVISION);
  expect(state.specSha256).toBe(process.env.E2E_EXPECTED_SPEC_SHA256);
  expect(state.fontLoaderSha256).toBe(process.env.E2E_EXPECTED_FONT_LOADER_SHA256);
  expect(state.panesSha256).toBe(process.env.E2E_EXPECTED_PANES_SHA256);
  expect(state.kitSha256).toBe(process.env.E2E_EXPECTED_KIT_SHA256);
  expect(state.typographySha256).toBe(process.env.E2E_EXPECTED_TYPOGRAPHY_SHA256);
  expect(process.env.E2E_FORK_OPENKALS_HOME_FROM).toBe("/Users/k/.openkals");
  await access("/Users/k/.openkals/config.json");
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const port = Number(getE2EDaemonPort());
  expect(port).toBeGreaterThan(10_000);
  expect(port).not.toBe(6767);
  const home = process.env.E2E_OPENKALS_HOME;
  if (!home) throw new Error("The isolated daemon home is unavailable");
  const actualHome = realpathSync(home);
  expect(strictChild(retainedRoot(), actualHome)).toBe(true);
  expect(actualHome).not.toBe(realpathSync("/Users/k/.openkals"));
  return state;
}

async function activeAgentIds(workspace: SeededWorkspace): Promise<string[]> {
  return (await workspace.client.fetchAgents({ scope: "active" })).entries
    .map(({ agent }) => agent.id)
    .sort();
}

async function activeAgentAudit(
  workspace: SeededWorkspace,
  baseline: ReadonlySet<string>,
  factoryAgents: ReadonlySet<string>,
) {
  const active = (await workspace.client.fetchAgents({ scope: "active" })).entries.map(
    ({ agent }) => ({
      id: agent.id,
      status: agent.status,
      cwd: agent.cwd,
      workspaceId: agent.workspaceId ?? null,
    }),
  );
  return {
    active: active.map(({ id }) => id).sort(),
    factoryWorkers: active.filter(({ id }) => factoryAgents.has(id)).map(({ id }) => id),
    newlyActive: active.filter(({ id }) => !baseline.has(id)),
  };
}

interface PublicIntakeState extends FactoryIntakeState {
  plannerAgentId?: string | null;
  factoryId?: string | null;
  status?: string;
}

async function archiveOwnedIntakePlanner(input: {
  client: FactoryClient;
  workspace: SeededWorkspace;
  factory: FactoryRef;
  baseline: ReadonlySet<string>;
  factoryAgents: ReadonlySet<string>;
}) {
  const { client, workspace, factory, baseline, factoryAgents } = input;
  const intakeResult = await invokeFactoryIntake(client, "factory.intake.get", {
    cwd: factory.cwd,
  });
  if (!intakeResult.ok || !intakeResult.intake) {
    throw new Error(intakeResult.message ?? "Public intake get did not return an intake");
  }
  const intake = intakeResult.intake as PublicIntakeState;
  expect(intake.cwd).toBe(factory.cwd);
  expect(intake.workspaceId).toBe(factory.workspaceId);
  expect(intake.factoryId).toBe(factory.factoryId);
  expect(intake.status).toBe("started");
  const plannerId = intake.plannerAgentId;
  if (!plannerId) throw new Error("Approved public intake has no planner agent ID");

  const before = await activeAgentAudit(workspace, baseline, factoryAgents);
  expect(before.factoryWorkers).toEqual([]);
  expect(before.newlyActive).toHaveLength(1);
  const candidate = before.newlyActive[0]!;
  expect(candidate.id).toBe(plannerId);
  expect(["idle", "closed"]).toContain(candidate.status);
  expect(candidate.workspaceId).toBe(factory.workspaceId);
  expect(candidate.cwd).toBe(factory.cwd);
  const detail = await workspace.client.fetchAgent({ agentId: plannerId });
  expect(detail?.agent.id).toBe(plannerId);
  expect(detail?.agent.status).toBe(candidate.status);
  expect(detail?.agent.workspaceId).toBe(factory.workspaceId);
  expect(detail?.agent.archivedAt ?? null).toBeNull();
  expect(detail?.agent.labels?.["openkals.factory.intake-id"]).toBe(intake.id);

  const archive = await workspace.client.archiveAgent(plannerId);
  expect(archive.archivedAt).toBeTruthy();
  const archived = await workspace.client.fetchAgent({ agentId: plannerId });
  expect(archived?.agent.archivedAt).toBe(archive.archivedAt);
  await expect
    .poll(() => activeAgentAudit(workspace, baseline, factoryAgents), {
      timeout: 60_000,
      intervals: [500, 1000, 2000],
    })
    .toMatchObject({ factoryWorkers: [], newlyActive: [] });
  const final = await activeAgentAudit(workspace, baseline, factoryAgents);
  expect(final.factoryWorkers).toEqual([]);
  expect(final.newlyActive).toEqual([]);
  return {
    source: "factory.intake.get",
    intakeId: intake.id,
    plannerId,
    beforeStatus: candidate.status,
    archivedAt: archive.archivedAt,
    activeAgentIdsAfterArchive: final.active,
  };
}

function factoryTaskAgentIds(snapshots: Array<ReturnType<typeof publicState> | null>): Set<string> {
  const ids = new Set<string>();
  for (const snapshot of snapshots) {
    for (const task of snapshot?.tasks ?? []) {
      if (task.agentId) ids.add(task.agentId);
    }
  }
  return ids;
}

async function enableOpenCode(client: FactoryClient, selectedMaker: string): Promise<void> {
  await client.patchDaemonConfig({ providers: { opencode: { enabled: true } } });
  expect((await client.getDaemonConfig()).config.providers.opencode?.enabled).toBe(true);
  expect((await client.refreshProvidersSnapshot({ providers: ["opencode"] })).acknowledged).toBe(
    true,
  );
  await expect
    .poll(
      async () => {
        const entry = (await client.getProvidersSnapshot()).entries.find(
          ({ provider }) => provider === "opencode",
        );
        return {
          enabled: entry?.enabled ?? false,
          status: entry?.status ?? "absent",
          selected: (entry?.models ?? []).some(
            ({ id }) => id === selectedMaker.slice("opencode/".length),
          ),
        };
      },
      { timeout: 30_000 },
    )
    .toEqual({ enabled: true, status: "ready", selected: true });
}

async function publicProviderPreflight(client: FactoryClient, selectedMaker: string) {
  const settings = requireOk(
    (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {})) as Omit<
      FactorySettingsResult,
      "liveProviders"
    > & {
      liveProviders: Array<{ provider: string; independenceClass?: string }>;
    },
    "factory.settings.get",
  );
  const usageClient = client as FactoryClient & {
    listProviderUsage?: () => Promise<{ providers: ProviderUsage[] }>;
  };
  if (typeof usageClient.listProviderUsage !== "function") {
    throw new Error("Public provider usage is unavailable");
  }
  const usage = await usageClient.listProviderUsage();
  const maker = settings.liveProviders.find(({ provider }) => provider === selectedMaker);
  expect(maker?.independenceClass).toBe("opencode-agent");
  const checker = firstEligibleClaudeBinding(settings.liveProviders, usage.providers);
  expect(checker).toMatch(/^claude\//);
  const claudeUsage = usage.providers.find(({ providerId }) => providerId === "claude");
  expect(claudeUsage?.status).toBe("available");
  const openCodeUsage = usage.providers.filter(({ providerId }) => providerId === "opencode");
  if (openCodeUsage.length > 1) {
    throw new Error("Public provider usage returned multiple OpenCode records");
  }
  const entry = openCodeUsage[0];
  if (entry?.status === "error") {
    throw new Error(`OpenCode public usage reports ${errorCategory(entry.error)}`);
  }
  const limits = entry?.status === "available" ? [...entry.windows, ...(entry.balances ?? [])] : [];
  if (
    limits.some(
      (item) =>
        item.tone === "danger" ||
        ("remainingPct" in item && item.remainingPct === 0) ||
        ("usedPct" in item && item.usedPct === 100) ||
        ("remaining" in item && item.remaining === 0),
    )
  ) {
    throw new Error("OpenCode public usage reports exhausted quota");
  }
  return {
    selectedMaker,
    checker,
    claudeUsage: claudeUsage?.status ?? "unknown",
    openCodeUsage: entry?.status ?? "unknown",
    openCodeUsageVerified: entry?.status === "available",
    providerUsageCount: usage.providers.length,
  };
}

async function installFactory(client: FactoryClient, pluginRoot: string): Promise<void> {
  await client.patchDaemonConfig({ pluginsEnabled: true });
  await client.installDirectoryPlugin(pluginRoot);
}

async function loadedFonts(page: Page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    return (["Instrument Sans", "IBM Plex Mono"] as const).map((family) => ({
      family,
      check: document.fonts.check(`14px "${family}"`, "Factory status and goal"),
      faces: [...document.fonts]
        .filter((face) => face.family.replaceAll('"', "").trim() === family)
        .map((face) => ({ family: face.family, status: face.status, weight: face.weight })),
    }));
  });
}

async function sampleText(locator: Locator): Promise<TextSample> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      text:
        element instanceof HTMLTextAreaElement
          ? element.placeholder
          : (element.textContent?.trim() ?? ""),
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  });
}

function expectFamily(sample: TextSample, family: Family, label: string): void {
  expect(sample.text, `${label} must render text`).not.toBe("");
  expect(sample.fontFamily, `${label} must use ${family}`).toContain(family);
  expect(sample.fontFamily, `${label} must not use the opposite role`).not.toContain(
    family === "IBM Plex Mono" ? "Instrument Sans" : "IBM Plex Mono",
  );
}

async function sampleBrief(page: Page): Promise<TextSample> {
  const brief = page.getByLabel("Factory brief and assumptions", { exact: true });
  await expect(brief).toBeVisible();
  return brief.evaluate((root, expectedGoal) => {
    const leaf = [...root.querySelectorAll<HTMLElement>("*")].find(
      (element) => element.childElementCount === 0 && element.textContent?.includes(expectedGoal),
    );
    if (!leaf) throw new Error("The Working Factory brief has no rendered goal text leaf");
    const style = getComputedStyle(leaf);
    return {
      text: leaf.textContent?.trim() ?? "",
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  }, FACTORY_LIVE_GOAL);
}

async function sampleStation(page: Page, taskId: string) {
  const header = page.getByTestId(`factory-term-header-${taskId}`);
  await expect(header).toBeVisible();
  const provider = await sampleText(page.getByTestId(`factory-term-provider-${taskId}`));
  const status = await sampleText(
    header.locator('[data-testid^="factory-term-status-"] > :last-child'),
  );
  const job = page.getByTestId(`factory-watch-job-${taskId}`);
  await job.scrollIntoViewIfNeeded();
  await expect(job).toBeVisible();
  const jobSample = await sampleText(job);
  const name = await job.evaluate((element) => {
    const sibling = element.parentElement?.firstElementChild;
    if (!(sibling instanceof HTMLElement)) throw new Error("Station name is absent");
    const style = getComputedStyle(sibling);
    return {
      text: sibling.textContent?.trim() ?? "",
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
    };
  });
  return { taskId, provider, status, name, job: jobSample };
}

function expectWorkingMaker(
  snapshot: FactorySnapshot,
  factory: FactoryRef,
  makerId: string,
  agentId: string,
) {
  const maker = taskByRole(snapshot, "implementation");
  expect(snapshot.factoryId).toBe(factory.factoryId);
  expect(snapshot.status).toBe("running");
  expect(makerHostTurnRunning(snapshot)).toBe(true);
  expect(maker).toMatchObject({
    id: makerId,
    agentId,
    status: "started",
    agentActivity: "running",
  });
}

async function visibleWorkingBadge(page: Page, makerId: string) {
  const header = page.getByTestId(`factory-term-header-${makerId}`);
  const badge = header.getByTestId("factory-term-status-working");
  await header.scrollIntoViewIfNeeded();
  await expect(badge).toBeVisible();
  await expect(badge).toBeInViewport();
  return badge.evaluate((element) => {
    const label = element.lastElementChild;
    const dot = element.firstElementChild;
    if (!(label instanceof HTMLElement) || !(dot instanceof HTMLElement)) {
      throw new Error("Working badge has no label or dot");
    }
    const badgeStyle = getComputedStyle(element);
    return {
      label: label.textContent?.trim() ?? "",
      background: badgeStyle.backgroundColor,
      border: badgeStyle.borderTopColor,
      borderWidth: badgeStyle.borderTopWidth,
      textColor: getComputedStyle(label).color,
      dotColor: getComputedStyle(dot).backgroundColor,
    };
  });
}

function expectWorkingBadgePaint(badge: Awaited<ReturnType<typeof visibleWorkingBadge>>) {
  expect(badge).toEqual({
    label: "WORKING",
    background: "rgb(17, 17, 17)",
    border: "rgb(119, 216, 138)",
    borderWidth: "1px",
    textColor: "rgb(119, 216, 138)",
    dotColor: "rgb(119, 216, 138)",
  });
}

async function setWorkingAppearance(
  page: Page,
  cell: (typeof MISSING_CELLS)[number],
  reload: boolean,
) {
  await page.setViewportSize({ width: cell.width, height: cell.height });
  await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
  if (reload) {
    await page.evaluate(
      ({ key, theme, fontSize }) => {
        const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
        localStorage.setItem(key, JSON.stringify({ ...current, theme, uiBaseFontSize: fontSize }));
      },
      { key: SETTINGS_KEY, theme: cell.theme, fontSize: cell.fontSize },
    );
    await page.reload();
  }
  await expect(page.getByLabel("Factory brief and assumptions", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const observed = await page.evaluate((key) => {
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    const brief = document.querySelector<HTMLElement>(
      '[aria-label="Factory brief and assumptions"]',
    );
    let surface: HTMLElement | null = brief;
    let surfaceColor = "";
    while (surface) {
      const color = getComputedStyle(surface).backgroundColor;
      if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") {
        surfaceColor = color;
        break;
      }
      surface = surface.parentElement;
    }
    return {
      theme: settings.theme,
      fontSize: settings.uiBaseFontSize,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      colorScheme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      surfaceColor,
    };
  }, SETTINGS_KEY);
  expect(observed).toMatchObject({
    theme: cell.theme,
    fontSize: cell.fontSize,
    viewport: { width: cell.width, height: cell.height },
    colorScheme: cell.theme,
    reducedMotion: true,
  });
  expect(observed.surfaceColor).toBe(
    cell.theme === "dark" ? "rgb(20, 18, 13)" : "rgb(250, 253, 247)",
  );
  return observed;
}

function expectWorkingSizes(
  styles: Awaited<ReturnType<typeof sampleWorkingStyles>>,
  fontSize: 14 | 21,
) {
  const scale = fontSize / 14;
  expect(styles.brief.fontSize).toBe(`${fontSize}px`);
  expect(styles.composer.fontSize).toBe(`${fontSize}px`);
  for (const station of styles.stations) {
    expect(station.provider.fontSize).toBe(`${12 * scale}px`);
    expect(station.status.fontSize).toBe(`${12 * scale}px`);
    expect(station.name.fontSize).toBe(`${15 * scale}px`);
    expect(station.job.fontSize).toBe(`${13 * scale}px`);
  }
}

// A launch without a returned ID must not let the generic project fixture delete a possibly live Factory.
const factoryTest = test.extend<{ projectOwnership: void }>({
  projectOwnership: async ({ e2eWorkerClient }, provide) => {
    void e2eWorkerClient;
    await provide();
  },
});
factoryTest.use({ e2eForkProviders: ["opencode"] });

factoryTest.describe("TC-117 real Working Floor font roles", () => {
  factoryTest.skip(
    process.env.E2E_FACTORY_TC117_LIVE_APPROVED !== "1",
    "Explicit real-provider Working proof only",
  );
  factoryTest.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  // eslint-disable-next-line complexity
  const runWorkingProof = async (page: Page, testInfo: TestInfo, mode: "baseline" | "matrix") => {
    const hostRoot = path.resolve(process.cwd(), "../..");
    const pluginRoot = pairedFactoryPluginRoot();
    const directory = path.join(
      retainedRoot(),
      mode === "matrix" ? "tc117-working-missing-cells-live" : "tc117-working-live",
    );
    await mkdir(directory, { recursive: true });
    const sourceBefore = await sourcePreflight(hostRoot, pluginRoot);
    const selectedMaker = process.env.E2E_FACTORY_MAKER_PROVIDER?.trim();
    expect(selectedMaker).toMatch(/^opencode\/(opencode|opencode-go)\//);
    const manifest = {
      schemaVersion: mode === "matrix" ? 2 : 1,
      scope:
        mode === "matrix"
          ? "one real public Maker Working Factory Floor; seven missing font cells"
          : "one real public Maker Working Factory Floor; no Verified matrix",
      sourceBefore,
      sourceAfter: null as Awaited<ReturnType<typeof sourceState>> | null,
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      makerBinding: selectedMaker,
      checkerBinding: null as string | null,
      providerPreflight: null as Awaited<ReturnType<typeof publicProviderPreflight>> | null,
      baselineProjectIds: [] as string[],
      baselineActiveAgentIds: [] as string[],
      activeAgentIdsAfterArchive: [] as string[],
      plannerCleanup: null as Awaited<ReturnType<typeof archiveOwnedIntakePlanner>> | null,
      factoryId: null as string | null,
      factoryProjectId: null as string | null,
      launchAttempted: false,
      publicBefore: null as ReturnType<typeof publicState> | null,
      publicInitial: null as ReturnType<typeof publicState> | null,
      publicAfter: null as ReturnType<typeof publicState> | null,
      fonts: null as Awaited<ReturnType<typeof loadedFonts>> | null,
      styles: null as Awaited<ReturnType<typeof sampleWorkingStyles>> | null,
      screenshot: null as { name: string; bytes: number; sha256: string } | null,
      cells: [] as Array<{
        name: string;
        requested: (typeof MISSING_CELLS)[number];
        observed: Awaited<ReturnType<typeof setWorkingAppearance>>;
        publicBefore: ReturnType<typeof publicState>;
        badgeBefore: Awaited<ReturnType<typeof visibleWorkingBadge>>;
        fonts: Awaited<ReturnType<typeof loadedFonts>>;
        styles: Awaited<ReturnType<typeof sampleWorkingStyles>>;
        screenshot: { name: string; bytes: number; sha256: string };
        publicAfter: ReturnType<typeof publicState>;
        badgeAfter: Awaited<ReturnType<typeof visibleWorkingBadge>>;
      }>,
      defaultPortAccesses: [] as string[],
      cleanup: {
        archiveConfirmed: false,
        workersInactive: false,
        factoryProjectRemoved: false,
        seedProjectRemoved: false,
        seedRepoAbsent: false,
        projectInventoryRestored: false,
        pluginRemoved: false,
        configRestored: false,
        openCodeRestored: false,
        clientClosed: false,
        retainedForRecovery: false,
      },
      daemonLog: null as { name: string; bytes: number; sha256: string } | null,
      failureCategory: null as string | null,
      failureMessage: null as string | null,
      completed: false,
    };
    const observePort = (url: string) => {
      if (new URL(url).port === "6767") manifest.defaultPortAccesses.push(url);
    };
    page.on("request", (request) => observePort(request.url()));
    page.on("websocket", (socket) => observePort(socket.url()));
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("@openkals:tc117-live-appearance")) {
        localStorage.setItem(
          "@openkals:app-settings",
          JSON.stringify({ theme: "light", uiBaseFontSize: 14 }),
        );
        sessionStorage.setItem("@openkals:tc117-live-appearance", "1");
      }
    });
    await page.setViewportSize(VIEWPORT);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });

    let client: FactoryClient | null = null;
    let workspace: SeededWorkspace | null = null;
    let factory: FactoryRef | null = null;
    let previousPluginsEnabled: boolean | null = null;
    let previousOpenCodeEnabled: boolean | null = null;
    let primaryError: unknown = null;
    const recoveryMarker = path.join(directory, "RECOVERY_REQUIRED.json");
    try {
      client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
      const configuredOpenCode = (await client.getDaemonConfig()).config.providers.opencode
        ?.enabled;
      if (typeof configuredOpenCode !== "boolean") {
        throw new Error("The isolated OpenCode enabled setting must be explicit");
      }
      previousOpenCodeEnabled = configuredOpenCode;
      await enableOpenCode(client, selectedMaker!);
      manifest.baselineProjectIds = (await client.listProjects()).projects
        .map(({ projectId }) => projectId)
        .sort();
      workspace = await seedWorkspace({ repoPrefix: "factory-tc117-live-" });
      manifest.baselineActiveAgentIds = await activeAgentIds(workspace);
      previousPluginsEnabled = (await client.getDaemonConfig()).config.pluginsEnabled ?? false;
      await installFactory(client, pluginRoot);
      manifest.providerPreflight = await publicProviderPreflight(client, selectedMaker!);
      const pinned = await pinOpenCodeClaudeSlots(client, { makerProvider: selectedMaker });
      expect(pinned.opencode).toBe(selectedMaker);
      expect(pinned.claude).toMatch(/^claude\//);
      manifest.checkerBinding = pinned.claude;
      manifest.launchAttempted = true;
      factory = await launchCatalogSimpleApp(client, {
        requestPrefix: `tc117-live-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "tc117-live-product",
      });
      manifest.factoryId = factory.factoryId;
      const factoryWorkspace = (await client.fetchWorkspaces()).entries.find(
        ({ id }) => id === factory?.workspaceId,
      );
      if (!factoryWorkspace) throw new Error("Public Factory workspace identity is unavailable");
      manifest.factoryProjectId = factoryWorkspace.projectId;
      expect(manifest.baselineProjectIds).not.toContain(manifest.factoryProjectId);
      await expectOwnedFactory(client, factory, manifest.factoryProjectId, workspace.repoPath);

      const initial = await waitForFactorySnapshot(
        client,
        factory,
        makerHostTurnRunning,
        20 * 60 * 1000,
        "OpenCode Maker host turn did not start",
        page,
      );
      manifest.publicInitial = publicState(initial);
      const maker = taskByRole(initial, "implementation");
      expect(initial.status).toBe("running");
      expect(maker).toMatchObject({
        status: "started",
        agentActivity: "running",
        provider: selectedMaker,
      });
      if (!maker?.id || !maker.agentId) {
        throw new Error("Public Working Maker task and agent identities are required");
      }
      await openWorkspaceFactoryFloor(page, factory.workspaceId);
      const makerHeader = page.getByTestId(`factory-term-header-${maker.id}`);
      await expect(makerHeader).toBeVisible({ timeout: 60_000 });
      await expect(makerHeader.getByTestId("factory-term-status-working")).toBeVisible();
      const before = await snapshotFactory(client, factory);
      expect(makerHostTurnRunning(before)).toBe(true);
      expect(taskByRole(before, "implementation")?.id).toBe(maker.id);
      manifest.publicBefore = publicState(before);

      if (mode === "matrix") {
        for (const [index, cell] of MISSING_CELLS.entries()) {
          const previous = MISSING_CELLS[index - 1];
          const reload =
            index === 0 || previous?.theme !== cell.theme || previous.fontSize !== cell.fontSize;
          const observed = await setWorkingAppearance(page, cell, reload);
          const cellBefore = await snapshotFactory(client, factory);
          expectWorkingMaker(cellBefore, factory, maker.id, maker.agentId);
          const badgeBefore = await visibleWorkingBadge(page, maker.id);
          expectWorkingBadgePaint(badgeBefore);
          const fonts = await loadedFonts(page);
          expect(fonts.map(({ family }) => family)).toEqual(["Instrument Sans", "IBM Plex Mono"]);
          for (const font of fonts) {
            expect(font.check, `${cell.name} ${font.family} must pass document.fonts.check`).toBe(
              true,
            );
            expect(
              font.faces.some(({ status }) => status === "loaded"),
              `${cell.name} ${font.family} must have a loaded face`,
            ).toBe(true);
          }
          const styles = await sampleWorkingStyles(page, cellBefore);
          expectWorkingSizes(styles, cell.fontSize);
          await visibleWorkingBadge(page, maker.id);
          const screenshotName = `working-floor-font-roles-${cell.name}.png`;
          const screenshotBytes = await page.screenshot({
            path: path.join(directory, screenshotName),
          });
          const screenshot = {
            name: screenshotName,
            bytes: screenshotBytes.length,
            sha256: hash(screenshotBytes),
          };
          await testInfo.attach(`tc117-${cell.name}`, {
            body: screenshotBytes,
            contentType: "image/png",
          });
          const cellAfter = await snapshotFactory(client, factory);
          expectWorkingMaker(cellAfter, factory, maker.id, maker.agentId);
          const badgeAfter = await visibleWorkingBadge(page, maker.id);
          expectWorkingBadgePaint(badgeAfter);
          manifest.cells.push({
            name: cell.name,
            requested: cell,
            observed,
            publicBefore: publicState(cellBefore),
            badgeBefore,
            fonts,
            styles,
            screenshot,
            publicAfter: publicState(cellAfter),
            badgeAfter,
          });
          manifest.publicAfter = publicState(cellAfter);
        }
        expect(manifest.cells.map(({ name }) => name)).toEqual(
          MISSING_CELLS.map(({ name }) => name),
        );
      } else {
        manifest.fonts = await loadedFonts(page);
        expect(manifest.fonts.map(({ family }) => family)).toEqual([
          "Instrument Sans",
          "IBM Plex Mono",
        ]);
        for (const font of manifest.fonts) {
          expect(font.check, `${font.family} must pass document.fonts.check`).toBe(true);
          expect(
            font.faces.some(({ status }) => status === "loaded"),
            `${font.family} must have a loaded font face`,
          ).toBe(true);
        }
        manifest.styles = await sampleWorkingStyles(page, before);
        await makerHeader.scrollIntoViewIfNeeded();
        await expect(makerHeader.getByTestId("factory-term-status-working")).toBeInViewport();
        const screenshotName = "working-floor-font-roles-light-wide.png";
        const screenshotBytes = await page.screenshot({
          path: path.join(directory, screenshotName),
        });
        manifest.screenshot = {
          name: screenshotName,
          bytes: screenshotBytes.length,
          sha256: hash(screenshotBytes),
        };
        await testInfo.attach("tc117-working-floor", {
          body: screenshotBytes,
          contentType: "image/png",
        });
        const after = await snapshotFactory(client, factory);
        expect(makerHostTurnRunning(after)).toBe(true);
        expect(taskByRole(after, "implementation")?.id).toBe(maker.id);
        await expect(makerHeader.getByTestId("factory-term-status-working")).toBeVisible();
        manifest.publicAfter = publicState(after);
      }
      if (!manifest.publicAfter) throw new Error("Working proof has no final public snapshot");
      expect(manifest.publicAfter.factoryId).toBe(manifest.publicBefore.factoryId);
      expect(manifest.publicAfter.maker.id).toBe(manifest.publicBefore.maker.id);
      expect(manifest.defaultPortAccesses).toEqual([]);
    } catch (error) {
      manifest.failureCategory = errorCategory(error);
      manifest.failureMessage = safeFailureMessage(error);
      primaryError = error;
    } finally {
      let mayRemoveProjects = !manifest.launchAttempted;
      if (manifest.launchAttempted && !factory) {
        manifest.cleanup.retainedForRecovery = true;
        mayRemoveProjects = false;
      }
      if (factory && client && workspace) {
        try {
          const archived = await archiveFactoryForCleanup(client, factory);
          expect(archived.status).toBe("archived");
          manifest.cleanup.archiveConfirmed = true;
          const factoryAgentIds = factoryTaskAgentIds([
            manifest.publicInitial,
            manifest.publicBefore,
            manifest.publicAfter,
            ...manifest.cells.flatMap(({ publicBefore, publicAfter }) => [
              publicBefore,
              publicAfter,
            ]),
          ]);
          const baseline = new Set(manifest.baselineActiveAgentIds);
          await expect
            .poll(() => activeAgentAudit(workspace!, baseline, factoryAgentIds), {
              timeout: 60_000,
              intervals: [500, 1000, 2000],
            })
            .toMatchObject({ factoryWorkers: [] });
          manifest.plannerCleanup = await archiveOwnedIntakePlanner({
            client,
            workspace,
            factory,
            baseline,
            factoryAgents: factoryAgentIds,
          });
          manifest.activeAgentIdsAfterArchive = manifest.plannerCleanup.activeAgentIdsAfterArchive;
          manifest.cleanup.workersInactive = true;
          mayRemoveProjects = true;
        } catch (error) {
          manifest.failureCategory ??= "archive_or_active_agents";
          manifest.failureMessage ??= safeFailureMessage(error);
          manifest.cleanup.retainedForRecovery = true;
          mayRemoveProjects = false;
        }
      }
      if (manifest.launchAttempted && !manifest.cleanup.workersInactive) {
        mayRemoveProjects = false;
        manifest.cleanup.retainedForRecovery = true;
      }
      if (mayRemoveProjects && client && factory && workspace && manifest.factoryProjectId) {
        try {
          await expectOwnedFactory(client, factory, manifest.factoryProjectId, workspace.repoPath);
          await client.removeProject(manifest.factoryProjectId);
          expect(
            (await client.listProjects()).projects.some(
              ({ projectId }) => projectId === manifest.factoryProjectId,
            ),
          ).toBe(false);
          expect(
            (await client.fetchWorkspaces()).entries.some(
              ({ projectId }) => projectId === manifest.factoryProjectId,
            ),
          ).toBe(false);
          manifest.cleanup.factoryProjectRemoved = true;
        } catch {
          manifest.failureCategory ??= "factory_project_cleanup";
          manifest.cleanup.retainedForRecovery = true;
          mayRemoveProjects = false;
        }
      }
      if (mayRemoveProjects && client && workspace) {
        try {
          await expectOwnedSeed(client, workspace, retainedRoot(), manifest.baselineProjectIds);
          const seedProjectId = workspace.projectId;
          await client.removeProject(seedProjectId);
          expect(
            (await client.fetchWorkspaces()).entries.some(
              ({ projectId }) => projectId === seedProjectId,
            ),
          ).toBe(false);
          manifest.cleanup.seedProjectRemoved = true;
          await workspace.cleanup();
          const repoAbsent = await access(workspace.repoPath).then(
            () => false,
            () => true,
          );
          expect(repoAbsent).toBe(true);
          manifest.cleanup.seedRepoAbsent = true;
        } catch {
          manifest.failureCategory ??= "seed_cleanup";
          manifest.cleanup.retainedForRecovery = true;
          mayRemoveProjects = false;
        }
      }
      if (mayRemoveProjects && client) {
        try {
          expect(
            (await client.listProjects()).projects.map(({ projectId }) => projectId).sort(),
          ).toEqual(manifest.baselineProjectIds);
          manifest.cleanup.projectInventoryRestored = true;
        } catch {
          manifest.failureCategory ??= "project_inventory";
          manifest.cleanup.retainedForRecovery = true;
          mayRemoveProjects = false;
        }
      }
      if (mayRemoveProjects && client && previousPluginsEnabled !== null) {
        try {
          await client.removePlugin(FACTORY_PLUGIN_ID);
          await client.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled });
          expect((await client.getDaemonConfig()).config.pluginsEnabled ?? false).toBe(
            previousPluginsEnabled,
          );
          manifest.cleanup.pluginRemoved = true;
          manifest.cleanup.configRestored = true;
        } catch {
          manifest.failureCategory ??= "plugin_cleanup";
          manifest.cleanup.retainedForRecovery = true;
        }
      }
      if (client && previousOpenCodeEnabled !== null) {
        try {
          await client.patchDaemonConfig({
            providers: { opencode: { enabled: previousOpenCodeEnabled } },
          });
          expect((await client.getDaemonConfig()).config.providers.opencode?.enabled).toBe(
            previousOpenCodeEnabled,
          );
          manifest.cleanup.openCodeRestored = true;
        } catch {
          manifest.failureCategory ??= "opencode_restore";
          manifest.cleanup.retainedForRecovery = true;
        }
      }
      if (manifest.cleanup.retainedForRecovery) {
        await writeFile(
          recoveryMarker,
          `${JSON.stringify(
            {
              reason: manifest.failureCategory,
              daemonHome: manifest.daemonHome,
              factory,
              factoryProjectId: manifest.factoryProjectId,
              seedRepoPath: workspace?.repoPath ?? null,
              activeAgentIds: workspace ? await activeAgentIds(workspace).catch(() => []) : [],
            },
            null,
            2,
          )}\n`,
        );
      }
      if (client) {
        try {
          await client.close();
          manifest.cleanup.clientClosed = true;
        } catch {
          manifest.failureCategory ??= "client_cleanup";
        }
      }
      try {
        const daemonHome = manifest.daemonHome;
        if (daemonHome) {
          const name = "isolated-daemon.log";
          const destination = path.join(directory, name);
          await copyFile(path.join(daemonHome, "daemon.log"), destination);
          const bytes = await readFile(destination);
          manifest.daemonLog = { name, bytes: bytes.length, sha256: hash(bytes) };
        } else {
          manifest.failureCategory ??= "daemon_log";
        }
      } catch {
        manifest.failureCategory ??= "daemon_log";
      }
      manifest.sourceAfter = await sourceState(hostRoot, pluginRoot);
      manifest.completed =
        primaryError === null &&
        manifest.failureCategory === null &&
        manifest.publicBefore !== null &&
        manifest.publicAfter !== null &&
        (mode === "matrix"
          ? manifest.cells.length === MISSING_CELLS.length &&
            manifest.cells.every(({ screenshot }) => screenshot.bytes > 0)
          : manifest.styles !== null && manifest.screenshot !== null) &&
        manifest.plannerCleanup !== null &&
        manifest.defaultPortAccesses.length === 0 &&
        manifest.cleanup.archiveConfirmed &&
        manifest.cleanup.workersInactive &&
        manifest.cleanup.factoryProjectRemoved &&
        manifest.cleanup.seedProjectRemoved &&
        manifest.cleanup.seedRepoAbsent &&
        manifest.cleanup.projectInventoryRestored &&
        manifest.cleanup.pluginRemoved &&
        manifest.cleanup.configRestored &&
        manifest.cleanup.openCodeRestored &&
        manifest.cleanup.clientClosed &&
        !manifest.cleanup.retainedForRecovery &&
        Boolean(manifest.daemonLog?.bytes) &&
        JSON.stringify(manifest.sourceAfter) === JSON.stringify(sourceBefore);
      await writeFile(
        path.join(
          directory,
          mode === "matrix"
            ? "tc117-working-missing-cells-live-manifest.json"
            : "tc117-working-live-manifest.json",
        ),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    }
    if (primaryError) throw primaryError;
    expect(manifest.completed).toBe(true);
  };

  factoryTest(
    "keeps metadata mono and brief, job, and host composer Sans",
    async ({ page }, testInfo) => {
      await runWorkingProof(page, testInfo, "baseline");
    },
  );
  factoryTest("proves seven missing Working Floor font cells", async ({ page }, testInfo) => {
    await runWorkingProof(page, testInfo, "matrix");
  });
});

function publicState(snapshot: FactorySnapshot) {
  const maker = taskByRole(snapshot, "implementation");
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    status: snapshot.status,
    engineAttached: snapshot.engineAttached ?? null,
    maker: {
      id: maker?.id ?? null,
      status: maker?.status ?? null,
      provider: maker?.provider ?? null,
      agentId: maker?.agentId ?? null,
      agentActivity: maker?.agentActivity ?? null,
    },
    tasks: snapshot.watch.tasks.map(({ id, role, status, agentId }) => ({
      id,
      role,
      status,
      agentId: agentId ?? null,
    })),
  };
}

async function sampleWorkingStyles(page: Page, snapshot: FactorySnapshot) {
  expect(snapshot.goal).toContain(FACTORY_LIVE_GOAL);
  const brief = await sampleBrief(page);
  expectFamily(brief, "Instrument Sans", "Working brief");
  const composer = await sampleText(
    page.locator("textarea[data-composer-input]").filter({ visible: true }).first(),
  );
  expectFamily(composer, "Instrument Sans", "Working host composer");
  const stations = [];
  for (const task of snapshot.watch.tasks) {
    const station = await sampleStation(page, task.id);
    expectFamily(station.provider, "IBM Plex Mono", `${task.id} provider`);
    expectFamily(station.name, "IBM Plex Mono", `${task.id} station name`);
    expectFamily(station.status, "IBM Plex Mono", `${task.id} status`);
    expectFamily(station.job, "Instrument Sans", `${task.id} job`);
    stations.push(station);
  }
  return { brief, composer, stations };
}

async function expectOwnedFactory(
  client: FactoryClient,
  factory: FactoryRef,
  projectId: string,
  seedRepoPath: string,
) {
  const projects = (await client.listProjects()).projects;
  const workspaces = (await client.fetchWorkspaces()).entries;
  expect(projects.filter(({ projectId: id }) => id === projectId)).toHaveLength(1);
  const owned = workspaces.filter(
    ({ id, projectId: owner }) => id === factory.workspaceId && owner === projectId,
  );
  expect(owned).toHaveLength(1);
  const seed = await realpath(seedRepoPath);
  expect(strictChild(seed, await realpath(factory.cwd))).toBe(true);
  expect(strictChild(seed, await realpath(owned[0]!.workspaceDirectory))).toBe(true);
}

async function expectOwnedSeed(
  client: FactoryClient,
  workspace: SeededWorkspace,
  root: string,
  baselineProjectIds: string[],
) {
  expect(baselineProjectIds).not.toContain(workspace.projectId);
  const projects = (await client.listProjects()).projects;
  const workspaces = (await client.fetchWorkspaces()).entries;
  expect(projects.filter(({ projectId }) => projectId === workspace.projectId)).toHaveLength(1);
  const owned = workspaces.filter(
    ({ id, projectId }) => id === workspace.workspaceId && projectId === workspace.projectId,
  );
  expect(owned).toHaveLength(1);
  expect(strictChild(root, await realpath(workspace.repoPath))).toBe(true);
  expect(await realpath(owned[0]!.workspaceDirectory)).toBe(await realpath(workspace.repoPath));
}
