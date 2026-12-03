import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { BrowserContext } from "@playwright/test";
import type { ProviderUsage, ProviderUsageWindow } from "@openkals/protocol/messages";
import { expect, type Page } from "../fixtures";
import { gotoAppShell } from "./app";
import { openCommandCenter } from "./command-center";
import { getServerId } from "./server-id";
import { switchWorkspaceViaSidebar, waitForWorkspaceInSidebar } from "./workspace-ui";

const execFileAsync = promisify(execFile);

export const FACTORY_PLUGIN_ID = "software-factory";
export const FACTORY_LIVE_GOAL = "Build a tested focus-list app";
export const FACTORY_PARENT_RECEIPT = '{"accepted":"old-source-only"}\n';

export const FACTORY_READY_TEAM = {
  schemaVersion: 1 as const,
  status: "ready" as const,
  openQuestions: [] as [],
  rationale: "A small team covers the core journey and its independent check.",
  makers: [
    { id: "journey", name: "Journey Maker", responsibility: "Build the approved user journey." },
  ],
  checkers: [
    {
      id: "checker",
      name: "Journey Checker",
      responsibility: "Run the approved checks independently.",
    },
  ],
  executionStrategy: { kind: "serial" as const, requestedWriterConcurrency: 1 as const },
  intent: {
    revision: 1,
    originalGoal: FACTORY_LIVE_GOAL,
    outcomes: [
      {
        id: "working_app",
        statement: "The app starts and serves its primary page.",
        observableEvidence: "A successful local browser check and runnable receipt.",
      },
    ],
  },
};

export interface FactoryRunReportSnapshot {
  chains?: Array<{
    makerProvider?: string;
    checkerProvider?: string;
    bindingEvidence?: string;
    independence?: string;
    excerpt?: string;
    verdict?: string;
    bounceCount?: number;
    label?: string;
  }>;
  catches?: Array<{
    makerProvider?: string;
    checkerProvider?: string;
    bindingEvidence?: string;
    summary?: string;
    outcome?: string;
    gate?: string;
  }>;
  visual?: Array<{
    id?: string;
    status?: string;
    path?: string | null;
  }>;
}

export interface FactorySnapshot {
  factoryId: string;
  revision: number;
  status: string;
  engineAttached?: boolean;
  goal?: string;
  deliveryLabel?: string | null;
  error?: string | null;
  pendingDecision?: { id: string } | null;
  linkedFromFactoryId?: string | null;
  runReport?: FactoryRunReportSnapshot;
  activityRevision?: number;
  retryActivityRevision?: number;
  previewUrl?: string | null;
  watch: {
    tasks: Array<{
      id: string;
      role: string;
      status: string;
      provider?: string;
      agentId?: string;
      agentActivity?: string;
      attentionReason?: string | null;
      instructions?: string;
      label?: string;
    }>;
    handoffs?: Array<{
      sourceStationId: string;
      targetStationId: string;
      sourceDigest: string;
      targetAgentId: string;
      targetMessageId: string;
    }>;
  };
}

export interface FactoryHostEvidenceSources {
  sourceReceiptPath: string;
  sourceDirectory: string;
  requiredPaths: string[];
  requiredSources: FactoryHostEvidenceSource[];
}

export interface FactoryHostEvidenceSource {
  path: string;
  receiptMetadata?: { bytes: number; sha256: string };
}

const DELIVERED_FACTORY_STATUSES = new Set([
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
]);

function receiptPathFromFactoryError(error: string | null | undefined): string | null {
  if (!error) return null;
  const marker = "Host receipt: ";
  const markerIndex = error.lastIndexOf(marker);
  if (markerIndex < 0) return null;
  return (
    error
      .slice(markerIndex + marker.length)
      .split(/\r?\n/, 1)[0]
      ?.trim() || null
  );
}

export function factoryHostReceiptPathForEvidence(
  snapshot: Pick<FactorySnapshot, "status" | "error" | "runReport">,
): string | null {
  if (!DELIVERED_FACTORY_STATUSES.has(snapshot.status)) {
    return receiptPathFromFactoryError(snapshot.error);
  }

  const verifiedLooks = (snapshot.runReport?.visual ?? []).filter(
    (item) => item.id === "look" && item.status === "verified",
  );
  if (verifiedLooks.length !== 1) {
    throw new Error(
      `Delivered Factory evidence must expose exactly one verified look receipt; found ${String(verifiedLooks.length)}.`,
    );
  }
  const receiptPath = verifiedLooks[0]?.path;
  if (
    typeof receiptPath !== "string" ||
    receiptPath !== receiptPath.trim() ||
    !path.isAbsolute(receiptPath) ||
    path.basename(receiptPath) !== "receipt.v1.json"
  ) {
    throw new Error(
      `Verified look Host receipt path must be an absolute receipt.v1.json path; received ${JSON.stringify(receiptPath)}.`,
    );
  }
  return receiptPath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requirePassedStationReceipt(
  receipt: unknown,
  expectedFactoryId: string | undefined,
  expectedStationId: string,
): unknown[] {
  if (!isRecord(receipt) || !Array.isArray(receipt.scenarios)) {
    throw new Error("Host receipt does not contain a scenarios array.");
  }
  if (receipt.status !== "passed") {
    throw new Error("Host receipt status is not passed.");
  }
  if (receipt.stationId !== expectedStationId) {
    throw new Error(
      `Host receipt station ${String(receipt.stationId)} does not match ${expectedStationId}.`,
    );
  }
  if (typeof receipt.factoryId !== "string" || receipt.factoryId.length === 0) {
    throw new Error("Host receipt does not identify its Factory.");
  }
  if (expectedFactoryId && receipt.factoryId !== expectedFactoryId) {
    throw new Error(
      `Host receipt Factory ${receipt.factoryId} does not match ${expectedFactoryId}.`,
    );
  }
  return receipt.scenarios;
}

async function requireRegularDirectChild(
  candidate: string,
  sourceDirectoryInput: string,
  sourceDirectoryReal: string,
): Promise<string> {
  if (!path.isAbsolute(candidate)) {
    throw new Error(`Host evidence path is not absolute: ${candidate}`);
  }
  const resolvedInput = path.resolve(candidate);
  if (path.dirname(resolvedInput) !== sourceDirectoryInput) {
    throw new Error(
      `Host evidence path is not a direct child of its receipt directory: ${candidate}`,
    );
  }
  const metadata = await lstat(resolvedInput);
  if (!metadata.isFile()) {
    throw new Error(`Host evidence path is not a regular file: ${candidate}`);
  }
  const resolvedReal = await realpath(resolvedInput);
  if (path.dirname(resolvedReal) !== sourceDirectoryReal) {
    throw new Error(`Host evidence path escapes its receipt directory: ${candidate}`);
  }
  return resolvedReal;
}

function receiptScreenshots(scenarios: unknown[]): Map<string, { bytes: number; sha256: string }> {
  const screenshots = new Map<string, { bytes: number; sha256: string }>();
  for (const scenario of scenarios) {
    if (!isRecord(scenario)) throw new Error("Host receipt contains an invalid scenario.");
    if (scenario.screenshot === null) continue;
    if (
      !isRecord(scenario.screenshot) ||
      typeof scenario.screenshot.path !== "string" ||
      !Number.isSafeInteger(scenario.screenshot.bytes) ||
      (scenario.screenshot.bytes as number) <= 0 ||
      typeof scenario.screenshot.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(scenario.screenshot.sha256)
    ) {
      throw new Error("Host receipt contains invalid screenshot metadata.");
    }
    const metadata = {
      bytes: scenario.screenshot.bytes as number,
      sha256: scenario.screenshot.sha256,
    };
    const prior = screenshots.get(scenario.screenshot.path);
    if (prior && (prior.bytes !== metadata.bytes || prior.sha256 !== metadata.sha256)) {
      throw new Error("Host receipt contains conflicting screenshot metadata.");
    }
    screenshots.set(scenario.screenshot.path, metadata);
  }
  return screenshots;
}

async function requireReceiptScreenshots(
  screenshots: Map<string, { bytes: number; sha256: string }>,
  sourceDirectoryInput: string,
  sourceDirectoryReal: string,
): Promise<FactoryHostEvidenceSource[]> {
  const screenshotSources: FactoryHostEvidenceSource[] = [];
  for (const [screenshotPath, expected] of [...screenshots.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (path.extname(screenshotPath).toLowerCase() !== ".png") {
      throw new Error(`Host screenshot path is not a PNG: ${screenshotPath}`);
    }
    const screenshotReal = await requireRegularDirectChild(
      screenshotPath,
      sourceDirectoryInput,
      sourceDirectoryReal,
    );
    const source = { path: screenshotReal, receiptMetadata: expected };
    await readFactoryHostEvidenceSource(source);
    if (!screenshotSources.some((candidate) => candidate.path === screenshotReal)) {
      screenshotSources.push(source);
    }
  }
  return screenshotSources;
}

export async function readFactoryHostEvidenceSource(
  source: FactoryHostEvidenceSource,
): Promise<Buffer> {
  const bytes = await readFile(source.path);
  if (
    source.receiptMetadata &&
    (bytes.byteLength !== source.receiptMetadata.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== source.receiptMetadata.sha256)
  ) {
    throw new Error(`Host screenshot bytes do not match receipt metadata: ${source.path}`);
  }
  return bytes;
}

export async function resolveFactoryHostEvidenceSources(input: {
  openKalsHome: string;
  receiptPath: string;
  expectedFactoryId?: string;
  expectedStationId?: string;
}): Promise<FactoryHostEvidenceSources> {
  if (
    !path.isAbsolute(input.receiptPath) ||
    path.basename(input.receiptPath) !== "receipt.v1.json"
  ) {
    throw new Error(
      `Host receipt path is not an absolute receipt.v1.json path: ${input.receiptPath}`,
    );
  }

  const homeInput = path.resolve(input.openKalsHome);
  const homeReal = await realpath(homeInput);
  const evidenceRootInput = path.join(homeInput, "factory-host-evidence", "v1");
  const evidenceRootReal = await realpath(evidenceRootInput);
  if (evidenceRootReal !== path.join(homeReal, "factory-host-evidence", "v1")) {
    throw new Error("Factory Host evidence root escapes E2E_OPENKALS_HOME.");
  }

  const sourceDirectoryInput = path.dirname(path.resolve(input.receiptPath));
  const sourceDirectoryMetadata = await lstat(sourceDirectoryInput);
  if (!sourceDirectoryMetadata.isDirectory()) {
    throw new Error("Host receipt directory is not a regular directory.");
  }
  const sourceDirectoryReal = await realpath(sourceDirectoryInput);
  if (path.dirname(sourceDirectoryReal) !== evidenceRootReal) {
    throw new Error("Host receipt directory is not a direct child of the Factory evidence root.");
  }
  if (!/^[a-f0-9]{64}$/.test(path.basename(sourceDirectoryReal))) {
    throw new Error("Host receipt directory does not have a valid evidence store key.");
  }

  const receiptReal = await requireRegularDirectChild(
    input.receiptPath,
    sourceDirectoryInput,
    sourceDirectoryReal,
  );
  const receipt = JSON.parse(await readFile(receiptReal, "utf8")) as unknown;
  const scenarios = requirePassedStationReceipt(
    receipt,
    input.expectedFactoryId,
    input.expectedStationId ?? "station_checker",
  );

  const screenshots = receiptScreenshots(scenarios);

  const requestReal = await requireRegularDirectChild(
    path.join(sourceDirectoryInput, "request.v1.json"),
    sourceDirectoryInput,
    sourceDirectoryReal,
  );
  const screenshotSources = await requireReceiptScreenshots(
    screenshots,
    sourceDirectoryInput,
    sourceDirectoryReal,
  );
  const requiredSources: FactoryHostEvidenceSource[] = [
    { path: requestReal },
    { path: receiptReal },
    ...screenshotSources,
  ];

  return {
    sourceReceiptPath: receiptReal,
    sourceDirectory: sourceDirectoryReal,
    requiredPaths: requiredSources.map((source) => source.path),
    requiredSources,
  };
}

export interface FactoryRpcResult {
  ok: boolean;
  code?: string | null;
  message: string | null;
  snapshot: FactorySnapshot | null;
  factoryIds?: string[];
}

export interface FactoryIntakeState {
  id: string;
  revision: number;
  workspaceId: string;
  cwd: string;
  briefPath: string;
  recommendationPath: string;
  stagedDocuments: FactoryStagedDocumentMetadata[];
  review?: {
    briefDigest: string;
    recommendationDigest: string;
    templateDigest: string;
    templateSource?: { kind: string; templateId?: string };
  } | null;
}

export interface FactoryStagedDocumentMetadata {
  fileName: string;
  relativePath: string;
  sha256: string;
  size: number;
}

export function resolveFactoryStagedDocumentSources(input: {
  intakeId: string;
  stagedDocuments: readonly FactoryStagedDocumentMetadata[];
  expected: ReadonlyArray<{ fileName: string; bytes: Uint8Array }>;
}): FactoryStagedDocumentMetadata[] {
  if (!/^intake_[a-f0-9]{24}$/.test(input.intakeId)) {
    throw new Error(`Invalid Factory intake id for staged documents: ${input.intakeId}`);
  }
  const uploadRoot = `.openfactory/intake/${input.intakeId}/uploads`;
  return input.expected.map(({ fileName, bytes }) => {
    if (
      !fileName ||
      fileName === "." ||
      fileName === ".." ||
      fileName.includes("/") ||
      fileName.includes("\\")
    ) {
      throw new Error(`Invalid expected Factory staged-document filename: ${fileName}`);
    }
    const matches = input.stagedDocuments.filter((document) => document.fileName === fileName);
    if (matches.length !== 1) {
      throw new Error(
        `Expected exactly one staged Factory document named ${fileName}; found ${matches.length}.`,
      );
    }
    const document = matches[0] as FactoryStagedDocumentMetadata;
    const expectedPath = `${uploadRoot}/${fileName}`;
    if (
      path.posix.normalize(document.relativePath) !== document.relativePath ||
      document.relativePath !== expectedPath
    ) {
      throw new Error(
        `Staged Factory document ${fileName} has non-canonical path ${document.relativePath}; expected ${expectedPath}.`,
      );
    }
    const expectedSha256 = createHash("sha256").update(bytes).digest("hex");
    if (document.sha256 !== expectedSha256) {
      throw new Error(
        `Staged Factory document ${fileName} digest ${document.sha256} does not match fixture ${expectedSha256}.`,
      );
    }
    if (document.size !== bytes.byteLength) {
      throw new Error(
        `Staged Factory document ${fileName} size ${document.size} does not match fixture ${bytes.byteLength}.`,
      );
    }
    return document;
  });
}

function isFactoryCitationBoundary(character: string | undefined): boolean {
  return character === undefined || /[\s`"'()[\]{}<>,;:!?]/.test(character);
}

function hasExactFactoryCitationToken(markdown: string, relativePath: string): boolean {
  let searchFrom = 0;
  while (searchFrom < markdown.length) {
    const index = markdown.indexOf(relativePath, searchFrom);
    if (index === -1) return false;
    const before = index === 0 ? undefined : markdown[index - 1];
    const afterIndex = index + relativePath.length;
    const after = afterIndex === markdown.length ? undefined : markdown[afterIndex];
    const afterPeriod = after === "." && isFactoryCitationBoundary(markdown[afterIndex + 1]);
    if (isFactoryCitationBoundary(before) && (isFactoryCitationBoundary(after) || afterPeriod)) {
      return true;
    }
    searchFrom = index + 1;
  }
  return false;
}

export function assertFactoryMarkdownCitesStagedDocuments(
  markdown: string,
  sources: readonly Pick<FactoryStagedDocumentMetadata, "relativePath">[],
): void {
  for (const source of sources) {
    if (!hasExactFactoryCitationToken(markdown, source.relativePath)) {
      throw new Error(
        `Factory markdown does not cite the exact staged document path ${source.relativePath}.`,
      );
    }
  }
}

export interface FactoryIntakeResult {
  ok: boolean;
  code?: string | null;
  message: string | null;
  intake: FactoryIntakeState | null;
}

export interface FactorySettingsResult {
  ok: boolean;
  message: string | null;
  liveProviders: Array<{ provider: string }>;
}

export interface FactoryTemplateListResult {
  ok: boolean;
  message: string | null;
  templates: Array<{
    template: Record<string, unknown> & { id: string; revision: number };
  }>;
}

export interface FactoryPluginClient {
  invokePluginRpc(pluginId: string, name: string, input: Record<string, unknown>): Promise<unknown>;
}

export function requireOk<T extends { ok: boolean; message: string | null }>(
  result: T,
  label: string,
): T {
  if (!result.ok) {
    throw new Error(result.message ?? `${label} failed`);
  }
  return result;
}

export async function invokeFactoryRpc(
  client: FactoryPluginClient,
  name: string,
  input: Record<string, unknown>,
): Promise<FactoryRpcResult> {
  return (await client.invokePluginRpc(FACTORY_PLUGIN_ID, name, input)) as FactoryRpcResult;
}

export async function invokeFactoryIntake(
  client: FactoryPluginClient,
  name: string,
  input: Record<string, unknown>,
): Promise<FactoryIntakeResult> {
  return (await client.invokePluginRpc(FACTORY_PLUGIN_ID, name, input)) as FactoryIntakeResult;
}

async function invokeFactoryIntakeOrRetryPrepare(
  client: FactoryPluginClient,
  input: Record<string, unknown>,
): Promise<FactoryIntakeResult> {
  try {
    return await invokeFactoryIntake(client, "factory.intake.prepare", input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("Plugin RPC timed out") || !message.includes("factory.intake.prepare")) {
      throw error;
    }
    console.log("[e2e] Retry factory.intake.prepare after plugin RPC timeout");
    return await invokeFactoryIntake(client, "factory.intake.prepare", input);
  }
}

export function firstBinding(liveProviders: Array<{ provider: string }>, prefix: string): string {
  const matches = liveProviders.filter((item) => item.provider.startsWith(`${prefix}/`));
  if (prefix === "opencode") {
    const hosted = matches.filter((item) => item.provider.startsWith("opencode/opencode/"));
    const pool = hosted.length > 0 ? hosted : matches;
    const match = pool.sort((left, right) =>
      compareOpencodeHostedBindings(left.provider, right.provider),
    )[0];
    if (!match) {
      throw new Error(
        "No live opencode Factory provider. Fork a home that has opencode with E2E_FORK_OPENKALS_HOME_FROM.",
      );
    }
    return match.provider;
  }
  if (prefix === "claude") {
    const match = matches.sort(
      (left, right) =>
        claudeBindingRank(left.provider) - claudeBindingRank(right.provider) ||
        left.provider.localeCompare(right.provider),
    )[0];
    if (!match) {
      throw new Error(
        "No live claude Factory provider. Fork a home that has claude with E2E_FORK_OPENKALS_HOME_FROM.",
      );
    }
    return match.provider;
  }
  const match = matches[0];
  if (!match) {
    throw new Error(
      `No live ${prefix} Factory provider. Fork a home that has ${prefix} with E2E_FORK_OPENKALS_HOME_FROM.`,
    );
  }
  return match.provider;
}

function claudeBindingRank(provider: string): number {
  const model = provider.toLowerCase();
  if (model.includes("opus-5")) return 0;
  if (model.includes("opus")) return 1;
  if (model.includes("sonnet-5")) return 2;
  if (model.includes("sonnet")) return 3;
  return 9;
}

function isModelSpecificUsageWindow(id: string): boolean {
  return /(^|_)model[_-]/.test(id);
}

function modelTokenFromUsageWindow(id: string): string | null {
  const match = id.match(/model[_-]([a-z0-9_-]+)$/i);
  return match ? match[1]!.toLowerCase() : null;
}

function modelUsageWindowMatchesBinding(window: ProviderUsageWindow, binding: string): boolean {
  if (!isModelSpecificUsageWindow(window.id)) return false;
  const token = modelTokenFromUsageWindow(window.id);
  if (!token) return false;
  const model = binding.slice(binding.indexOf("/") + 1).toLowerCase();
  return model.includes(token);
}

function usageWindowExhausted(window: ProviderUsageWindow): boolean {
  return window.remainingPct === 0 || window.usedPct === 100;
}

function usageWindowHasRemaining(window: ProviderUsageWindow): boolean {
  return (
    (window.remainingPct != null && window.remainingPct > 0) ||
    (window.usedPct != null && window.usedPct < 100)
  );
}

function usageWindowHasNumericCapacity(window: ProviderUsageWindow): boolean {
  return (
    (typeof window.remainingPct === "number" && Number.isFinite(window.remainingPct)) ||
    (typeof window.usedPct === "number" && Number.isFinite(window.usedPct))
  );
}

function claudeBindingUsageEligibility(
  binding: string,
  usage: ProviderUsage,
): { status: "eligible" } | { status: "exhausted" | "unknown"; reason: string } {
  const modelWindows = usage.windows.filter((window) =>
    modelUsageWindowMatchesBinding(window, binding),
  );
  const exhaustedModelWindow = modelWindows.find(usageWindowExhausted);
  const modelHasRemaining = modelWindows.some(usageWindowHasRemaining);
  if (exhaustedModelWindow && !modelHasRemaining) {
    return {
      status: "exhausted",
      reason: `${exhaustedModelWindow.label || exhaustedModelWindow.id} is exhausted`,
    };
  }

  const generalWindows = usage.windows.filter((window) => !isModelSpecificUsageWindow(window.id));
  if (generalWindows.some(usageWindowHasRemaining)) {
    return { status: "eligible" };
  }
  const exhaustedGeneralWindow = generalWindows.find(usageWindowExhausted);
  if (exhaustedGeneralWindow) {
    return {
      status: "exhausted",
      reason: `${exhaustedGeneralWindow.label || exhaustedGeneralWindow.id} is exhausted`,
    };
  }

  const balances = usage.balances ?? [];
  const exhaustedBalance = balances.find((balance) => balance.remaining === 0);
  if (exhaustedBalance) {
    return {
      status: "exhausted",
      reason: `${exhaustedBalance.label || exhaustedBalance.id} balance is exhausted`,
    };
  }
  if (![...generalWindows, ...modelWindows].some(usageWindowHasNumericCapacity)) {
    return {
      status: "unknown",
      reason: "no applicable general or model window has numeric capacity evidence",
    };
  }
  return { status: "eligible" };
}

export function firstEligibleClaudeBinding(
  liveProviders: Array<{ provider: string }>,
  providerUsage: readonly ProviderUsage[],
): string {
  const claudeBindings = liveProviders
    .filter((item) => item.provider.startsWith("claude/"))
    .sort(
      (left, right) =>
        claudeBindingRank(left.provider) - claudeBindingRank(right.provider) ||
        left.provider.localeCompare(right.provider),
    );
  if (claudeBindings.length === 0) {
    return firstBinding(liveProviders, "claude");
  }
  const claudeUsage = providerUsage.filter((item) => item.providerId === "claude");
  if (claudeUsage.length === 0) {
    throw new Error(
      `Claude Factory Checker bindings are present in the live catalog (${claudeBindings.map((item) => item.provider).join(", ")}), but public provider usage has no claude record.`,
    );
  }
  if (claudeUsage.length !== 1) {
    throw new Error(
      `Claude Factory Checker eligibility requires exactly one public claude usage record, found ${claudeUsage.length}; catalog bindings=${claudeBindings.map((item) => item.provider).join(", ")}.`,
    );
  }
  const usage = claudeUsage[0]!;
  if (usage.status !== "available") {
    throw new Error(
      `Claude Factory Checker is not eligible: public provider usage status=${usage.status}${usage.error ? ` error=${usage.error}` : ""}; catalog bindings=${claudeBindings.map((item) => item.provider).join(", ")}.`,
    );
  }
  const exhausted: string[] = [];
  const unknown: string[] = [];
  for (const binding of claudeBindings) {
    const eligibility = claudeBindingUsageEligibility(binding.provider, usage);
    if (eligibility.status === "eligible") return binding.provider;
    const diagnostic = `${binding.provider}: ${eligibility.reason}`;
    if (eligibility.status === "unknown") unknown.push(diagnostic);
    else exhausted.push(diagnostic);
  }
  if (unknown.length > 0) {
    throw new Error(
      `Claude Factory Checker eligibility is unknown because no catalog-listed binding has actionable numeric quota evidence: ${unknown.join("; ")}${exhausted.length > 0 ? `; exhausted=${exhausted.join("; ")}` : ""}.`,
    );
  }
  throw new Error(
    `Claude Factory Checker quota is exhausted for every catalog-listed binding: ${exhausted.join("; ")}.`,
  );
}

async function eligibleClaudeBinding(
  client: FactoryPluginClient,
  liveProviders: Array<{ provider: string }>,
): Promise<string> {
  const usageClient = client as FactoryPluginClient & {
    listProviderUsage?: () => Promise<{ providers: ProviderUsage[] }>;
  };
  if (typeof usageClient.listProviderUsage !== "function") {
    throw new Error(
      "Claude Factory Checker eligibility requires the public listProviderUsage() daemon API.",
    );
  }
  let usage: { providers: ProviderUsage[] };
  try {
    usage = await usageClient.listProviderUsage();
  } catch (error) {
    throw new Error(
      `Claude Factory Checker provider usage could not be read: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return firstEligibleClaudeBinding(liveProviders, usage.providers);
}

export function taskByRole(snapshot: FactorySnapshot, role: string) {
  return snapshot.watch.tasks.find((task) => task.role === role);
}

export function watchTasksHaveStationGoals(snapshot: FactorySnapshot): boolean {
  const governor = taskByRole(snapshot, "governor");
  const maker = taskByRole(snapshot, "implementation");
  const checker = taskByRole(snapshot, "checking");
  return Boolean(
    governor?.instructions?.includes("Authorize the Factory plan from the Factory Goal") &&
    maker?.instructions?.includes("Build the app and tests/") &&
    checker?.instructions?.includes("Verdict only"),
  );
}

export function makerCheckerCatchSummaries(snapshot: FactorySnapshot): string[] {
  return (snapshot.runReport?.catches ?? [])
    .map((item) => item.summary?.trim())
    .filter((item): item is string => Boolean(item));
}

export function expectStationAndGovernorGoals(snapshot: FactorySnapshot): void {
  expect(watchTasksHaveStationGoals(snapshot)).toBe(true);
  const governor = taskByRole(snapshot, "governor");
  const maker = taskByRole(snapshot, "implementation");
  const checker = taskByRole(snapshot, "checking");
  expect(governor?.instructions).toMatch(/Do not write product files/);
  expect(maker?.instructions).toMatch(/Do not re-plan or replace an existing design/);
  expect(checker?.instructions).toMatch(/Do not author product files/);
}

export function expectIndependentOpenCodeClaudePair(snapshot: FactorySnapshot): void {
  const chains = snapshot.runReport?.chains ?? [];
  expect(chains.length).toBeGreaterThan(0);
  for (const chain of chains) {
    expect(chain.makerProvider).toMatch(/^opencode\//);
    expect(chain.checkerProvider).toMatch(/^claude\//);
    expect(chain.makerProvider).not.toMatch(/^claude\//);
    expect(chain.checkerProvider).not.toMatch(/^opencode\//);
  }
  for (const caught of snapshot.runReport?.catches ?? []) {
    expect(caught.makerProvider).toMatch(/^opencode\//);
    expect(caught.checkerProvider).toMatch(/^claude\//);
    expect(caught.summary?.trim().length).toBeGreaterThan(0);
    expect(caught.summary).not.toBe("Checker accepted.");
  }
}

export function makerCompletedBeforeChecker(snapshot: FactorySnapshot): boolean {
  const makers = snapshot.watch.tasks.filter((task) => task.role === "implementation");
  const checkers = snapshot.watch.tasks.filter((task) => task.role === "checking");
  const inFlight = makers.some(
    (task) =>
      task.status === "started" ||
      task.status === "running" ||
      task.status === "queued" ||
      task.status === "starting",
  );
  return (
    makers.length === 1 &&
    makers[0]?.status === "completed" &&
    Boolean(makers[0]?.provider?.startsWith("opencode/")) &&
    !inFlight &&
    checkers.every((task) => task.status !== "completed")
  );
}

export function factoryReachedTerminal(snapshot: FactorySnapshot): boolean {
  return (
    Boolean(snapshot.deliveryLabel) ||
    snapshot.status === "verified" ||
    snapshot.status === "needs_attention" ||
    snapshot.status === "failed" ||
    snapshot.status === "waiting_for_provider"
  );
}

export function snapshotWaitDetail(snapshot: FactorySnapshot | null): string {
  if (!snapshot) {
    return "status=none error=none";
  }
  const tasks = snapshot.watch.tasks
    .map(
      (task) =>
        `${task.role}:${task.status}:${task.provider ?? "none"}:${task.agentActivity ?? "none"}:${task.attentionReason ?? "none"}`,
    )
    .join(",");
  return `status=${snapshot.status} delivery=${snapshot.deliveryLabel ?? "none"} error=${snapshot.error ?? "none"} decision=${snapshot.pendingDecision?.id ?? "none"} tasks=${tasks || "none"}`;
}

export async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

const OPEN_CODE_HOSTED_BINDING_PREFIXES = ["opencode/opencode/", "opencode/opencode-go/"] as const;

function isOpenCodeHostedBinding(value: string | undefined): value is string {
  return OPEN_CODE_HOSTED_BINDING_PREFIXES.some((prefix) => value?.startsWith(prefix));
}

function exactOpenCodeMakerBinding(input: {
  value: string | undefined;
  label: string;
  catalog: Array<{ provider: string }>;
  filtered: Array<{ provider: string }>;
}): string {
  if (input.value?.startsWith("codex/")) {
    throw new Error(`${input.label} must not use Codex, got ${input.value}`);
  }
  if (!isOpenCodeHostedBinding(input.value)) {
    throw new Error(
      `${input.label} must be an exact OpenCode-hosted binding (opencode/opencode/* or opencode/opencode-go/*), got ${input.value || "empty"}`,
    );
  }
  if (!input.catalog.some((item) => item.provider === input.value)) {
    throw new Error(
      `${input.label}=${input.value} is absent from the live provider catalog; available bindings: ${input.catalog.map((item) => item.provider).join(", ") || "none"}`,
    );
  }
  if (!input.filtered.some((item) => item.provider === input.value)) {
    throw new Error(`${input.label}=${input.value} was excluded by Factory Maker filters`);
  }
  return input.value;
}

export function factoryMakerProviderOverride(
  environment: { E2E_FACTORY_MAKER_PROVIDER?: string } = {
    E2E_FACTORY_MAKER_PROVIDER: process.env.E2E_FACTORY_MAKER_PROVIDER,
  },
): string | undefined {
  return environment.E2E_FACTORY_MAKER_PROVIDER?.trim() || undefined;
}

interface OpenCodeMakerOptions {
  skipMakerIncludes?: string[];
  makerProvider?: string;
}

function openCodeMakerBinding(
  liveProviders: Array<{ provider: string }>,
  options: OpenCodeMakerOptions | undefined,
  owner: string,
): string {
  const skip = (options?.skipMakerIncludes ?? []).map((item) => item.toLowerCase());
  const filtered =
    skip.length === 0
      ? liveProviders
      : liveProviders.filter(
          (item) => !skip.some((needle) => item.provider.toLowerCase().includes(needle)),
        );
  const optionMakerProvided = options?.makerProvider !== undefined;
  const makerOverride = optionMakerProvided
    ? options.makerProvider?.trim()
    : factoryMakerProviderOverride();
  const makerOverrideLabel = optionMakerProvided
    ? `${owner} makerProvider`
    : "E2E_FACTORY_MAKER_PROVIDER";
  return optionMakerProvided || makerOverride
    ? exactOpenCodeMakerBinding({
        value: makerOverride,
        label: makerOverrideLabel,
        catalog: liveProviders,
        filtered,
      })
    : firstBinding(filtered, "opencode");
}

export async function pinOpenCodeClaudeSlots(
  client: FactoryPluginClient,
  options?: OpenCodeMakerOptions,
): Promise<{
  opencode: string;
  claude: string;
}> {
  const settings = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as FactorySettingsResult,
    "factory.settings.get",
  );
  const opencode = openCodeMakerBinding(settings.liveProviders, options, "pinOpenCodeClaudeSlots");
  const claude = await eligibleClaudeBinding(client, settings.liveProviders);
  if (!isOpenCodeHostedBinding(opencode)) {
    throw new Error(`Live Factory Maker must use an OpenCode-hosted model, got ${opencode}`);
  }
  if (opencode.startsWith("codex/") || claude.startsWith("codex/")) {
    throw new Error("Live Factory proof must not use Codex as Maker or Checker");
  }
  requireOk(
    (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.set", {
      maxParallelInstances: 1,
      slots: [{ makerProvider: opencode, checkerProvider: claude }],
    })) as FactorySettingsResult,
    "factory.settings.set",
  );
  console.log(`[e2e] Factory pins maker=${opencode} checker=${claude}`);
  return { opencode, claude };
}

export interface OpenCodeCodexFactoryPair {
  opencode: string;
  codex: string;
}

export async function pinOpenCodeCodexSlots(
  client: FactoryPluginClient,
  options?: OpenCodeMakerOptions,
): Promise<OpenCodeCodexFactoryPair> {
  const settings = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as FactorySettingsResult,
    "factory.settings.get",
  );
  const opencode = openCodeMakerBinding(settings.liveProviders, options, "pinOpenCodeCodexSlots");
  const codex = firstBinding(settings.liveProviders, "codex");
  if (!isOpenCodeHostedBinding(opencode)) {
    throw new Error(`Live Factory Maker must use an OpenCode-hosted model, got ${opencode}`);
  }
  if (!codex.startsWith("codex/")) {
    throw new Error(`Live Factory Checker must use Codex, got ${codex}`);
  }
  requireOk(
    (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.set", {
      maxParallelInstances: 1,
      slots: [{ makerProvider: opencode, checkerProvider: codex }],
    })) as FactorySettingsResult,
    "factory.settings.set",
  );
  console.log(`[e2e] Factory pins maker=${opencode} checker=${codex}`);
  return { opencode, codex };
}

export async function pinCodexClaudeSlots(client: FactoryPluginClient): Promise<{
  codex: string;
  claude: string;
}> {
  const settings = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as FactorySettingsResult,
    "factory.settings.get",
  );
  const codex = firstBinding(settings.liveProviders, "codex");
  const claude = await eligibleClaudeBinding(client, settings.liveProviders);
  if (!codex.startsWith("codex/")) {
    throw new Error(`Live Codex smoke Maker must use Codex, got ${codex}`);
  }
  requireOk(
    (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.set", {
      maxParallelInstances: 1,
      slots: [{ makerProvider: codex, checkerProvider: claude }],
    })) as FactorySettingsResult,
    "factory.settings.set",
  );
  console.log(`[e2e] Factory pins maker=${codex} checker=${claude}`);
  return { codex, claude };
}

export function pairedFactoryPluginRoot(): string {
  const explicitRoot = process.env.OPENKALS_FACTORY_PLUGIN_SOURCE?.trim();
  if (explicitRoot) {
    if (!path.isAbsolute(explicitRoot)) {
      throw new Error("OPENKALS_FACTORY_PLUGIN_SOURCE must be an absolute path");
    }
    return path.resolve(explicitRoot);
  }
  const hostRoot = path.resolve(process.cwd(), "../..");
  const hostName = path.basename(hostRoot);
  if (!hostName.startsWith("openKals")) {
    throw new Error(`Cannot derive paired Factory plugin from ${hostRoot}`);
  }
  return path.join(
    path.dirname(hostRoot),
    `Software-Factory-Plugins${hostName.slice("openKals".length)}`,
  );
}

export const FACTORY_ASK_PERMISSION_SENTINEL = "factory-ask-permission";

export async function enableFactoryAskPermission(): Promise<void> {
  const home = process.env.E2E_OPENKALS_HOME?.trim();
  if (!home) {
    throw new Error(
      "E2E_OPENKALS_HOME is required to leave Factory OpenCode asking for permission",
    );
  }
  await writeFile(path.join(home, FACTORY_ASK_PERMISSION_SENTINEL), "");
}

export async function launchCatalogSimpleApp(
  client: FactoryPluginClient,
  input: {
    requestPrefix: string;
    parentDirectory: string;
    name?: string;
    title?: string;
    shortGoal?: string;
    visualDirection?: string;
    templateId?: string;
    templateSelection?: "catalog" | "recommended";
    project?:
      | { kind: "new"; name?: string; parentDirectory: string }
      | { kind: "existing"; cwd: string };
    beforeApprove?: () => Promise<void>;
  },
): Promise<{ cwd: string; workspaceId: string; factoryId: string }> {
  const templateSelection = input.templateSelection ?? "catalog";
  const templateId = input.templateId ?? "app-maker-checker.v1";
  const shortGoal = input.shortGoal ?? FACTORY_LIVE_GOAL;
  const template =
    templateSelection === "catalog" ? await catalogTemplate(client, templateId) : null;
  const project = input.project ?? {
    kind: "new" as const,
    name: input.name ?? "focus-list",
    parentDirectory: input.parentDirectory,
  };
  const live = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as FactorySettingsResult,
    "factory.settings.get",
  );
  console.log(
    `[e2e] Factory live providers: ${live.liveProviders.map((item) => item.provider).join(",") || "none"}`,
  );
  const prepared = requireOk(
    await invokeFactoryIntakeOrRetryPrepare(client, {
      requestId: `${input.requestPrefix}-prepare`,
      title: input.title ?? "Focus list",
      shortGoal,
      project,
    }),
    "factory.intake.prepare",
  );
  if (!prepared.intake) {
    throw new Error("Intake prepare did not return state");
  }
  const cwd = prepared.intake.cwd;
  const workspaceId = prepared.intake.workspaceId;
  await waitForPlannerIdle(client, cwd, prepared.intake.id);
  await writeIntakeArtifacts(cwd, prepared.intake, {
    goal: shortGoal,
    visual: input.visualDirection,
  });
  const reviewed = await waitForIntakeReview(client, cwd, prepared.intake.id);
  const selected = requireOk(
    await invokeFactoryIntake(client, "factory.intake.template.select", {
      requestId: `${input.requestPrefix}-select`,
      cwd,
      intakeId: reviewed.id,
      expectedRevision: reviewed.revision,
      selection:
        templateSelection === "recommended"
          ? { kind: "recommended" }
          : { kind: "catalog", template },
    }),
    "factory.intake.template.select",
  );
  if (!selected.intake?.review) {
    throw new Error("Template select did not return a reviewed template");
  }
  if (templateSelection === "recommended") {
    expect(selected.intake.review.templateSource).toEqual({ kind: "recommended" });
  } else if (template) {
    expect(selected.intake.review.templateSource).toEqual({
      kind: "catalog",
      templateId,
      revision: template.revision,
    });
  } else {
    throw new Error("Catalog template select is missing the catalog snapshot");
  }
  if (input.beforeApprove) {
    await input.beforeApprove();
  }
  const launched = requireOk(
    await invokeFactoryRpc(client, "factory.intake.approve", {
      schemaVersion: 2,
      cwd,
      intakeId: selected.intake.id,
      expectedRevision: selected.intake.revision,
      briefDigest: selected.intake.review.briefDigest,
      recommendationDigest: selected.intake.review.recommendationDigest,
      templateDigest: selected.intake.review.templateDigest,
    }),
    "factory.intake.approve",
  );
  const factoryId = launched.snapshot?.factoryId;
  if (!factoryId) {
    throw new Error("Intake approve did not start a Factory");
  }
  return { cwd, workspaceId, factoryId };
}

export async function resolveFactoryGitCommonDir(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--git-common-dir"], { cwd });
  return path.resolve(cwd, stdout.trim());
}

export function factoryStorageRoot(gitCommonDir: string, factoryId: string): string {
  return path.join(gitCommonDir, "openkals", "factories", factoryId);
}

export async function readProductCaptureCommit(cwd: string): Promise<string> {
  const captureFile = JSON.parse(
    await readFile(path.join(cwd, ".openfactory", "module-captures.json"), "utf8"),
  ) as { $productCapture?: { commit?: string } };
  const commit = captureFile.$productCapture?.commit ?? "";
  if (!/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error("Factory delivery did not seal a product capture");
  }
  return commit;
}

export async function gitShow(cwd: string, spec: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["show", spec], {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

export async function deliveredServerRel(cwd: string): Promise<string> {
  const names = [
    "server.mjs",
    "server.js",
    "index.mjs",
    "index.js",
    "app.mjs",
    "app.js",
    "src/server.mjs",
    "src/server.js",
  ];
  for (const name of names) {
    if (await exists(path.join(cwd, name))) return name;
  }
  throw new Error(`Delivered Factory is missing a server entry under ${cwd}`);
}

export async function deliveredVisualSource(cwd: string): Promise<string> {
  const rels: string[] = [];
  try {
    rels.push(await deliveredServerRel(cwd));
  } catch {
    // Collect HTML/CSS even when the HTTP entry uses an unusual name.
  }
  for (const extra of [
    "index.html",
    "public/index.html",
    "public/styles.css",
    "public/app.css",
    "public/app.js",
    "styles.css",
    "tokens.css",
    "app.js",
  ]) {
    if (await exists(path.join(cwd, extra))) rels.push(extra);
  }
  try {
    for (const name of await readdir(path.join(cwd, "public"))) {
      if (/\.(css|html|js)$/i.test(name)) rels.push(path.join("public", name));
    }
  } catch {
    // No public/ directory; the named extras above still apply.
  }
  const unique = [...new Set(rels)];
  if (unique.length === 0) {
    throw new Error(`Delivered Factory has no HTML, CSS, or server source under ${cwd}`);
  }
  const chunks: string[] = [];
  for (const rel of unique) {
    chunks.push(await readFile(path.join(cwd, rel), "utf8"));
  }
  return chunks.join("\n");
}

export async function writeParentReceiptMarker(
  gitCommonDir: string,
  factoryId: string,
): Promise<string> {
  const receiptPath = path.join(
    factoryStorageRoot(gitCommonDir, factoryId),
    "receipts",
    "old.json",
  );
  await mkdir(path.dirname(receiptPath), { recursive: true });
  await writeFile(receiptPath, FACTORY_PARENT_RECEIPT);
  return receiptPath;
}

export async function preflightFactoryIds(
  client: FactoryPluginClient,
  cwd: string,
  workspaceId: string,
): Promise<string[]> {
  const result = await invokeFactoryRpc(client, "factory.preflight", { cwd, workspaceId });
  if (!result.ok) {
    throw new Error(result.message ?? "factory.preflight failed");
  }
  return result.factoryIds ?? [];
}

export async function catalogTemplate(
  client: FactoryPluginClient,
  templateId: string,
): Promise<Record<string, unknown> & { id: string; revision: number }> {
  const templates = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.template.list",
      {},
    )) as FactoryTemplateListResult,
    "factory.template.list",
  );
  const match = templates.templates.find((entry) => entry.template.id === templateId);
  if (!match) {
    throw new Error(`Catalog template ${templateId} is missing`);
  }
  return match.template;
}

export async function simpleAppTemplate(
  client: FactoryPluginClient,
): Promise<Record<string, unknown> & { id: string; revision: number }> {
  return catalogTemplate(client, "app-maker-checker.v1");
}

export async function writeIntakeArtifacts(
  repoPath: string,
  state: FactoryIntakeState,
  extras: { goal?: string; visual?: string } = {},
): Promise<void> {
  const goal = extras.goal ?? FACTORY_LIVE_GOAL;
  const visual =
    extras.visual ?? "A calm accessible layout with a clear primary action and readable contrast.";
  await mkdir(path.dirname(path.join(repoPath, state.briefPath)), { recursive: true });
  await writeFile(
    path.join(repoPath, state.briefPath),
    `# Factory brief

## Outcome

${goal}

## Acceptance criteria

The app starts and serves its primary page. A successful local browser check and runnable receipt.

## Experience and visual direction

${visual}
`,
  );
  await writeFile(
    path.join(repoPath, state.recommendationPath),
    `${JSON.stringify({
      ...FACTORY_READY_TEAM,
      intent: { ...FACTORY_READY_TEAM.intent, originalGoal: goal },
    })}\n`,
  );
}

export async function waitForPlannerIdle(
  client: FactoryPluginClient,
  repoPath: string,
  intakeId: string,
): Promise<void> {
  const deadline = Date.now() + 15 * 60 * 1000;
  let unavailableSince: number | null = null;
  while (Date.now() < deadline) {
    const attempt = await invokeFactoryIntake(client, "factory.intake.review", {
      cwd: repoPath,
      intakeId,
    });
    if (attempt.ok || attempt.code === "intake_requirements_incomplete") {
      return;
    }
    const finishing =
      attempt.code === "intake_planner_missing" ||
      (attempt.code === "intake_planner_busy" &&
        (attempt.message ?? "").includes("finish before reviewing"));
    const unavailable =
      attempt.code === "intake_planner_busy" && (attempt.message ?? "").includes("unavailable");
    if (finishing) {
      unavailableSince = null;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      continue;
    }
    if (unavailable) {
      unavailableSince ??= Date.now();
      if (Date.now() - unavailableSince < 90_000) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        continue;
      }
    }
    throw new Error(attempt.message ?? "Planning agent did not become idle");
  }
  throw new Error("Planning agent did not become idle for review");
}

export async function waitForIntakeReview(
  client: FactoryPluginClient,
  repoPath: string,
  intakeId: string,
): Promise<FactoryIntakeState> {
  const deadline = Date.now() + 15 * 60 * 1000;
  let unavailableSince: number | null = null;
  while (Date.now() < deadline) {
    const attempt = await invokeFactoryIntake(client, "factory.intake.review", {
      cwd: repoPath,
      intakeId,
    });
    if (attempt.ok && attempt.intake) {
      return attempt.intake;
    }
    const finishing =
      attempt.code === "intake_planner_missing" ||
      (attempt.code === "intake_planner_busy" &&
        (attempt.message ?? "").includes("finish before reviewing"));
    const unavailable =
      attempt.code === "intake_planner_busy" && (attempt.message ?? "").includes("unavailable");
    if (finishing) {
      unavailableSince = null;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      continue;
    }
    if (unavailable) {
      unavailableSince ??= Date.now();
      if (Date.now() - unavailableSince < 90_000) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        continue;
      }
    }
    throw new Error(attempt.message ?? "factory.intake.review failed");
  }
  throw new Error("Planning agent did not become idle for review");
}

export async function snapshotFactory(
  client: FactoryPluginClient,
  input: { cwd: string; workspaceId: string; factoryId: string },
): Promise<FactorySnapshot> {
  const result = await invokeFactoryRpc(client, "factory.snapshot", factoryRpcRef(input));
  if (!result.ok || !result.snapshot) {
    throw new Error(result.message ?? "factory.snapshot failed");
  }
  return result.snapshot;
}

export interface FactoryCleanupArchivePolicy {
  refreshDelayMs: number;
  maxRecoverableFailures: number;
  timeoutMs: number;
  nowMs: () => number;
}

const DEFAULT_FACTORY_CLEANUP_ARCHIVE_POLICY: FactoryCleanupArchivePolicy = {
  refreshDelayMs: 2_000,
  maxRecoverableFailures: 3,
  timeoutMs: 120_000,
  nowMs: Date.now,
};

function factoryRpcRef(input: { cwd: string; workspaceId: string; factoryId: string }): {
  cwd: string;
  workspaceId: string;
  factoryId: string;
} {
  return {
    cwd: input.cwd,
    workspaceId: input.workspaceId,
    factoryId: input.factoryId,
  };
}

function indeterminateFactoryCommandError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /timed out|timeout|transport disconnected|websocket closed|connection closed|econnreset|epipe/i.test(
    message,
  );
}

/** Archives a Factory and confirms that the archived state was persisted before cleanup proceeds. */
export async function archiveFactoryForCleanup(
  client: FactoryPluginClient,
  input: { cwd: string; workspaceId: string; factoryId: string },
  policyOverrides: Partial<FactoryCleanupArchivePolicy> = {},
): Promise<FactorySnapshot> {
  const factory = factoryRpcRef(input);
  const policy = { ...DEFAULT_FACTORY_CLEANUP_ARCHIVE_POLICY, ...policyOverrides };
  const deadline = policy.nowMs() + policy.timeoutMs;
  const commandId = `cmd_cleanup_archive_${factory.factoryId}`;
  let snapshot = await snapshotFactory(client, factory);
  let recoverableFailures = 0;

  while (true) {
    if (policy.nowMs() >= deadline) {
      throw new Error(
        `Factory cleanup archive timed out for ${factory.factoryId} after ${recoverableFailures} recoverable failures.`,
      );
    }

    let command: FactoryRpcResult;
    try {
      command = await invokeFactoryRpc(client, "factory.command", {
        cwd: factory.cwd,
        workspaceId: factory.workspaceId,
        factoryId: factory.factoryId,
        command: {
          id: commandId,
          expectedRevision: snapshot.revision,
          kind: "archive",
        },
      });
    } catch (error) {
      if (!indeterminateFactoryCommandError(error)) throw error;
      recoverableFailures += 1;
      if (recoverableFailures >= policy.maxRecoverableFailures) {
        throw new Error(
          `Factory cleanup archive stopped after ${recoverableFailures} indeterminate transport failures for ${factory.factoryId}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      await waitForRetryDelay(policy.refreshDelayMs);
      snapshot = await snapshotFactory(client, factory);
      continue;
    }

    if (!command.ok) {
      const code = command.code ?? "unknown";
      if (code !== "stale_revision") {
        throw new Error(
          `Factory cleanup archive failed code=${code} for ${factory.factoryId}: ${command.message ?? "no diagnostic"}`,
        );
      }
      recoverableFailures += 1;
      if (recoverableFailures >= policy.maxRecoverableFailures) {
        throw new Error(
          `Factory cleanup archive stopped after ${recoverableFailures} stale_revision collisions for ${factory.factoryId}.`,
        );
      }
      await waitForRetryDelay(policy.refreshDelayMs);
      snapshot = await snapshotFactory(client, factory);
      continue;
    }

    if (command.snapshot?.status !== "archived") {
      throw new Error(
        `Factory cleanup archive acknowledgement for ${factory.factoryId} was ${command.snapshot?.status ?? "missing"}, not archived.`,
      );
    }
    const persisted = await snapshotFactory(client, factory);
    if (persisted.status !== "archived") {
      throw new Error(
        `Factory cleanup archive was not persisted for ${factory.factoryId}; fresh status is ${persisted.status}.`,
      );
    }
    return persisted;
  }
}

export interface FactoryTestCleanupDiagnostic {
  factoryId: string | null;
  archived: boolean;
  projectRemovalAttempted: boolean;
  workspaceRemovalAttempted: boolean;
  errors: string[];
}

/** Applies the cleanup safety gate while preserving any error raised by the test body. */
export async function cleanupFactoryTestResources(input: {
  primaryError?: unknown;
  factory: { cwd: string; workspaceId: string; factoryId: string } | null;
  archive: () => Promise<FactorySnapshot>;
  removeProject: () => Promise<void>;
  removeWorkspace: () => Promise<void>;
  closeClient: () => Promise<void>;
  reportFailure?: (diagnostic: FactoryTestCleanupDiagnostic) => Promise<void>;
}): Promise<void> {
  const errors: string[] = [];
  let archived = false;
  let projectRemovalAttempted = false;
  let workspaceRemovalAttempted = false;

  if (!input.factory) {
    errors.push("Factory reference was not captured; project and workspace were retained.");
  } else {
    try {
      const archivedSnapshot = await input.archive();
      if (archivedSnapshot.status !== "archived") {
        throw new Error(
          `archive callback returned ${archivedSnapshot.status}, not an archived snapshot`,
        );
      }
      archived = true;
    } catch (error) {
      errors.push(
        `Factory archive failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (archived) {
    projectRemovalAttempted = true;
    try {
      await input.removeProject();
    } catch (error) {
      errors.push(
        `Project removal failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    workspaceRemovalAttempted = true;
    try {
      await input.removeWorkspace();
    } catch (error) {
      errors.push(
        `Workspace removal failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  try {
    await input.closeClient();
  } catch (error) {
    errors.push(`Client close failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (errors.length > 0) {
    const diagnostic: FactoryTestCleanupDiagnostic = {
      factoryId: input.factory?.factoryId ?? null,
      archived,
      projectRemovalAttempted,
      workspaceRemovalAttempted,
      errors,
    };
    try {
      await input.reportFailure?.(diagnostic);
    } catch (error) {
      console.error(
        `[e2e] Factory cleanup diagnostic reporting failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (input.primaryError !== undefined) throw input.primaryError;
  if (errors.length > 0) throw new Error(`Factory cleanup failed: ${errors.join("; ")}`);
}

export async function waitForFactorySnapshot(
  client: FactoryPluginClient,
  input: { cwd: string; workspaceId: string; factoryId: string },
  predicate: (snapshot: FactorySnapshot) => boolean,
  timeoutMs: number,
  label: string,
  page?: Page,
  pollDelayMs = 2_000,
): Promise<FactorySnapshot> {
  const deadline = Date.now() + timeoutMs;
  let latest: FactorySnapshot | null = null;
  let keepAlive = page;
  let loggedClosed = false;
  while (Date.now() < deadline) {
    if (keepAlive) {
      if (keepAlive.isClosed()) {
        if (!loggedClosed) {
          console.log(`[e2e] ${label}: Floor tab closed; waiting on factory snapshot`);
          loggedClosed = true;
        }
        keepAlive = undefined;
      } else {
        await keepAlive.evaluate(() => true).catch(() => undefined);
      }
    }
    latest = await snapshotFactory(client, input);
    if (predicate(latest)) {
      return latest;
    }
    await waitForRetryDelay(pollDelayMs);
  }
  throw new Error(`${label} (${snapshotWaitDetail(latest)})`);
}

function isRetryableProviderStall(snapshot: FactorySnapshot): boolean {
  if (snapshot.status !== "waiting_for_provider" && snapshot.status !== "needs_attention") {
    return false;
  }
  const error = snapshot.error ?? "";
  if (
    error.includes("does not match this Factory") ||
    error.includes("different execution class")
  ) {
    return false;
  }
  return (
    snapshot.status === "waiting_for_provider" ||
    snapshot.pendingDecision?.id === "station_failed" ||
    snapshot.pendingDecision?.id === "waiting_for_provider" ||
    (snapshot.status === "needs_attention" && error.includes("Station failed"))
  );
}

export interface FactoryProviderRetryPolicy {
  refreshDelayMs: number;
  maxStaleCollisions: number;
  maxAcceptedProviderRetries: number;
  progressTimeoutMs: number;
  progressPollDelayMs: number;
  nowMs: () => number;
  observeRetryableTerminal?: (snapshot: FactorySnapshot) => void;
}

const DEFAULT_FACTORY_PROVIDER_RETRY_POLICY: FactoryProviderRetryPolicy = {
  refreshDelayMs: 2_000,
  maxStaleCollisions: 3,
  maxAcceptedProviderRetries: 3,
  progressTimeoutMs: 120_000,
  progressPollDelayMs: 2_000,
  nowMs: Date.now,
};

function retryActivityRevision(snapshot: FactorySnapshot): number | undefined {
  return snapshot.retryActivityRevision ?? snapshot.activityRevision;
}

function retryRevisionDetail(snapshot: FactorySnapshot): string {
  return [
    `ledger revision=${snapshot.revision}`,
    `activity revision=${snapshot.activityRevision ?? "none"}`,
    `retry activity revision=${snapshot.retryActivityRevision ?? "none"}`,
  ].join(", ");
}

function retryMadeProgress(before: FactorySnapshot, after: FactorySnapshot | null): boolean {
  return Boolean(
    after &&
    (after.status === "running" ||
      after.revision !== before.revision ||
      after.activityRevision !== before.activityRevision ||
      after.retryActivityRevision !== before.retryActivityRevision),
  );
}

async function waitForRetryDelay(delayMs: number): Promise<void> {
  if (delayMs <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

interface FactoryProviderRetryCounters {
  acceptedRetries: number;
  consecutiveStaleCollisions: number;
}

function assertRetryBeforeDeadline(
  label: string,
  deadline: number,
  nowMs: () => number,
  snapshot: FactorySnapshot,
): void {
  if (nowMs() >= deadline) {
    throw new Error(
      `${label}: Retry deadline elapsed before accept_plan (${retryRevisionDetail(snapshot)})`,
    );
  }
}

function observeIfRetryableTerminal(
  policy: FactoryProviderRetryPolicy,
  snapshot: FactorySnapshot,
): void {
  if (isRetryableProviderStall(snapshot)) policy.observeRetryableTerminal?.(snapshot);
}

async function advanceFactoryProviderRetry(input: {
  client: FactoryPluginClient;
  factory: { cwd: string; workspaceId: string; factoryId: string };
  snapshot: FactorySnapshot;
  label: string;
  deadline: number;
  page?: Page;
  policy: FactoryProviderRetryPolicy;
  counters: FactoryProviderRetryCounters;
}): Promise<{
  snapshot: FactorySnapshot;
  terminal: boolean;
  counters: FactoryProviderRetryCounters;
}> {
  let snapshot = input.snapshot;
  let { acceptedRetries, consecutiveStaleCollisions } = input.counters;
  while (isRetryableProviderStall(snapshot)) {
    observeIfRetryableTerminal(input.policy, snapshot);
    assertRetryBeforeDeadline(input.label, input.deadline, input.policy.nowMs, snapshot);
    const expectedActivityRevision = retryActivityRevision(snapshot);
    if (expectedActivityRevision === undefined) {
      throw new Error(
        `${input.label}: Retry cannot send accept_plan without an activity revision (${retryRevisionDetail(snapshot)})`,
      );
    }
    const command = await invokeFactoryRpc(input.client, "factory.command", {
      ...input.factory,
      command: {
        id: `cmd_retry_${input.factory.factoryId}_${snapshot.revision}_${acceptedRetries + 1}`,
        expectedRevision: snapshot.revision,
        expectedActivityRevision,
        kind: "accept_plan",
      },
    });
    if (!command.ok) {
      const code = command.code ?? "unknown";
      if (code !== "stale_revision" && code !== "stale_activity") {
        throw new Error(
          `${input.label}: Retry failed code=${code} (${retryRevisionDetail(snapshot)}): ${command.message ?? "no diagnostic"}`,
        );
      }
      consecutiveStaleCollisions += 1;
      if (consecutiveStaleCollisions >= input.policy.maxStaleCollisions) {
        throw new Error(
          `${input.label}: Retry stopped after ${consecutiveStaleCollisions} consecutive stale collisions code=${code} (${retryRevisionDetail(snapshot)})`,
        );
      }
      await waitForRetryDelay(input.policy.refreshDelayMs);
      assertRetryBeforeDeadline(input.label, input.deadline, input.policy.nowMs, snapshot);
      snapshot = await snapshotFactory(input.client, input.factory);
      if (!isRetryableProviderStall(snapshot)) {
        consecutiveStaleCollisions = 0;
      }
      if (factoryReachedTerminal(snapshot) && !isRetryableProviderStall(snapshot)) {
        return {
          snapshot,
          terminal: true,
          counters: { acceptedRetries, consecutiveStaleCollisions },
        };
      }
      continue;
    }

    acceptedRetries += 1;
    consecutiveStaleCollisions = 0;
    console.log(
      `[e2e] Retry ${acceptedRetries} after ${snapshot.status}/${snapshot.pendingDecision?.id ?? "none"} revision=${snapshot.revision} activityRevision=${expectedActivityRevision} -> ${command.snapshot?.status ?? "none"}`,
    );
    const commandSnapshot = command.snapshot;
    const progressed =
      commandSnapshot && retryMadeProgress(snapshot, commandSnapshot)
        ? commandSnapshot
        : await waitForFactorySnapshot(
            input.client,
            input.factory,
            (next) => retryMadeProgress(snapshot, next),
            Math.min(
              input.policy.progressTimeoutMs,
              Math.max(input.deadline - input.policy.nowMs(), 0),
            ),
            `${input.label}: Retry ${acceptedRetries} did not make observable progress from ${retryRevisionDetail(snapshot)}`,
            input.page,
            input.policy.progressPollDelayMs,
          );
    observeIfRetryableTerminal(input.policy, progressed);
    return {
      snapshot: progressed,
      terminal: factoryReachedTerminal(progressed) && !isRetryableProviderStall(progressed),
      counters: { acceptedRetries, consecutiveStaleCollisions },
    };
  }
  return {
    snapshot,
    terminal: factoryReachedTerminal(snapshot) && !isRetryableProviderStall(snapshot),
    counters: { acceptedRetries, consecutiveStaleCollisions },
  };
}

export async function waitForVerifiedFactoryAfterQuotaWalk(
  client: FactoryPluginClient,
  input: { cwd: string; workspaceId: string; factoryId: string },
  timeoutMs: number,
  label: string,
  page?: Page,
  policyOverrides: Partial<FactoryProviderRetryPolicy> = {},
): Promise<FactorySnapshot> {
  const factory = factoryRpcRef(input);
  const policy = { ...DEFAULT_FACTORY_PROVIDER_RETRY_POLICY, ...policyOverrides };
  const deadline = policy.nowMs() + timeoutMs;
  let counters: FactoryProviderRetryCounters = {
    acceptedRetries: 0,
    consecutiveStaleCollisions: 0,
  };
  while (policy.nowMs() < deadline) {
    const remaining = Math.max(deadline - policy.nowMs(), 0);
    let snapshot = await waitForFactorySnapshot(
      client,
      factory,
      factoryReachedTerminal,
      remaining,
      counters.acceptedRetries === 0 ? label : `${label} after Retry ${counters.acceptedRetries}`,
      page,
    );
    observeIfRetryableTerminal(policy, snapshot);
    snapshot = await snapshotFactory(client, factory);
    if (!factoryReachedTerminal(snapshot)) {
      continue;
    }
    if (!isRetryableProviderStall(snapshot)) {
      return snapshot;
    }
    if (counters.acceptedRetries >= policy.maxAcceptedProviderRetries) {
      return snapshot;
    }
    const retry = await advanceFactoryProviderRetry({
      client,
      factory,
      snapshot,
      label,
      deadline,
      page,
      policy,
      counters,
    });
    counters = retry.counters;
    if (retry.terminal) {
      return retry.snapshot;
    }
  }
  throw new Error(`${label}: timed out after provider retries`);
}

export async function openFactoryFloor(page: Page): Promise<void> {
  const commandCenter = await openCommandCenter(page);
  await commandCenter.getByTestId("command-center-input").fill("Open Factory");
  await commandCenter.getByRole("button", { name: "Open Factory", exact: true }).click();
  await expect(commandCenter).not.toBeVisible();
  await expect(page.getByRole("tablist").getByText("Agent Squad", { exact: true })).toBeVisible();
}

export async function openWorkspaceFactoryFloor(page: Page, workspaceId: string): Promise<void> {
  await gotoAppShell(page);
  await waitForWorkspaceInSidebar(page, {
    serverId: getServerId(),
    workspaceId,
  });
  await switchWorkspaceViaSidebar({
    page,
    serverId: getServerId(),
    workspaceId,
  });
  await openFactoryFloor(page);
}

export async function ensureFactoryFloorPage(
  page: Page,
  context: BrowserContext,
  workspaceId: string,
): Promise<Page> {
  if (!page.isClosed()) {
    return page;
  }
  console.log("[e2e] Floor tab closed; opening a new page onto Factory");
  const next = await context.newPage();
  await openWorkspaceFactoryFloor(next, workspaceId);
  return next;
}

export async function expectVerifiedOpenCodeDelivery(
  snapshot: FactorySnapshot,
  repoPath: string,
): Promise<void> {
  expect({
    status: snapshot.status,
    error: snapshot.error,
    deliveryLabel: snapshot.deliveryLabel,
    makers: snapshot.watch.tasks
      .filter((task) => task.role === "implementation")
      .map((task) => ({ status: task.status, provider: task.provider })),
    checkers: snapshot.watch.tasks
      .filter((task) => task.role === "checking")
      .map((task) => ({ status: task.status, provider: task.provider })),
  }).toEqual({
    status: "verified",
    error: null,
    deliveryLabel: "verified",
    makers: [{ status: "completed", provider: expect.stringMatching(/^opencode\//) }],
    checkers: [{ status: "completed", provider: expect.stringMatching(/^claude\//) }],
  });
  expect(snapshot.watch.tasks.filter((task) => task.role === "implementation")).toHaveLength(1);
  for (const name of ["brief.md", "requirements.md", "plan.md", "verification.md", "handoff.md"]) {
    expect(
      (await exists(path.join(repoPath, "docs", name))) ||
        (await exists(path.join(repoPath, "openwiki", name))),
    ).toBe(true);
  }
  const serverPath = path.join(repoPath, await deliveredServerRel(repoPath));
  expect(await readFile(serverPath, "utf8")).toMatch(/createServer|\.listen\(/);
}

export function expectResolvedOpenCodeCodexEvidence(
  snapshot: FactorySnapshot,
  expected: OpenCodeCodexFactoryPair,
): void {
  expect(expected.opencode).toMatch(/^opencode\//);
  expect(expected.codex).toMatch(/^codex\//);
  expect(expected.opencode.split("/", 1)[0]).not.toBe(expected.codex.split("/", 1)[0]);
  expect({
    status: snapshot.status,
    error: snapshot.error,
    deliveryLabel: snapshot.deliveryLabel,
    makers: snapshot.watch.tasks
      .filter((task) => task.role === "implementation")
      .map((task) => ({ status: task.status, provider: task.provider })),
    checkers: snapshot.watch.tasks
      .filter((task) => task.role === "checking")
      .map((task) => ({ status: task.status, provider: task.provider })),
  }).toEqual({
    status: "verified",
    error: null,
    deliveryLabel: "verified",
    makers: [{ status: "completed", provider: expected.opencode }],
    checkers: [{ status: "completed", provider: expected.codex }],
  });
  const chains = snapshot.runReport?.chains ?? [];
  expect(chains.length).toBeGreaterThan(0);
  for (const chain of chains) {
    expect(chain).toMatchObject({
      makerProvider: expected.opencode,
      checkerProvider: expected.codex,
      bindingEvidence: "resolved",
      independence: "independent",
      verdict: "accept",
    });
  }
  for (const caught of snapshot.runReport?.catches ?? []) {
    expect(caught).toMatchObject({
      makerProvider: expected.opencode,
      checkerProvider: expected.codex,
      bindingEvidence: "resolved",
    });
  }
}

export async function expectVerifiedOpenCodeCodexDelivery(
  snapshot: FactorySnapshot,
  repoPath: string,
  expected: OpenCodeCodexFactoryPair,
): Promise<void> {
  expectResolvedOpenCodeCodexEvidence(snapshot, expected);
  for (const name of ["brief.md", "requirements.md", "plan.md", "verification.md", "handoff.md"]) {
    expect(
      (await exists(path.join(repoPath, "docs", name))) ||
        (await exists(path.join(repoPath, "openwiki", name))),
    ).toBe(true);
  }
  const serverPath = path.join(repoPath, await deliveredServerRel(repoPath));
  expect(await readFile(serverPath, "utf8")).toMatch(/createServer|\.listen\(/);
}

export const VISIBLE_FACTORY_DOC_FILES = [
  "brief.md",
  "requirements.md",
  "design.md",
  "plan.md",
  "test-cases.md",
  "verification.md",
  "handoff.md",
] as const;

export async function expectVisibleFactoryDocs(repoPath: string): Promise<void> {
  for (const name of VISIBLE_FACTORY_DOC_FILES) {
    expect(await exists(path.join(repoPath, "docs", name))).toBe(true);
  }
}

export function makerHostTurnRunning(snapshot: FactorySnapshot): boolean {
  const maker = taskByRole(snapshot, "implementation");
  return makerIsRunning(snapshot) && maker?.agentActivity === "running";
}

export function checkerHostTurnIdleAfterMaker(snapshot: FactorySnapshot): boolean {
  const checker = taskByRole(snapshot, "checking");
  return (
    makerCompletedBeforeChecker(snapshot) &&
    checker?.status === "started" &&
    (checker.agentActivity === "idle" ||
      checker.agentActivity === "finished" ||
      checker.agentActivity === "closed")
  );
}

export function makerIsRunning(snapshot: FactorySnapshot): boolean {
  const maker = taskByRole(snapshot, "implementation");
  return (
    snapshot.status === "running" &&
    (maker?.status === "started" || maker?.status === "running" || maker?.status === "starting") &&
    Boolean(maker?.provider?.startsWith("opencode/"))
  );
}

export function makerNeedsPermission(snapshot: FactorySnapshot): boolean {
  const maker = taskByRole(snapshot, "implementation");
  return (
    snapshot.status === "running" &&
    (maker?.status === "started" || maker?.status === "running") &&
    (maker?.agentActivity === "permission" || maker?.attentionReason === "permission") &&
    Boolean(maker?.agentId) &&
    Boolean(maker?.provider?.startsWith("opencode/"))
  );
}

export function secondHostedOpencode(
  liveProviders: Array<{ provider: string }>,
  current: string,
): string {
  const hosted = liveProviders
    .map((item) => item.provider)
    .filter((provider) => provider.startsWith("opencode/opencode/") && provider !== current)
    .sort(compareOpencodeHostedBindings);
  const fallback = liveProviders
    .map((item) => item.provider)
    .filter((provider) => provider.startsWith("opencode/") && provider !== current)
    .sort(compareOpencodeHostedBindings);
  const match = hosted[0] ?? fallback[0];
  if (!match) {
    throw new Error(`Need a second OpenCode model besides ${current} for pause-switch`);
  }
  if (match.startsWith("codex/")) {
    throw new Error("Live Factory proof must not use Codex as Maker or Checker");
  }
  return match;
}

function compareOpencodeHostedBindings(left: string, right: string): number {
  const rank = (binding: string) => {
    const rest = binding.slice(binding.indexOf("/") + 1);
    if (!rest.startsWith("opencode/")) {
      return 2;
    }
    const model = rest.slice("opencode/".length).toLowerCase();
    if (
      model.includes("claude") ||
      model.includes("sonnet") ||
      model.includes("opus") ||
      model.includes("haiku") ||
      model.includes("fable") ||
      model.includes("big-pickle") ||
      model.startsWith("gpt-") ||
      model.includes("/gpt-") ||
      model.includes("gemini")
    ) {
      return 1;
    }
    return 0;
  };
  return rank(left) - rank(right) || left.localeCompare(right);
}

export interface FactoryStationControl {
  stationId: string;
  generation: number;
  status: string;
  controlState: "pausing" | "paused" | null;
  provider: string;
}

export interface FactoryStationControlResult {
  ok: boolean;
  code?: string | null;
  message: string | null;
  snapshot: FactorySnapshot | null;
  controls: FactoryStationControl[];
  providerOptions: string[];
}

export async function stationControls(
  client: FactoryPluginClient,
  input: { cwd: string; workspaceId: string; factoryId: string },
): Promise<FactoryStationControlResult> {
  return (await client.invokePluginRpc(
    FACTORY_PLUGIN_ID,
    "factory.station.controls.get",
    input,
  )) as FactoryStationControlResult;
}

export async function stationControl(
  client: FactoryPluginClient,
  input: {
    cwd: string;
    workspaceId: string;
    factoryId: string;
    command: Record<string, unknown>;
  },
): Promise<FactoryStationControlResult> {
  return (await client.invokePluginRpc(
    FACTORY_PLUGIN_ID,
    "factory.station.control",
    input,
  )) as FactoryStationControlResult;
}

export function makerControl(result: FactoryStationControlResult): FactoryStationControl {
  const maker = result.controls.find((control) => control.stationId === "station_maker");
  if (!maker) {
    throw new Error(result.message ?? "Maker station controls were missing");
  }
  return maker;
}

export async function waitForMakerPaused(
  client: FactoryPluginClient,
  input: { cwd: string; workspaceId: string; factoryId: string },
  timeoutMs: number,
): Promise<FactoryStationControlResult> {
  const deadline = Date.now() + timeoutMs;
  let latest: FactoryStationControlResult | null = null;
  while (Date.now() < deadline) {
    latest = await stationControls(client, input);
    const maker = latest.controls.find((control) => control.stationId === "station_maker");
    if (latest.ok && maker?.controlState === "paused") {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(
    latest
      ? `Maker did not pause (ok=${String(latest.ok)} state=${
          latest.controls.find((control) => control.stationId === "station_maker")?.controlState ??
          "none"
        } ${latest.message ?? ""})`.trim()
      : "Maker did not pause",
  );
}
