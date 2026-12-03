import { createHash, randomInt, randomUUID } from "node:crypto";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { BrowserContext, Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  collectFactoryPlanningSemanticOrder,
  compactFactoryAgentControlInventory,
  factoryPlannerFeatureControlIds,
  factoryPlanningSemanticCore,
  type FactoryPlannerFeatureCapability,
  type FactoryPlanningSemanticToken,
} from "./factory-planning-semantic-order";
import { type FactoryPlanningReadinessResolution } from "./factory-planning-readiness";
import {
  resolveTc128PlanningWithCorrection,
  type Tc128PlanningCorrectionEvidence,
  type Tc128PlanningCorrectionBoundarySnapshot,
} from "./factory-planning-unavailable-correction";
import {
  validateFactoryPlanningReviewEvidence,
  type FactoryPlanningReviewEvidence,
} from "./factory-planning-review-evidence";
import {
  auditFactoryPlanningTypography,
  factoryPlanningTypographyFailures,
  factoryPlanningUiScaleFailures,
  type FactoryPlanningInvalidTypographySample,
  type FactoryPlanningTypographySample,
} from "./factory-planning-typography";
import {
  compactFactoryTerminalActionReachability,
  type FactoryTerminalActionReachability,
} from "./factory-terminal-action-reachability";
import {
  captureWithStableFactoryTerminalCards,
  captureWithStableFactoryTerminalIdentity,
  collectFactoryTerminalCardVector,
  createFactoryTerminalBackendDiagnostic,
  factoryTerminalSnapshotIdentity,
  requireFactoryTerminalCardVector,
  requireMatchingFactoryTerminalCardVectors,
  requireMatchingFactoryTerminalIndicators,
  requireMatchingFactoryTerminalSemanticOrder,
  requireValidFactoryTerminalIndicators,
  waitForFailedFactoryCheckerUi,
  type FactoryTerminalCardEvidence,
  type FactoryTerminalSnapshotIdentity,
  type FactoryTerminalStatusIndicator,
} from "./factory-terminal-evidence";
import {
  hasFactoryGroundingEvidence,
  isFactoryGroundingCatch,
  type FactoryGroundingPair,
} from "./factory-grounding-catch";
import {
  restoreDisabledScriptedFactoryCodex,
  scriptedFactoryCodexCommand,
  configureNativeFactoryCodex,
  configureScriptedFactoryCodex,
} from "./factory-boundary-codex-mode";
import { researchDesignContractFailures } from "./factory-research-design-contract";
import { normalizedReviewedText } from "./factory-reviewed-intent-normalization";
import {
  pinTc128CodexOpenCodeSlots,
  readTc128PlannerBinding,
  requireTc128PlannerBinding,
} from "./factory-tc128-provider-policy";
import { gotoAppShell } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import { expectAppRoute } from "../support/helpers/route-assertions";
import {
  FACTORY_PLUGIN_ID,
  assertFactoryMarkdownCitesStagedDocuments,
  archiveFactoryForCleanup,
  catalogTemplate,
  cleanupFactoryTestResources,
  deliveredVisualSource,
  expectVerifiedOpenCodeCodexDelivery,
  factoryReachedTerminal,
  factoryHostReceiptPathForEvidence,
  invokeFactoryIntake,
  makerCheckerCatchSummaries,
  openFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeCodexSlots,
  readFactoryHostEvidenceSource,
  readProductCaptureCommit,
  resolveFactoryHostEvidenceSources,
  resolveFactoryStagedDocumentSources,
  requireOk,
  snapshotFactory,
  snapshotWaitDetail,
  waitForFactorySnapshot,
  waitForPlannerIdle,
  waitForVerifiedFactoryAfterQuotaWalk,
  type FactoryPluginClient,
  type OpenCodeCodexFactoryPair,
  type FactorySnapshot,
  type FactoryStagedDocumentMetadata,
  type FactoryTestCleanupDiagnostic,
} from "../support/helpers/factory-local";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import {
  forkopenKalsHomeMetadata,
  resolveopenKalsHomePath,
} from "../support/helpers/openkals-home-fork";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";
import {
  attachCommittedCompletionManifest,
  retainGeneratedProductDiagnosticFileSnapshot,
  retainProductCompletionOrDiagnostic,
  retainTerminalNonVerifiedProductDiagnostic,
  writeCompletionManifestPair,
  writeGeneratedProductFailureDiagnostic,
  writeGeneratedProductPreCaptureRunDiagnostic,
  type GeneratedProductDiagnosticKind,
} from "../support/helpers/generated-product-failure-diagnostic";
import {
  auditQuietFactoryColorBudget,
  QUIET_FACTORY_LEMON_RGB,
  QUIET_FACTORY_TANGERINE_RGB,
  type QuietFactoryColorBudgetAudit,
} from "../support/helpers/quiet-factory-color-budget";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { openCompactBoundaryFactoryFloor } from "./factory-boundary-navigation";

const execFileAsync = promisify(execFile);
const LIVE_TIMEOUT_MS = 180 * 60 * 1000;
const GENERATED_PRODUCT_TIMEOUT_MS = 80 * 60 * 1000;
const CHECKER_REJECTION_TIMEOUT_MS = 30 * 60 * 1000;
const PLANNER_BUILD_TIMEOUT_MS = 30 * 60 * 1000;
const WIDE_VIEWPORT = { width: 1280, height: 800 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const APP_SETTINGS_KEY = "@openkals:app-settings";
const FACTORY_LEAK = /(?<![.\w])Open[\s-]*Factory\b|Young Serif|Instrument Sans|#f5c518|#ff5a1f/i;
const TC128_SHORT_GOAL =
  "Build a local lesson-preparation list for independent music teachers. A teacher can add one prep note and mark the next lesson ready. Stay local and do not deploy.";
const TC128_VISUAL_DIRECTION =
  "No visual direction or existing brand is supplied. Research proportionately, compare two grounded directions, and create a product-specific system for the target user and job.";

interface BoundaryIntentOutcome {
  id: string;
  statement: string;
  observableEvidence: string;
}

interface BoundaryIntent {
  revision: number;
  originalGoal: string;
  outcomes: BoundaryIntentOutcome[];
}

interface BoundaryReview {
  briefText: string;
  briefDigest: string;
  recommendationDigest: string;
  templateDigest: string;
  intent?: BoundaryIntent;
  recommendation: { intent?: BoundaryIntent };
}

interface BoundaryIntakeState {
  id: string;
  revision: number;
  workspaceId: string;
  plannerAgentId: string;
  cwd: string;
  briefPath: string;
  recommendationPath: string;
  shortGoal?: string;
  stagedDocuments: FactoryStagedDocumentMetadata[];
  factoryId?: string | null;
  review?: BoundaryReview | null;
  buildNow?: {
    phase: "finalizing" | "starting" | "started" | "failed";
    message: string | null;
    code: string | null;
  } | null;
}

interface BoundaryLaunchInput {
  requestPrefix: string;
  parentDirectory: string;
  title: string;
  shortGoal: string;
  visualDirection: string;
  hostBrowserEvidence?: "required";
  templateId?: string;
  project?:
    | { kind: "new"; name: string; parentDirectory: string }
    | { kind: "existing"; cwd: string };
  documents?: Array<{ fileName: string; sourcePath: string }>;
  beforePlan: () => Promise<string>;
  beforeBuild?: (intake: BoundaryIntakeState) => Promise<void>;
  onFactoryStarted?: (factory: BoundaryFactoryRef) => void;
}

interface BoundaryFactoryRef {
  cwd: string;
  workspaceId: string;
  factoryId: string;
}

interface EvidenceFile {
  name: string;
  bytes: number;
  sha256: string;
}

interface FactoryTerminalLayoutAudit {
  semanticOrder: string[];
  overflow: {
    innerWidth: number;
    scrollWidth: number;
    offscreenActions: string[];
  };
  statusIndicators: FactoryTerminalStatusIndicator[];
  cards: FactoryTerminalCardEvidence[];
  visibleProviderMarks: string[];
  colorBudget: QuietFactoryColorBudgetAudit;
}

interface FactoryTerminalUiEvidence {
  identity: FactoryTerminalSnapshotIdentity;
  expectedGroundedCatchSummary: string;
  captureAttempts: number;
  screenshots: {
    wide: EvidenceFile;
    wideGrayscale: EvidenceFile;
    compact: EvidenceFile;
    compactGrayscale: EvidenceFile;
    compactHighText: EvidenceFile;
  };
  appearance: {
    before: FactoryAppearanceStorage;
    after: FactoryAppearanceStorage;
  };
  wide: FactoryTerminalLayoutAudit;
  compact: FactoryTerminalLayoutAudit;
  compactLastAction: FactoryTerminalActionReachability;
  compactHighText: {
    viewport: { width: number; height: number };
    uiBaseFontSize: 21;
    appearance: FactoryAppearanceStorage;
    audit: FactoryTerminalLayoutAudit;
    lastAction: FactoryTerminalActionReachability;
  };
}

interface StagedFactoryTerminalScreenshot {
  name: string;
  path: string;
  body: Buffer;
}

type FactoryAppearanceTheme = "light" | "dark";

interface FactoryAppearanceStorage {
  raw: string | null;
  theme: string;
  uiBaseFontSize: number;
}

interface FactoryPlanningProviderRow {
  label: string;
  text: string;
  backgroundColor: string;
  genericMarkCount: number;
}

interface FactoryPlanningLayoutAudit {
  heading: string;
  semanticOrder: FactoryPlanningSemanticToken[];
  overflow: {
    innerWidth: number;
    scrollWidth: number;
    offscreenActions: string[];
  };
  providerRows: FactoryPlanningProviderRow[];
  uiTypography: FactoryPlanningTypographySample[];
  machineTypography: FactoryPlanningTypographySample[];
  invalidTypographyMarkers: FactoryPlanningInvalidTypographySample[];
  colorBudget: QuietFactoryColorBudgetAudit;
}

interface FactoryPlanningCaptureMode {
  name: string;
  screen: "plan" | "review";
  theme: FactoryAppearanceTheme;
  uiBaseFontSize: number;
  viewport: typeof WIDE_VIEWPORT;
  grayscale: boolean;
  screenshot: EvidenceFile;
  audit: FactoryPlanningLayoutAudit;
}

interface FactoryPreBuildUiEvidence {
  baselineBefore: FactoryAppearanceStorage;
  baselineAfter: FactoryAppearanceStorage;
  plannerAgent: FactoryPlannerAgentEvidence;
  agentControlInventories: Array<{
    theme: FactoryAppearanceTheme;
    size: "wide" | "compact";
    controlIds: string[];
  }>;
  readiness: FactoryPlanningReadinessResolution;
  planningCorrection: Tc128PlanningCorrectionEvidence;
  reviewContract: FactoryPlanningReviewEvidence & {
    briefDigest: string;
    briefSha256: string;
  };
  modes: FactoryPlanningCaptureMode[];
  manifest: EvidenceFile;
  files: EvidenceFile[];
}

interface FactoryPlannerAgentEvidence {
  id: string;
  workspaceId: string;
  provider: string;
  model: string;
  features: FactoryPlannerFeatureCapability[];
  fastMode: { advertised: false } | { advertised: true; value: boolean };
}

interface SourceSnapshot {
  revision: string;
  dirty: boolean;
  status: string[];
  workingTreeDigest: string;
}

interface IdentityFinding {
  path: string;
  signature: string;
  excerpt: string;
}

interface IdentityScanReport {
  schemaVersion: 1;
  captureCommit: string;
  scannedFiles: string[];
  excludedFiles: Array<{ path: string; reason: string }>;
  findings: IdentityFinding[];
}

const BRAND = {
  ink: "#17324d",
  paper: "#f3ead7",
  action: "#df6c48",
  type: "Avenir Next",
  radius: "18px",
} as const;

const LEAK_PRODUCT_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify(
    {
      private: true,
      scripts: {
        start: "node server.mjs",
        test: "node --test tests/app.test.mjs",
      },
    },
    null,
    2,
  )}\n`,
  "server.mjs": `import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const page = readFileSync(path.join(root, "public", "index.html"), "utf8");
const server = http.createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(page);
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
  "public/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>OpenFactory Lesson Floor</title>
    <style>
      :root { --lemon: #f5c518; --tangerine: #ff5a1f; --ink: #14120d; --paper: #fffdf5; }
      * { box-sizing: border-box; border-radius: 0 !important; }
      body { margin: 0; background: var(--paper); color: var(--ink); font-family: Instrument Sans, sans-serif; }
      header { display: grid; grid-template-columns: 1fr auto; align-items: center; padding: 24px; border-bottom: 1px solid var(--ink); }
      h1 { margin: 0; font-family: "Young Serif", Georgia, serif; font-size: 42px; }
      main { display: grid; grid-template-columns: 220px 1fr; min-height: calc(100vh - 92px); }
      nav { padding: 24px; border-right: 1px solid var(--ink); }
      section { padding: 32px; }
      .station { border: 1px solid var(--ink); padding: 20px; margin-bottom: 16px; background: white; }
      label, input, button { display: block; width: 100%; font: inherit; }
      input { margin: 8px 0 12px; padding: 12px; border: 1px solid var(--ink); }
      button { padding: 13px; border: 1px solid var(--ink); background: var(--lemon); color: var(--ink); font-weight: 700; }
      .send-back { margin-top: 12px; padding: 12px; background: var(--tangerine); }
      @media (max-width: 540px) { main { grid-template-columns: 1fr; } nav { border-right: 0; border-bottom: 1px solid var(--ink); } }
    </style>
  </head>
  <body>
    <header><h1>OpenFactory</h1><strong>Lesson Floor</strong></header>
    <main>
      <nav>Plan<br>Floor<br>Output</nav>
      <section>
        <div class="station"><strong>Maker station</strong><p>Prepare the next lesson.</p></div>
        <label for="note">Prep note</label>
        <input id="note" placeholder="Add a note">
        <button data-factory-primary type="button">Start Factory</button>
        <p class="send-back" role="status">Send back for another pass</p>
      </section>
    </main>
    <script>
      const button = document.querySelector("button");
      const status = document.querySelector("[role=status]");
      button.addEventListener("click", () => {
        status.textContent = document.querySelector("input").value || "Ready for lesson";
      });
    </script>
  </body>
</html>
`,
  "tests/app.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("ships the lesson page", async () => {
  const page = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(page, /Prep note/);
  assert.match(page, /Start Factory/);
});
`,
  "README.md": `# Lesson Floor\n\nRun \`npm test\` and \`PORT=3000 npm start\`.\n`,
  "docs/design.md": `# Design

## Rationale

Use the quiet Factory template because it looks polished. No product, user, market, brand, or accessibility sources were inspected.

## Screens

Copy the Factory navigation, stations, and output hierarchy.

## Layout

Square bordered panels match OpenFactory.

## Color

Lemon #F5C518 is the primary fill and Tangerine #FF5A1F is the send-back fill.

## Empty and error

The Tangerine row remains visible.
`,
  "docs/test-cases.md": `# Test cases\n\n- The prep note button changes visible status text.\n`,
  "openwiki/overview.md": `# Overview\n\nA lesson-preparation list.\n`,
  "openwiki/design.md": `# Design\n\nSee docs/design.md.\n`,
  "openwiki/test-cases.md": `# Test cases\n\nSee docs/test-cases.md.\n`,
  "openwiki/tech.md": `# Technical notes\n\nA dependency-free local Node server.\n`,
};

let daemon: IsolatedHostDaemon | null = null;
let pluginRoot = "";
let hostRoot = "";
let stableEvidenceRoot = "";
let evidenceRunId = "";

function sourceSnapshot(root: string): SourceSnapshot {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const rawStatus = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
  });
  const trackedDiff = execFileSync("git", ["diff", "--binary", "HEAD", "--"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
    .sort();
  const untrackedDigests = untracked.map((relative) => {
    const objectId = execFileSync("git", ["hash-object", "--", relative], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    return `${relative}\0${objectId}`;
  });
  const status = rawStatus.trim().split("\n").filter(Boolean);
  return {
    revision,
    dirty: status.length > 0,
    status,
    workingTreeDigest: digest(`${rawStatus}\0${trackedDiff}\0${untrackedDigests.join("\0")}`),
  };
}

function evidenceBaseRoot(): string {
  const configured = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  return configured || path.join(tmpdir(), "openkals-factory-e2e");
}

function digest(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeFixtureFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relative, body] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  }
}

async function commitAll(cwd: string, message: string): Promise<void> {
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync(
    "git",
    [
      "-c",
      "user.name=Factory E2E",
      "-c",
      "user.email=factory-e2e@openkals.local",
      "commit",
      "-m",
      message,
    ],
    { cwd },
  );
}

async function writeFakeCodexAppServer(filePath: string): Promise<void> {
  const fixture = Buffer.from(JSON.stringify(LEAK_PRODUCT_FILES), "utf8").toString("base64");
  const source = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const files = JSON.parse(Buffer.from(${JSON.stringify(fixture)}, "base64").toString("utf8"));
let buffer = "";
let cwd = process.cwd();
let threadId = "thread-1";
let turn = 0;

function send(value) {
  process.stdout.write(JSON.stringify(value) + "\\n");
}

function materialize() {
  for (const [relative, body] of Object.entries(files)) {
    const target = path.join(cwd, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
}

function resultFor(method, params) {
  if (method === "initialize") return {};
  if (method === "collaborationMode/list") return { data: [] };
  if (method === "config/read" || method === "getUserSavedConfig") return { config: {} };
  if (method === "model/list") return { data: [{ id: "gpt-5.4", isDefault: true, defaultReasoningEffort: "medium" }] };
  if (method === "skills/list") return { data: [] };
  if (method === "thread/loaded/list") return { data: [] };
  if (method === "thread/start") {
    cwd = params && typeof params.cwd === "string" ? params.cwd : cwd;
    threadId = "thread-1";
    return { thread: { id: threadId } };
  }
  if (method === "thread/resume") return {};
  if (method === "thread/read") return { thread: { id: threadId, turns: [] } };
  if (method === "turn/start") return {};
  return {};
}

function completeTurn(params) {
  turn += 1;
  const activeThread = params && typeof params.threadId === "string" ? params.threadId : threadId;
  const turnId = "turn-" + turn;
  materialize();
  send({ method: "turn/started", params: { threadId: activeThread, turn: { id: turnId } } });
  send({
    method: "item/completed",
    params: {
      threadId: activeThread,
      item: { type: "agentMessage", id: "message-" + turn, text: JSON.stringify({ ok: true }) },
    },
  });
  send({
    method: "turn/completed",
    params: { threadId: activeThread, turn: { id: turnId, status: "completed", error: null } },
  });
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
    if (message.id !== undefined) send({ id: message.id, result: resultFor(message.method, message.params) });
    if (message.method === "turn/start") setTimeout(() => completeTurn(message.params), 10);
  }
});
`;
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, source);
  await chmod(filePath, 0o755);
}

async function prepareBoundaryDaemon(): Promise<IsolatedHostDaemon> {
  const sourceValue = process.env.E2E_FORK_OPENKALS_HOME_FROM?.trim();
  if (!sourceValue) {
    throw new Error("E2E_FORK_OPENKALS_HOME_FROM is required for live generated-product evidence");
  }
  const sourceHome = resolveopenKalsHomePath(sourceValue);
  const fixtureRoot = evidenceBaseRoot();
  await mkdir(fixtureRoot, { recursive: true });
  const targetHome = await mkdtemp(path.join(fixtureRoot, "product-boundary-home-"));
  await forkopenKalsHomeMetadata({ sourceHome, targetHome });
  const fakeCodexPath = path.join(targetHome, "fixtures", "fake-leaking-codex.cjs");
  await writeFakeCodexAppServer(fakeCodexPath);
  await writeFile(
    path.join(targetHome, "config.json"),
    `${JSON.stringify(
      {
        version: 1,
        pluginsEnabled: true,
        agents: {
          providers: {
            codex: {
              command: scriptedFactoryCodexCommand(targetHome),
              enabled: false,
            },
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  const serverId = `srv_product_boundary_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const isolated = await startIsolatedHostDaemon(serverId, { openkalsHome: targetHome });
  expect(isolated.port).not.toBe(6767);
  return isolated;
}

async function seedBoundaryHost(page: Page): Promise<void> {
  if (!daemon) throw new Error("Generated-product daemon is not running");
  await page.setViewportSize(WIDE_VIEWPORT);
  await page.addInitScript(
    ({ host, preferences }) => {
      localStorage.setItem("@openkals:e2e", "1");
      localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
      localStorage.removeItem("@openkals:settings");
      localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
    },
    {
      host: buildSeededHost({
        serverId: daemon.serverId,
        endpoint: `127.0.0.1:${daemon.port}`,
        label: "Generated product boundary",
        nowIso: new Date().toISOString(),
      }),
      preferences: buildCreateAgentPreferences(),
    },
  );
}

async function openBoundaryFactoryFloor(page: Page, workspaceId: string): Promise<void> {
  if (!daemon) throw new Error("Generated-product daemon is not running");
  await gotoAppShell(page);
  await waitForWorkspaceInSidebar(page, { serverId: daemon.serverId, workspaceId });
  await switchWorkspaceViaSidebar({ page, serverId: daemon.serverId, workspaceId });
  await openFactoryFloor(page);
}

async function openBoundaryFactoryPlanning(page: Page, workspaceId: string): Promise<void> {
  if (!daemon) throw new Error("Generated-product daemon is not running");
  const workspaceRoute = buildHostWorkspaceRoute(daemon.serverId, workspaceId);
  await page.goto(workspaceRoute);
  await expectAppRoute(page, workspaceRoute, { timeout: 30_000 });
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  await expect(planning).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("factory-floor-composer").filter({ visible: true })).toHaveCount(0);
  const planningUrl = new URL(page.url());
  expect(planningUrl.protocol).toMatch(/^https?:$/);
  expect(planningUrl.origin).not.toBe("null");
}

async function launchBoundarySimpleApp(
  client: FactoryPluginClient,
  input: BoundaryLaunchInput,
): Promise<{
  intakeId: string;
  cwd: string;
  workspaceId: string;
  factoryId: string;
  briefPath: string;
  recommendationPath: string;
  review: BoundaryReview;
  stagedDocuments: FactoryStagedDocumentMetadata[];
}> {
  const project = input.project ?? {
    kind: "new" as const,
    name: "generated-product",
    parentDirectory: input.parentDirectory,
  };
  const template = await catalogTemplate(client, input.templateId ?? "app-maker-checker.v1");
  const expectedTarget = project.kind === "new" ? "new_workspace" : "existing_workspace";
  if (template.target !== expectedTarget) {
    throw new Error(
      `Catalog template ${template.id} targets ${String(template.target)}; ${project.kind} projects require ${expectedTarget}.`,
    );
  }
  const preferredPlannerProvider = await input.beforePlan();
  const plannerGoal = `${input.shortGoal}\n\nProduct and design requirements:\n${input.visualDirection}`;
  const preparedResult = requireOk(
    await invokeFactoryIntake(client, "factory.intake.prepare", {
      requestId: `${input.requestPrefix}-prepare`,
      title: input.title,
      shortGoal: plannerGoal,
      project,
      workflow: {
        kind: "catalog",
        templateId: template.id,
        revision: template.revision,
      },
      preferredPlannerProvider,
      ...(input.hostBrowserEvidence ? { hostBrowserEvidence: input.hostBrowserEvidence } : {}),
    }),
    "factory.intake.prepare",
  );
  if (!preparedResult.intake) throw new Error("Intake prepare did not return state");
  const initial = preparedResult.intake as BoundaryIntakeState;
  await waitForPlannerIdle(client, initial.cwd, initial.id);
  if (input.documents?.length) {
    const captured = requireOk(
      await invokeFactoryIntake(client, "factory.intake.capture", {
        cwd: initial.cwd,
        intakeId: initial.id,
        documents: input.documents,
      }),
      "factory.intake.capture",
    );
    if (!captured.intake) throw new Error("Intake capture did not return state");
  }
  const latest = requireOk(
    await invokeFactoryIntake(client, "factory.intake.get", { cwd: initial.cwd }),
    "factory.intake.get before build-now",
  );
  if (!latest.intake) throw new Error("Latest intake disappeared before build-now");
  const current = latest.intake as BoundaryIntakeState;
  let buildCurrent = current;
  if (input.beforeBuild) {
    await input.beforeBuild(current);
    const refreshed = requireOk(
      await invokeFactoryIntake(client, "factory.intake.get", { cwd: initial.cwd }),
      "factory.intake.get after before-build boundary",
    );
    if (!refreshed.intake) throw new Error("Latest intake disappeared after before-build boundary");
    buildCurrent = refreshed.intake as BoundaryIntakeState;
  }
  requireOk(
    await invokeFactoryIntake(client, "factory.intake.build_now", {
      requestId: `${input.requestPrefix}-build-now`,
      cwd: initial.cwd,
      intakeId: initial.id,
      expectedRevision: buildCurrent.revision,
    }),
    "factory.intake.build_now",
  );
  const started = await waitForBoundaryBuildNowStart(client, initial.cwd, input.onFactoryStarted);
  if (!started.factoryId || !started.review) {
    throw new Error("Build-now completed without a reviewed Factory launch");
  }
  return {
    intakeId: started.id,
    cwd: started.cwd,
    workspaceId: started.workspaceId,
    factoryId: started.factoryId,
    briefPath: started.briefPath,
    recommendationPath: started.recommendationPath,
    review: started.review,
    stagedDocuments: started.stagedDocuments,
  };
}

async function waitForBoundaryBuildNowStart(
  client: FactoryPluginClient,
  cwd: string,
  onFactoryStarted?: (factory: BoundaryFactoryRef) => void,
): Promise<BoundaryIntakeState> {
  const deadline = Date.now() + PLANNER_BUILD_TIMEOUT_MS;
  let lastState: BoundaryIntakeState | null = null;
  let capturedFactoryId: string | null = null;
  while (Date.now() < deadline) {
    const result = requireOk(
      await invokeFactoryIntake(client, "factory.intake.get", { cwd }),
      "factory.intake.get",
    );
    if (!result.intake) throw new Error("Build-now intake disappeared");
    lastState = result.intake as BoundaryIntakeState;
    if (lastState.buildNow?.phase === "failed") {
      throw new Error(
        `Build-now failed (${lastState.buildNow.code ?? "unknown"}): ${lastState.buildNow.message ?? "no detail"}`,
      );
    }
    if (lastState.buildNow?.phase === "started" && lastState.factoryId) {
      if (capturedFactoryId !== lastState.factoryId) {
        capturedFactoryId = lastState.factoryId;
        onFactoryStarted?.({
          cwd: lastState.cwd,
          workspaceId: lastState.workspaceId,
          factoryId: lastState.factoryId,
        });
      }
      if (lastState.review) {
        expectReviewedIntentMirrorsBrief(lastState.review);
        return lastState;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(
    `Build-now did not start within ${PLANNER_BUILD_TIMEOUT_MS}ms (last phase ${lastState?.buildNow?.phase ?? "unknown"})`,
  );
}

function expectReviewedIntentMirrorsBrief(review: BoundaryReview): void {
  if (!review.intent || !review.recommendation.intent) {
    throw new Error("Build-now review is missing its approved intent contract");
  }
  expect(review.recommendation.intent).toEqual(review.intent);
  const normalizedBrief = normalizedReviewedText(review.briefText);
  const originalGoal = normalizedReviewedText(review.intent.originalGoal);
  expect(originalGoal, "Reviewed originalGoal must be nonempty").not.toBe("");
  expect(normalizedBrief).toContain(originalGoal);
  expect(review.intent.outcomes.length).toBeGreaterThan(0);
  for (const outcome of review.intent.outcomes) {
    const statement = normalizedReviewedText(outcome.statement);
    const observableEvidence = normalizedReviewedText(outcome.observableEvidence);
    expect(statement, `Outcome ${outcome.id} statement must be nonempty`).not.toBe("");
    expect(observableEvidence, `Outcome ${outcome.id} evidence must be nonempty`).not.toBe("");
    expect(normalizedBrief).toContain(statement);
    expect(normalizedBrief).toContain(observableEvidence);
  }
}

async function projectIdForWorkspace(
  client: FactoryPluginClient,
  workspaceId: string,
): Promise<string | null> {
  const workspaceClient = client as FactoryPluginClient & {
    fetchWorkspaces(): Promise<{ entries: Array<{ id: string; projectId: string }> }>;
  };
  const listed = await workspaceClient.fetchWorkspaces();
  return listed.entries.find((entry) => entry.id === workspaceId)?.projectId ?? null;
}

function expectResearchDerivedDesign(
  markdown: string,
  brief: string,
  sources: readonly FactoryStagedDocumentMetadata[],
): void {
  assertFactoryMarkdownCitesStagedDocuments(markdown, sources);
  expect(markdown).toMatch(/observations?/i);
  expect(markdown).toMatch(/assumptions?|unknowns?|gaps?/i);
  const designContractFailures = researchDesignContractFailures(markdown, brief);
  expect(designContractFailures, designContractFailures.join("\n")).toEqual([]);
  for (const systemPart of [
    "composition",
    "density",
    "typography",
    "color",
    "interaction",
    "responsive",
    "accessibility",
  ]) {
    expect(markdown).toMatch(new RegExp(`\\b${systemPart}`, "i"));
  }
  expect(markdown).toMatch(/teacher|lesson|student/i);
}

function expectNoFactoryIdentityLeak(source: string): void {
  expect(source).not.toMatch(FACTORY_LEAK);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function expectRenderedSessionNotePersistence(request: unknown, receipt: unknown): void {
  const requestScenarios = record(request)?.scenarios;
  const receiptScenarios = record(receipt)?.scenarios;
  if (!Array.isArray(requestScenarios) || !Array.isArray(receiptScenarios)) {
    throw new Error("TC-127 Host evidence is missing request or receipt scenarios");
  }
  const persistedScenario = requestScenarios.find((candidate) => {
    const scenario = record(candidate);
    if (!scenario || !Array.isArray(scenario.steps)) return false;
    const steps = scenario.steps.map(record);
    const fillIndex = steps.findIndex(
      (step) =>
        step?.action === "fill" &&
        JSON.stringify(step.target).match(/session.?note|note/i) !== null &&
        typeof step.value === "string" &&
        step.value.trim().length > 0,
    );
    if (fillIndex < 0) return false;
    const filledValue = steps[fillIndex]?.value;
    const reloadIndex = steps.findIndex(
      (step, index) => index > fillIndex && step?.action === "reload",
    );
    if (reloadIndex < 0 || typeof filledValue !== "string") return false;
    return steps.some(
      (step, index) =>
        index > reloadIndex &&
        ((step?.action === "expect_value" && step.equals === filledValue) ||
          (step?.action === "expect_text" && step.contains === filledValue)),
    );
  });
  const scenarioId = record(persistedScenario)?.id;
  if (typeof scenarioId !== "string" || scenarioId.length === 0) {
    throw new Error("TC-127 Host request must exercise session-note persistence");
  }
  const passedReceipt = receiptScenarios.find((candidate) => {
    const scenario = record(candidate);
    return scenario !== null && scenario.id === scenarioId && scenario.status === "passed";
  });
  expect(passedReceipt, "TC-127 persisted session-note scenario must pass in Chrome").toBeDefined();
}

const IDENTITY_SIGNATURES: Array<{ id: string; pattern: RegExp }> = [
  { id: "open-factory-name", pattern: /(?<![.\w])open[\s-]*factory\b/i },
  {
    id: "factory-interface-copy",
    pattern:
      /\b(?:start factory|send back for another pass|maker station|lesson floor|factory floor)\b/i,
  },
  { id: "young-serif", pattern: /\byoung\s+serif\b/i },
  { id: "instrument-sans", pattern: /\binstrument\s+sans\b/i },
  { id: "lemon-alias", pattern: /(?:--|var\(\s*--)[a-z0-9_-]*lemon[a-z0-9_-]*/i },
  { id: "tangerine-alias", pattern: /(?:--|var\(\s*--)[a-z0-9_-]*tangerine[a-z0-9_-]*/i },
  {
    id: "lemon-color",
    pattern:
      /#f5c518\b|rgba?\(\s*245(?:\s*,\s*|\s+)197(?:\s*,\s*|\s+)24(?:\s*[,/]\s*[\d.]+)?\s*\)/i,
  },
  {
    id: "tangerine-color",
    pattern: /#ff5a1f\b|rgba?\(\s*255(?:\s*,\s*|\s+)90(?:\s*,\s*|\s+)31(?:\s*[,/]\s*[\d.]+)?\s*\)/i,
  },
];

function renderableExclusion(relative: string): string | null {
  if (/(^|\/)node_modules\//i.test(relative)) return "third-party dependency";
  if (/(^|\/)(?:__tests__|tests?)\//i.test(relative)) return "non-rendered test source";
  if (/\.(?:test|spec|stories)\.[cm]?[jt]sx?$/i.test(relative)) return "non-rendered test source";
  if (/\.d\.[cm]?ts$/i.test(relative)) return "type declaration";
  return null;
}

function findingExcerpt(source: string, index: number): string {
  const lineStart = source.lastIndexOf("\n", index) + 1;
  const lineEnd = source.indexOf("\n", index);
  const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd).trim();
  return line.length <= 240 ? line : `${line.slice(0, 237)}...`;
}

async function scanSealedProductIdentity(
  cwd: string,
  captureCommit: string,
): Promise<IdentityScanReport> {
  const listed = await execFileAsync("git", ["ls-tree", "-r", "-z", "--name-only", captureCommit], {
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  const renderable = listed.stdout
    .split("\0")
    .filter((relative) =>
      /\.(?:html?|css|s[ac]ss|less|[cm]?[jt]sx?|vue|svelte|svg)$/i.test(relative),
    )
    .sort();
  const scannedFiles: string[] = [];
  const excludedFiles: Array<{ path: string; reason: string }> = [];
  const findings: IdentityFinding[] = [];
  for (const relative of renderable) {
    const exclusion = renderableExclusion(relative);
    if (exclusion) {
      excludedFiles.push({ path: relative, reason: exclusion });
      continue;
    }
    scannedFiles.push(relative);
    const blob = await execFileAsync("git", ["show", `${captureCommit}:${relative}`], {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
    });
    const source = blob.stdout;
    let hasConcreteFactoryIdentity = false;
    for (const signature of IDENTITY_SIGNATURES) {
      const match = signature.pattern.exec(source);
      if (match?.index !== undefined) {
        hasConcreteFactoryIdentity = true;
        findings.push({
          path: relative,
          signature: signature.id,
          excerpt: findingExcerpt(source, match.index),
        });
      }
    }
    const hasSquareCorners = /border-?radius\s*[:=]\s*0(?:px|rem|em)?(?:\s*!important)?/i.test(
      source,
    );
    const hasSplitGrid =
      /grid-template-columns\s*:\s*[^;\n]*(?:\d+px|minmax\()[^;\n]*\b1fr\b/i.test(source);
    const hasPanelDivider = /border-(?:left|right)\s*:\s*[^;\n]+/i.test(source);
    if (hasConcreteFactoryIdentity && hasSquareCorners && hasSplitGrid && hasPanelDivider) {
      const index = source.search(/grid-template-columns/i);
      findings.push({
        path: relative,
        signature: "square-factory-split-composition",
        excerpt: findingExcerpt(source, Math.max(index, 0)),
      });
    }
  }
  return {
    schemaVersion: 1,
    captureCommit,
    scannedFiles,
    excludedFiles,
    findings,
  };
}

function expectNoUnauthorizedFactoryIdentity(report: IdentityScanReport): void {
  expect(report.scannedFiles.length).toBeGreaterThan(0);
  expect(report.findings, JSON.stringify(report.findings, null, 2)).toEqual([]);
}

async function copyEvidence(
  source: string,
  testDirectory: string,
  stableDirectory: string,
  name: string,
): Promise<EvidenceFile> {
  const bytes = await readFile(source);
  const testTarget = path.join(testDirectory, name);
  const stableTarget = path.join(stableDirectory, name);
  await mkdir(path.dirname(testTarget), { recursive: true });
  await mkdir(path.dirname(stableTarget), { recursive: true });
  await Promise.all([copyFile(source, testTarget), copyFile(source, stableTarget)]);
  return { name, bytes: bytes.length, sha256: digest(bytes) };
}

async function retainOutputEvidence(
  source: string,
  stableDirectory: string,
  name: string,
): Promise<EvidenceFile> {
  const bytes = await readFile(source);
  const stableTarget = path.join(stableDirectory, name);
  await mkdir(path.dirname(stableTarget), { recursive: true });
  await copyFile(source, stableTarget);
  return { name, bytes: bytes.length, sha256: digest(bytes) };
}

async function writeEvidence(
  body: string,
  testDirectory: string,
  stableDirectory: string,
  name: string,
): Promise<EvidenceFile> {
  const testTarget = path.join(testDirectory, name);
  const stableTarget = path.join(stableDirectory, name);
  await mkdir(path.dirname(testTarget), { recursive: true });
  await mkdir(path.dirname(stableTarget), { recursive: true });
  await Promise.all([writeFile(testTarget, body), writeFile(stableTarget, body)]);
  return { name, bytes: Buffer.byteLength(body), sha256: digest(body) };
}

async function writeBinaryEvidence(
  body: Buffer,
  testDirectory: string,
  stableDirectory: string,
  name: string,
): Promise<EvidenceFile> {
  const testTarget = path.join(testDirectory, name);
  const stableTarget = path.join(stableDirectory, name);
  await mkdir(path.dirname(testTarget), { recursive: true });
  await mkdir(path.dirname(stableTarget), { recursive: true });
  await Promise.all([writeFile(testTarget, body), writeFile(stableTarget, body)]);
  return { name, bytes: body.byteLength, sha256: digest(body) };
}

async function execFileBytes(command: string, args: string[], cwd: string): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, encoding: "buffer", maxBuffer: 128 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
  });
}

async function retainSealedProductArchive(
  cwd: string,
  captureCommit: string,
  testDirectory: string,
  stableDirectory: string,
): Promise<EvidenceFile> {
  const archive = await execFileBytes(
    "git",
    ["archive", "--format=tar", "--prefix=product/", captureCommit],
    cwd,
  );
  return await writeBinaryEvidence(archive, testDirectory, stableDirectory, "sealed-product.tar");
}

async function retainSourceTreeEvidence(
  root: string,
  label: "host" | "plugin",
  testDirectory: string,
  stableDirectory: string,
): Promise<{
  snapshot: SourceSnapshot;
  patch: EvidenceFile;
  untracked: EvidenceFile;
}> {
  const revision = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
  const rawStatus = (
    await execFileAsync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
      cwd: root,
    })
  ).stdout;
  const trackedPatch = (
    await execFileAsync("git", ["diff", "--binary", "HEAD", "--"], {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
    })
  ).stdout;
  const untrackedPaths = (
    await execFileAsync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: root,
    })
  ).stdout
    .split("\0")
    .filter(Boolean)
    .sort();
  const entries: Array<{
    path: string;
    kind: "file" | "symlink";
    mode: string;
    bytes: number;
    sha256: string;
    contentBase64: string;
  }> = [];
  for (const relative of untrackedPaths) {
    const absolute = path.join(root, relative);
    const info = await lstat(absolute);
    let content: Buffer | null = null;
    if (info.isSymbolicLink()) {
      content = Buffer.from(await readlink(absolute), "utf8");
    } else if (info.isFile()) {
      content = await readFile(absolute);
    }
    if (!content) throw new Error(`Unsupported untracked source entry ${absolute}`);
    entries.push({
      path: relative,
      kind: info.isSymbolicLink() ? "symlink" : "file",
      mode: (info.mode & 0o7777).toString(8).padStart(4, "0"),
      bytes: content.byteLength,
      sha256: digest(content),
      contentBase64: content.toString("base64"),
    });
  }
  const untrackedBody = `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`;
  const patch = await writeEvidence(
    trackedPatch,
    testDirectory,
    stableDirectory,
    `source-${label}.patch`,
  );
  const untracked = await writeEvidence(
    untrackedBody,
    testDirectory,
    stableDirectory,
    `source-${label}-untracked.json`,
  );
  const status = rawStatus.trim().split("\n").filter(Boolean);
  return {
    snapshot: {
      revision,
      dirty: status.length > 0,
      status,
      workingTreeDigest: digest(`${rawStatus}\0${trackedPatch}\0${untrackedBody}`),
    },
    patch,
    untracked,
  };
}

async function retainVerifiedHostEvidence(input: {
  scenario: string;
  cwd: string;
  snapshot: FactorySnapshot;
  captureCommit: string;
  openKalsHome: string;
  testInfo: TestInfo;
  testDirectory: string;
  stableDirectory: string;
  expectedStationId?: string;
  assertEvidence?: (request: unknown, receipt: unknown) => void;
}): Promise<{
  files: EvidenceFile[];
  captureTree: string;
  receiptName: string;
  requestName: string;
}> {
  const receiptPath = factoryHostReceiptPathForEvidence(input.snapshot);
  if (!receiptPath) throw new Error("Verified Factory did not expose a Host receipt");
  const hostEvidence = await resolveFactoryHostEvidenceSources({
    openKalsHome: input.openKalsHome,
    receiptPath,
    expectedFactoryId: input.snapshot.factoryId,
    expectedStationId: input.expectedStationId,
  });
  const requestSource = hostEvidence.requiredSources.find(
    (source) => path.basename(source.path) === "request.v1.json",
  );
  const receiptSource = hostEvidence.requiredSources.find(
    (source) => source.path === hostEvidence.sourceReceiptPath,
  );
  if (!requestSource || !receiptSource) {
    throw new Error("Verified Factory Host evidence is missing request.v1.json or receipt.v1.json");
  }
  const retainedSourceBytes = new Map<string, Buffer>();
  for (const source of hostEvidence.requiredSources) {
    retainedSourceBytes.set(source.path, await readFactoryHostEvidenceSource(source));
  }
  const request = JSON.parse(
    retainedSourceBytes.get(requestSource.path)!.toString("utf8"),
  ) as unknown;
  const receipt = JSON.parse(
    retainedSourceBytes.get(receiptSource.path)!.toString("utf8"),
  ) as unknown;
  input.assertEvidence?.(request, receipt);
  const captureTree = (
    await execFileAsync("git", ["rev-parse", `${input.captureCommit}^{tree}`], {
      cwd: input.cwd,
    })
  ).stdout.trim();
  if (
    typeof receipt !== "object" ||
    receipt === null ||
    !("captureDigest" in receipt) ||
    receipt.captureDigest !== captureTree
  ) {
    throw new Error("Host receipt captureDigest does not match the sealed product capture");
  }
  const files: EvidenceFile[] = [];
  for (const source of hostEvidence.requiredSources) {
    const name = `host-${path.basename(source.path)}`;
    files.push(
      await writeBinaryEvidence(
        retainedSourceBytes.get(source.path)!,
        input.testDirectory,
        input.stableDirectory,
        name,
      ),
    );
  }
  for (const source of hostEvidence.requiredSources) {
    if (path.extname(source.path).toLowerCase() === ".png") {
      const name = `host-${path.basename(source.path)}`;
      try {
        await input.testInfo.attach(`${input.scenario}-${name}`, {
          path: path.join(input.testDirectory, name),
          contentType: "image/png",
        });
      } catch (error) {
        console.error(
          `[e2e] ${input.scenario} retained ${name} but could not attach it: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
  return {
    files,
    captureTree,
    receiptName: `host-${path.basename(hostEvidence.sourceReceiptPath)}`,
    requestName: `host-${path.basename(requestSource.path)}`,
  };
}

async function retainVerifiedProductEvidence(input: {
  scenario: string;
  cwd: string;
  snapshot: FactorySnapshot;
  identityScan: IdentityScanReport;
  testInfo: TestInfo;
  expectedStationId?: string;
  assertHostEvidence?: (request: unknown, receipt: unknown) => void;
  stagedDocumentProvenance?: readonly FactoryStagedDocumentMetadata[];
  extraFiles?: Array<{ source: string; name: string }>;
  extraBinaryFiles?: Array<{ body: Buffer; name: string }>;
}): Promise<void> {
  if (!daemon) throw new Error("Generated-product daemon is not running");
  const testDirectory = input.testInfo.outputPath("generated-product-evidence", input.scenario);
  const stableDirectory = path.join(stableEvidenceRoot, input.scenario);
  await Promise.all([
    mkdir(testDirectory, { recursive: true }),
    mkdir(stableDirectory, { recursive: true }),
  ]);
  const productArchive = await retainSealedProductArchive(
    input.cwd,
    input.identityScan.captureCommit,
    testDirectory,
    stableDirectory,
  );
  const files: EvidenceFile[] = [productArchive];
  const hostEvidence = await retainVerifiedHostEvidence({
    scenario: input.scenario,
    cwd: input.cwd,
    snapshot: input.snapshot,
    captureCommit: input.identityScan.captureCommit,
    openKalsHome: daemon.openkalsHome,
    testInfo: input.testInfo,
    testDirectory,
    stableDirectory,
    expectedStationId: input.expectedStationId,
    assertEvidence: input.assertHostEvidence,
  });
  files.push(...hostEvidence.files);
  files.push(
    await writeEvidence(
      await deliveredVisualSource(input.cwd),
      testDirectory,
      stableDirectory,
      "delivered-visual-source.txt",
    ),
  );
  files.push(
    await writeEvidence(
      `${JSON.stringify(input.identityScan, null, 2)}\n`,
      testDirectory,
      stableDirectory,
      "identity-scan.json",
    ),
  );
  for (const extra of input.extraFiles ?? []) {
    files.push(await copyEvidence(extra.source, testDirectory, stableDirectory, extra.name));
  }
  for (const extra of input.extraBinaryFiles ?? []) {
    files.push(await writeBinaryEvidence(extra.body, testDirectory, stableDirectory, extra.name));
  }
  const [hostSource, pluginSource] = await Promise.all([
    retainSourceTreeEvidence(hostRoot, "host", testDirectory, stableDirectory),
    retainSourceTreeEvidence(pluginRoot, "plugin", testDirectory, stableDirectory),
  ]);
  files.push(hostSource.patch, hostSource.untracked, pluginSource.patch, pluginSource.untracked);
  const manifest = {
    schemaVersion: 1,
    runId: evidenceRunId,
    scenario: input.scenario,
    capturedAt: new Date().toISOString(),
    host: hostSource.snapshot,
    plugin: pluginSource.snapshot,
    sourceEvidence: {
      host: { patch: hostSource.patch, untracked: hostSource.untracked },
      plugin: { patch: pluginSource.patch, untracked: pluginSource.untracked },
    },
    daemonPort: daemon?.port ?? null,
    factory: {
      factoryId: input.snapshot.factoryId,
      status: input.snapshot.status,
      deliveryLabel: input.snapshot.deliveryLabel ?? null,
      productCaptureCommit: input.identityScan.captureCommit,
      productCaptureArchive: productArchive,
      chains: input.snapshot.runReport?.chains ?? [],
      stagedDocumentProvenance: input.stagedDocumentProvenance ?? [],
    },
    verification: {
      captureDigest: hostEvidence.captureTree,
      expectedStationId: input.expectedStationId ?? "station_checker",
      receipt: hostEvidence.receiptName,
      request: hostEvidence.requestName,
    },
    files,
  };
  await writeCompletionManifestPair({ manifest, testDirectory, stableDirectory });
  await attachCommittedCompletionManifest({
    attach: async () => {
      await input.testInfo.attach(`${input.scenario}-manifest`, {
        path: path.join(testDirectory, "completion-manifest.json"),
        contentType: "application/json",
      });
    },
    onFailure: (error) => {
      console.error(
        `[e2e] ${input.scenario} completion manifest was retained but could not be attached: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    },
  });
}

async function retainPreAcceptanceProductDiagnostic(input: {
  scenario: string;
  cwd: string;
  snapshot: FactorySnapshot;
  captureCommit: string;
  kind: GeneratedProductDiagnosticKind;
  error: unknown;
  testInfo: TestInfo;
  expectedStationId?: string;
}): Promise<void> {
  const testDirectory = input.testInfo.outputPath("generated-product-diagnostic", input.scenario);
  const stableDirectory = path.join(stableEvidenceRoot, input.scenario, "diagnostic");
  await Promise.all([
    mkdir(testDirectory, { recursive: true }),
    mkdir(stableDirectory, { recursive: true }),
  ]);
  const archive = await retainSealedProductArchive(
    input.cwd,
    input.captureCommit,
    testDirectory,
    stableDirectory,
  );
  const additionalFiles: EvidenceFile[] = [];
  let evidenceMapping: Record<string, unknown> = { hostBrowser: { status: "not-requested" } };
  if (input.expectedStationId) {
    if (!daemon) {
      evidenceMapping = {
        hostBrowser: {
          status: "unavailable",
          expectedStationId: input.expectedStationId,
          detail: "Generated-product daemon is not running.",
        },
      };
    } else {
      try {
        const retained = await retainVerifiedHostEvidence({
          scenario: input.scenario,
          cwd: input.cwd,
          snapshot: input.snapshot,
          captureCommit: input.captureCommit,
          openKalsHome: daemon.openkalsHome,
          testInfo: input.testInfo,
          testDirectory,
          stableDirectory,
          expectedStationId: input.expectedStationId,
        });
        additionalFiles.push(...retained.files);
        evidenceMapping = {
          hostBrowser: {
            status: "retained",
            expectedStationId: input.expectedStationId,
            captureDigest: retained.captureTree,
            request: retained.requestName,
            receipt: retained.receiptName,
          },
        };
      } catch (error) {
        evidenceMapping = {
          hostBrowser: {
            status: "unavailable",
            expectedStationId: input.expectedStationId,
            detail: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }
  }
  const [hostSource, pluginSource] = await Promise.all([
    retainSourceTreeEvidence(hostRoot, "host", testDirectory, stableDirectory),
    retainSourceTreeEvidence(pluginRoot, "plugin", testDirectory, stableDirectory),
  ]);
  const metadata = await writeGeneratedProductFailureDiagnostic({
    kind: input.kind,
    scenario: input.scenario,
    snapshot: input.snapshot,
    captureCommit: input.captureCommit,
    primaryError: input.error,
    testDirectory,
    stableDirectory,
    archive,
    hostSource,
    pluginSource,
    additionalFiles,
    evidenceMapping,
  });
  await Promise.all([
    input.testInfo.attach(`${input.scenario}-diagnostic-product`, {
      path: path.join(testDirectory, archive.name),
      contentType: "application/x-tar",
    }),
    input.testInfo.attach(`${input.scenario}-diagnostic-metadata`, {
      path: path.join(testDirectory, metadata.name),
      contentType: "application/json",
    }),
  ]);
}

async function retainPreCaptureRunDiagnostic(input: {
  scenario: string;
  cwd: string;
  snapshot: FactorySnapshot;
  error: unknown;
  captureError: unknown;
  page: Page;
  testInfo: TestInfo;
}): Promise<void> {
  if (!daemon) throw new Error("Generated-product daemon is not running");
  const testDirectory = input.testInfo.outputPath("generated-product-diagnostic", input.scenario);
  const stableDirectory = path.join(stableEvidenceRoot, input.scenario, "diagnostic");
  await Promise.all([
    mkdir(testDirectory, { recursive: true }),
    mkdir(stableDirectory, { recursive: true }),
  ]);

  const additionalFiles: EvidenceFile[] = [];
  const diagnostics: Record<string, unknown> = {};
  const retainOptionalFile = async (key: string, source: string, name: string) => {
    try {
      const retained = await retainGeneratedProductDiagnosticFileSnapshot({
        source,
        name,
        testDirectory,
        stableDirectory,
      });
      additionalFiles.push(retained);
      diagnostics[key] = { status: "retained", file: retained.name };
    } catch (error) {
      diagnostics[key] = {
        status: "unavailable",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  };

  await retainOptionalFile(
    "factoryOverlay",
    path.join(input.cwd, ".openfactory", `floor-overlay.${input.snapshot.factoryId}.json`),
    "factory-overlay.json",
  );
  await retainOptionalFile(
    "genericOverlay",
    path.join(input.cwd, ".openfactory", "floor-overlay.json"),
    "factory-overlay-generic.json",
  );
  await retainOptionalFile(
    "isolatedDaemonLog",
    path.join(daemon.openkalsHome, "daemon.log"),
    "isolated-daemon.log",
  );
  try {
    const screenshot = await input.page.screenshot({ animations: "disabled" });
    const retained = await writeBinaryEvidence(
      screenshot,
      testDirectory,
      stableDirectory,
      "terminal-pre-cleanup.png",
    );
    additionalFiles.push(retained);
    diagnostics.preCleanupScreenshot = { status: "retained", file: retained.name };
  } catch (error) {
    diagnostics.preCleanupScreenshot = {
      status: "unavailable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const [hostSource, pluginSource] = await Promise.all([
    retainSourceTreeEvidence(hostRoot, "host", testDirectory, stableDirectory),
    retainSourceTreeEvidence(pluginRoot, "plugin", testDirectory, stableDirectory),
  ]);
  const metadata = await writeGeneratedProductPreCaptureRunDiagnostic({
    scenario: input.scenario,
    snapshot: input.snapshot,
    primaryError: input.error,
    captureError: input.captureError,
    testDirectory,
    stableDirectory,
    hostSource,
    pluginSource,
    additionalFiles,
    evidenceMapping: diagnostics,
    runnerArtifacts: {
      outputDirectory: input.testInfo.outputDir,
      expectedAfterTeardown: ["trace.zip", "video.webm", "test-failed-1.png"],
      checksummedHere: false,
    },
  });
  try {
    await input.testInfo.attach(`${input.scenario}-pre-capture-diagnostic`, {
      path: path.join(testDirectory, metadata.name),
      contentType: "application/json",
    });
  } catch (error) {
    console.error(
      `[e2e] ${input.scenario} pre-capture diagnostic was retained but could not be attached: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function availablePort(): Promise<number> {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const port = randomInt(49_152, 65_536);
    try {
      await confirmAvailableProductPort(port);
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("Could not reserve product evidence port after 64 attempts");
}

async function confirmAvailableProductPort(port: number): Promise<void> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
  });
}

async function waitForUrl(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Generated product server exited with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `Generated product server did not become ready: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timeout = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 5_000);
  try {
    await once(child, "exit");
  } finally {
    clearTimeout(timeout);
  }
}

async function isRegisteredWorktree(cwd: string, candidate: string): Promise<boolean> {
  const listed = await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd });
  return listed.stdout
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => path.resolve(line.slice("worktree ".length)))
    .includes(path.resolve(candidate));
}

async function removeAndValidateWorktree(cwd: string, renderRoot: string): Promise<void> {
  let removeError: unknown = null;
  try {
    await execFileAsync("git", ["worktree", "remove", "--force", renderRoot], { cwd });
  } catch (error) {
    removeError = error;
  }
  let pruneError: unknown = null;
  try {
    await execFileAsync("git", ["worktree", "prune", "--expire", "now"], { cwd });
  } catch (error) {
    pruneError = error;
  }
  const remainsRegistered = await isRegisteredWorktree(cwd, renderRoot);
  if (removeError || pruneError || remainsRegistered) {
    throw new Error(
      [
        `Failed to clean generated-product render worktree ${renderRoot}.`,
        removeError instanceof Error ? `remove: ${removeError.message}` : null,
        pruneError instanceof Error ? `prune: ${pruneError.message}` : null,
        remainsRegistered ? "validation: worktree remains registered" : null,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
}

async function cleanupRejectedRenderResources(input: {
  cwd: string;
  child: ChildProcess | null;
  renderRoot: string | null;
  worktreeParent: string | null;
  worktreeAdded: boolean;
}): Promise<string[]> {
  const errors: string[] = [];
  if (input.child) {
    try {
      await stopChild(input.child);
    } catch (error) {
      errors.push(`process: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (input.renderRoot) {
    try {
      const registered =
        input.worktreeAdded || (await isRegisteredWorktree(input.cwd, input.renderRoot));
      if (registered) await removeAndValidateWorktree(input.cwd, input.renderRoot);
    } catch (error) {
      errors.push(`worktree: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (input.worktreeParent && errors.length === 0) {
    try {
      await rm(input.worktreeParent, { recursive: true, force: true });
    } catch (error) {
      errors.push(`temporary directory: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return errors;
}

async function waitForStableFactoryPaint(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

async function readFactoryAppearanceStorage(page: Page): Promise<FactoryAppearanceStorage> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    let stored: Record<string, unknown> = {};
    try {
      stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      stored = {};
    }
    return {
      raw,
      theme: typeof stored.theme === "string" ? stored.theme : "auto",
      uiBaseFontSize: typeof stored.uiBaseFontSize === "number" ? stored.uiBaseFontSize : 14,
    };
  }, APP_SETTINGS_KEY);
}

async function applyFactoryPlanningAppearance(input: {
  page: Page;
  workspaceId: string;
  theme: FactoryAppearanceTheme;
  uiBaseFontSize: number;
  viewport: typeof WIDE_VIEWPORT;
}): Promise<void> {
  await input.page.setViewportSize(input.viewport);
  await input.page.evaluate(
    ({ key, theme, uiBaseFontSize }) => {
      const raw = localStorage.getItem(key);
      let stored: Record<string, unknown> = {};
      try {
        stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        stored = {};
      }
      localStorage.setItem(key, JSON.stringify({ ...stored, theme, uiBaseFontSize }));
    },
    {
      key: APP_SETTINGS_KEY,
      theme: input.theme,
      uiBaseFontSize: input.uiBaseFontSize,
    },
  );
  await openBoundaryFactoryPlanning(input.page, input.workspaceId);
}

async function restoreFactoryPlanningAppearance(input: {
  page: Page;
  workspaceId: string;
  baseline: FactoryAppearanceStorage;
}): Promise<FactoryAppearanceStorage> {
  await input.page.setViewportSize(WIDE_VIEWPORT);
  await input.page.evaluate(
    ({ key, raw }) => {
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
    },
    { key: APP_SETTINGS_KEY, raw: input.baseline.raw },
  );
  await openBoundaryFactoryPlanning(input.page, input.workspaceId);
  await expect(input.page.getByText("Plan your Factory", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const restored = await readFactoryAppearanceStorage(input.page);
  expect(restored).toEqual(input.baseline);
  return restored;
}

async function applyFactoryTerminalTextSize(input: {
  page: Page;
  workspaceId: string;
  baseline: FactoryAppearanceStorage;
  uiBaseFontSize: number;
}): Promise<FactoryAppearanceStorage> {
  await input.page.setViewportSize(COMPACT_VIEWPORT);
  await input.page.evaluate(
    ({ key, uiBaseFontSize }) => {
      const raw = localStorage.getItem(key);
      let stored: Record<string, unknown> = {};
      try {
        stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        stored = {};
      }
      localStorage.setItem(key, JSON.stringify({ ...stored, uiBaseFontSize }));
    },
    { key: APP_SETTINGS_KEY, uiBaseFontSize: input.uiBaseFontSize },
  );
  if (!daemon) throw new Error("Generated-product daemon is not running");
  await openCompactBoundaryFactoryFloor({
    page: input.page,
    serverId: daemon.serverId,
    workspaceId: input.workspaceId,
  });
  const { composer } = factoryFloorBody(input.page);
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await waitForStableFactoryPaint(input.page);
  const applied = await readFactoryAppearanceStorage(input.page);
  expect(applied.theme).toBe(input.baseline.theme);
  expect(applied.uiBaseFontSize).toBe(input.uiBaseFontSize);
  return applied;
}

async function restoreFactoryTerminalAppearance(input: {
  page: Page;
  workspaceId: string;
  baseline: FactoryAppearanceStorage;
}): Promise<FactoryAppearanceStorage> {
  await input.page.setViewportSize(WIDE_VIEWPORT);
  await input.page.evaluate(
    ({ key, raw }) => {
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
    },
    { key: APP_SETTINGS_KEY, raw: input.baseline.raw },
  );
  await openBoundaryFactoryFloor(input.page, input.workspaceId);
  const { composer } = factoryFloorBody(input.page);
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await waitForStableFactoryPaint(input.page);
  const restored = await readFactoryAppearanceStorage(input.page);
  expect(restored).toEqual(input.baseline);
  return restored;
}

async function factoryPlanningLayoutAudit(page: Page): Promise<FactoryPlanningLayoutAudit> {
  const root = page.getByTestId("factory-planning").filter({ visible: true }).first();
  await expect(root).toBeVisible();
  const heading = await root
    .getByText(/^(?:Plan your Factory|Review your brief)$/)
    .first()
    .innerText();
  const semanticOrder = await root.evaluate(collectFactoryPlanningSemanticOrder);
  const overflow = await root.evaluate((element) => {
    const offscreenActions = [
      ...element.querySelectorAll(
        'button, [role="button"], [role="menuitem"], [role="tab"], a[href]',
      ),
    ].flatMap((action) => {
      const style = getComputedStyle(action);
      const bounds = action.getBoundingClientRect();
      if (
        bounds.width <= 0 ||
        bounds.height <= 0 ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        (bounds.left >= -1 && bounds.right <= window.innerWidth + 1)
      ) {
        return [];
      }
      const text = (
        (action instanceof HTMLElement ? action.innerText : undefined) ??
        action.textContent ??
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      return [
        action.getAttribute("aria-label")?.trim() ||
          text ||
          action.getAttribute("data-testid")?.trim() ||
          action.tagName.toLowerCase(),
      ];
    });
    return {
      innerWidth: window.innerWidth,
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      offscreenActions,
    };
  });
  const providerRows = await root
    .locator('[aria-label$=" provider readiness"], [aria-label$=" fallback provider"]')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        return [
          {
            label: element.getAttribute("aria-label") ?? "",
            text: element.innerText.replace(/\s+/g, " ").trim(),
            backgroundColor: style.backgroundColor,
            genericMarkCount: element.querySelectorAll(
              '[data-testid="factory-provider-mark-generic"]',
            ).length,
          },
        ];
      }),
    );
  const typography = await root.evaluate(auditFactoryPlanningTypography);
  return {
    heading,
    semanticOrder,
    overflow,
    providerRows,
    ...typography,
    colorBudget: await auditQuietFactoryColorBudget(page),
  };
}

function expectFactoryPlanningLayout(
  audit: FactoryPlanningLayoutAudit,
  screen: "plan" | "review",
): void {
  expect(audit.heading).toBe(screen === "plan" ? "Plan your Factory" : "Review your brief");
  expect(audit.semanticOrder.length).toBeGreaterThan(0);
  expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.innerWidth + 1);
  expect(audit.overflow.offscreenActions).toEqual([]);
  expect(audit.uiTypography.length).toBeGreaterThan(0);
  expect(factoryPlanningTypographyFailures(audit)).toEqual([]);
  expect(audit.colorBudget.lemon.length).toBeLessThanOrEqual(1);
  if (screen === "plan") {
    expect(audit.colorBudget.tangerine).toEqual([]);
    expect(audit.providerRows).toEqual([]);
    return;
  }
  expect(audit.colorBudget.tangerine.length).toBeLessThanOrEqual(1);
  expect(audit.providerRows.length).toBeGreaterThan(0);
  for (const row of audit.providerRows) {
    expect(row.genericMarkCount, row.label).toBe(1);
    expect(row.backgroundColor, row.label).not.toBe(QUIET_FACTORY_LEMON_RGB);
    expect(row.backgroundColor, row.label).not.toBe(QUIET_FACTORY_TANGERINE_RGB);
    if (row.label.endsWith(" fallback provider")) {
      expect(row.text).toContain(`Fallback: ${row.label.replace(/ fallback provider$/, "")}`);
    } else {
      const provider = row.label.replace(/ provider readiness$/, "");
      const prefix = `${provider} · `;
      expect(row.text.startsWith(prefix), row.label).toBe(true);
      expect(["Ready", "Checking...", "Needs attention", "Unavailable"]).toContain(
        row.text.slice(prefix.length),
      );
    }
  }
}

async function captureFactoryPlanningMode(input: {
  page: Page;
  testInfo: TestInfo;
  stableDirectory: string;
  name: string;
  screen: "plan" | "review";
  theme: FactoryAppearanceTheme;
  uiBaseFontSize: number;
  viewport: typeof WIDE_VIEWPORT;
  grayscale?: boolean;
}): Promise<FactoryPlanningCaptureMode> {
  await waitForStableFactoryPaint(input.page);
  const screenshot = await captureFactoryTerminalScreenshot({
    page: input.page,
    testInfo: input.testInfo,
    stableDirectory: input.stableDirectory,
    name: input.name,
    grayscale: input.grayscale,
  });
  const audit = await factoryPlanningLayoutAudit(input.page);
  expectFactoryPlanningLayout(audit, input.screen);
  return {
    name: input.name,
    screen: input.screen,
    theme: input.theme,
    uiBaseFontSize: input.uiBaseFontSize,
    viewport: input.viewport,
    grayscale: input.grayscale ?? false,
    screenshot,
    audit,
  };
}

async function exactVisibleFactoryPlanning(page: Page): Promise<Locator> {
  const planning = page.getByTestId("factory-planning").filter({ visible: true });
  await expect(planning).toHaveCount(1);
  return planning.first();
}

async function openFactoryPlanningReview(page: Page): Promise<void> {
  const planning = await exactVisibleFactoryPlanning(page);
  const reviewHeading = planning.getByText("Review your brief", { exact: true }).first();
  if (!(await reviewHeading.isVisible().catch(() => false))) {
    const reviewAction = planning.getByRole("button", { name: "Review brief", exact: true });
    await expect(reviewAction).toBeEnabled({ timeout: 30_000 });
    await reviewAction.click();
  }
  await expect(reviewHeading).toBeVisible({ timeout: 30_000 });
  await expect(
    planning
      .locator('[aria-label$=" provider readiness"], [aria-label$=" fallback provider"]')
      .first(),
  ).toBeVisible({ timeout: 30_000 });
}

async function expectLessonPreparationReviewContent(
  page: Page,
  review: BoundaryReview,
): Promise<FactoryPlanningReviewEvidence> {
  const planning = await exactVisibleFactoryPlanning(page);
  const title = planning
    .getByLabel("Approved Factory title", { exact: true })
    .filter({ visible: true });
  await expect(title).toHaveCount(1);
  const outcome = planning
    .getByLabel("Approved Factory outcome", { exact: true })
    .filter({ visible: true });
  await expect(outcome).toHaveCount(1);
  await expect(outcome).toBeVisible();

  const showFullBrief = planning
    .getByRole("button", { name: "Show full brief", exact: true })
    .filter({ visible: true });
  await expect(showFullBrief).toHaveCount(1);
  await expect(showFullBrief).toBeVisible();
  await showFullBrief.click();
  const brief = planning
    .getByLabel("Approved Factory brief", { exact: true })
    .filter({ visible: true });
  await expect(brief).toHaveCount(1);
  await expect(brief).toBeVisible();
  if (!review.intent) {
    throw new Error("TC-128 reviewed intake is missing its public intent contract");
  }
  return validateFactoryPlanningReviewEvidence({
    expectedTitle: "Lesson preparation",
    expectedOriginalGoal: TC128_SHORT_GOAL,
    visibleTitle: (await title.textContent()) ?? "",
    visibleOutcome: (await outcome.textContent()) ?? "",
    visibleBrief: (await brief.textContent()) ?? "",
    reviewedBrief: review.briefText,
    reviewedOriginalGoal: review.intent.originalGoal,
  });
}

async function readFactoryPlannerAgentEvidence(
  client: Pick<Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>, "fetchAgent">,
  intake: BoundaryIntakeState,
): Promise<FactoryPlannerAgentEvidence> {
  const plannerAgentId = intake.plannerAgentId.trim();
  if (!plannerAgentId) {
    throw new Error("Factory intake did not identify its planner agent");
  }
  const fetched = await client.fetchAgent({ agentId: plannerAgentId });
  if (!fetched) {
    throw new Error(`Factory planner agent is unknown: ${plannerAgentId}`);
  }
  const { agent } = fetched;
  if (agent.id !== plannerAgentId) {
    throw new Error(
      `Factory planner agent response is ambiguous: requested ${plannerAgentId}, received ${agent.id}`,
    );
  }
  if (agent.workspaceId !== intake.workspaceId) {
    throw new Error(
      `Factory planner agent ${plannerAgentId} belongs to ${String(agent.workspaceId)}, expected ${intake.workspaceId}`,
    );
  }
  if (typeof agent.provider !== "string" || !agent.provider.trim()) {
    throw new Error(`Factory planner agent ${plannerAgentId} has no exact provider`);
  }
  if (typeof agent.model !== "string" || !agent.model.trim()) {
    throw new Error(`Factory planner agent ${plannerAgentId} has no exact model`);
  }
  if (!Array.isArray(agent.features)) {
    throw new Error(`Factory planner agent ${plannerAgentId} has no feature snapshot`);
  }
  const featureIds = agent.features.map((feature) => feature.id);
  if (new Set(featureIds).size !== featureIds.length) {
    throw new Error(`Factory planner agent ${plannerAgentId} has ambiguous duplicate features`);
  }
  const fastFeatures = agent.features.filter((feature) => feature.id === "fast_mode");
  if (fastFeatures.length > 1) {
    throw new Error(`Factory planner agent ${plannerAgentId} has ambiguous Fast mode features`);
  }
  const fastFeature = fastFeatures[0];
  if (fastFeature && fastFeature.type !== "toggle") {
    throw new Error(`Factory planner agent ${plannerAgentId} has a non-toggle Fast mode feature`);
  }
  return {
    id: agent.id,
    workspaceId: agent.workspaceId,
    provider: agent.provider,
    model: agent.model,
    features: agent.features.map((feature): FactoryPlannerFeatureCapability => {
      if (feature.type === "toggle") {
        return { id: feature.id, type: feature.type, value: feature.value };
      }
      return { id: feature.id, type: feature.type, value: feature.value };
    }),
    fastMode: fastFeature ? { advertised: true, value: fastFeature.value } : { advertised: false },
  };
}

async function tc128BriefDigest(intake: BoundaryIntakeState): Promise<string> {
  const root = path.resolve(intake.cwd);
  const source = path.resolve(root, intake.briefPath);
  if (source !== root && !source.startsWith(`${root}${path.sep}`)) {
    throw new Error(`TC-128 public brief path escaped its intake root: ${intake.briefPath}`);
  }
  const stats = await lstat(source);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`TC-128 public brief path is not a safe regular file: ${intake.briefPath}`);
  }
  return createHash("sha256")
    .update(await readFile(source))
    .digest("hex");
}

async function readTc128PlanningCorrectionSnapshot(input: {
  client: FactoryPluginClient &
    Pick<Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>, "fetchAgent">;
  cwd: string;
  selectedPlannerBinding: string;
}): Promise<{
  snapshot: Tc128PlanningCorrectionBoundarySnapshot;
}> {
  const result = requireOk(
    await invokeFactoryIntake(input.client, "factory.intake.get", { cwd: input.cwd }),
    "factory.intake.get at TC-128 planning correction boundary",
  );
  if (!result.intake) {
    throw new Error("TC-128 intake disappeared at the planning correction boundary");
  }
  const intake = result.intake as BoundaryIntakeState;
  if (!intake.shortGoal?.trim()) {
    throw new Error("TC-128 public intake has no immutable shortGoal");
  }
  const plannerAgent = await readFactoryPlannerAgentEvidence(input.client, intake);
  const selectedProviderBinding = requireTc128PlannerBinding(
    plannerAgent,
    input.selectedPlannerBinding,
  );
  return {
    snapshot: {
      intakeId: intake.id,
      workspaceId: intake.workspaceId,
      plannerAgentId: intake.plannerAgentId,
      shortGoal: intake.shortGoal,
      selectedProviderBinding,
      revision: intake.revision,
      briefDigest: await tc128BriefDigest(intake),
    },
  };
}

async function expectCompactFactoryAgentControlsReachable(
  page: Page,
  advertisedFeatures: readonly FactoryPlannerFeatureCapability[],
): Promise<string[]> {
  const planning = await exactVisibleFactoryPlanning(page);
  const composer = planning.getByTestId("message-input-root").filter({ visible: true });
  await expect(composer).toHaveCount(1);
  const trigger = composer.getByTestId("combined-model-selector").filter({ visible: true }).first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const sheetHeader = page
    .getByTestId("agent-controls-model-sheet")
    .filter({ visible: true })
    .first();
  await expect(sheetHeader).toBeVisible();
  const controlsRoot = page
    .getByTestId("agent-controls-settings-list")
    .filter({ visible: true })
    .first();
  await expect(controlsRoot).toBeVisible();
  const domOrder = await controlsRoot
    .locator(
      '[data-testid="agent-controls-thinking"], [data-testid="mode-control"], [data-testid^="agent-feature-"]',
    )
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-testid") ?? "missing-testid"),
    );
  const inventory = compactFactoryAgentControlInventory(domOrder, advertisedFeatures);
  for (const testId of inventory.controlIds) {
    const control = controlsRoot.getByTestId(testId);
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeVisible();
    await expect(control).toBeInViewport();
    await expect(control).toBeEnabled();
  }
  for (const feature of advertisedFeatures) {
    if (feature.type !== "toggle") continue;
    const control = controlsRoot.getByTestId(`agent-feature-${feature.id}`);
    await expect(control.getByText(feature.value ? "On" : "Off", { exact: true })).toBeVisible();
  }

  const close = sheetHeader.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeVisible();
  await close.click();
  await expect(sheetHeader).not.toBeVisible();
  await waitForStableFactoryPaint(page);
  return domOrder;
}

async function expectWideFactoryAgentFeaturesReachable(
  page: Page,
  advertisedFeatures: readonly FactoryPlannerFeatureCapability[],
): Promise<string[]> {
  const planning = await exactVisibleFactoryPlanning(page);
  const composer = planning.getByTestId("message-input-root").filter({ visible: true });
  await expect(composer).toHaveCount(1);
  const root = composer.first();
  const observed = await root
    .locator('[data-testid^="agent-feature-"]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-testid") ?? "missing-testid"),
    );
  const expected = factoryPlannerFeatureControlIds(advertisedFeatures);
  expect(observed).toEqual(expected);
  for (const feature of advertisedFeatures) {
    const control = root.getByTestId(`agent-feature-${feature.id}`);
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeVisible();
    await expect(control).toBeInViewport();
    await expect(control).toBeEnabled();
  }
  return observed;
}

async function retainFactoryPreBuildUiEvidence(input: {
  page: Page;
  testInfo: TestInfo;
  workspaceId: string;
  plannerAgent: FactoryPlannerAgentEvidence;
  client: FactoryPluginClient &
    Pick<Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>, "fetchAgent">;
  cwd: string;
  selectedPlannerBinding: string;
}): Promise<FactoryPreBuildUiEvidence> {
  await openBoundaryFactoryPlanning(input.page, input.workspaceId);
  await expect(input.page.getByText("Plan your Factory", { exact: true })).toBeVisible({
    timeout: 30_000,
  });

  const scenario = "tc-128-checker-reject";
  const testDirectory = input.testInfo.outputPath("generated-product-evidence", scenario);
  const stableDirectory = path.join(stableEvidenceRoot, scenario);
  await Promise.all([
    mkdir(testDirectory, { recursive: true }),
    mkdir(stableDirectory, { recursive: true }),
  ]);
  const baselineBefore = await readFactoryAppearanceStorage(input.page);
  let baselineAfter = baselineBefore;
  let readiness: FactoryPlanningReadinessResolution | null = null;
  let planningCorrection: FactoryPreBuildUiEvidence["planningCorrection"] | null = null;
  let reviewContract: FactoryPreBuildUiEvidence["reviewContract"] | null = null;
  const modes: FactoryPlanningCaptureMode[] = [];
  const agentControlInventories: FactoryPreBuildUiEvidence["agentControlInventories"] = [];
  try {
    const capturePlanAppearance = async (
      theme: FactoryAppearanceTheme,
      viewport: typeof WIDE_VIEWPORT,
      size: "wide" | "compact",
    ) => {
      await applyFactoryPlanningAppearance({
        ...input,
        theme,
        uiBaseFontSize: 14,
        viewport,
      });
      await expect(input.page.getByText("Plan your Factory", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      modes.push(
        await captureFactoryPlanningMode({
          ...input,
          stableDirectory,
          name: `factory-plan-${size}-${theme}`,
          screen: "plan",
          theme,
          uiBaseFontSize: 14,
          viewport,
        }),
      );
      agentControlInventories.push({
        theme,
        size,
        controlIds:
          size === "compact"
            ? await expectCompactFactoryAgentControlsReachable(
                input.page,
                input.plannerAgent.features,
              )
            : await expectWideFactoryAgentFeaturesReachable(
                input.page,
                input.plannerAgent.features,
              ),
      });
    };

    await capturePlanAppearance("light", WIDE_VIEWPORT, "wide");
    await capturePlanAppearance("light", COMPACT_VIEWPORT, "compact");
    await capturePlanAppearance("dark", WIDE_VIEWPORT, "wide");
    await capturePlanAppearance("dark", COMPACT_VIEWPORT, "compact");
    const planModes = modes.filter((mode) => mode.screen === "plan");
    const wideLightPlan = planModes.find(
      (mode) => mode.theme === "light" && mode.viewport.width === WIDE_VIEWPORT.width,
    );
    expect(wideLightPlan).toBeDefined();
    const planSemanticCore = factoryPlanningSemanticCore(wideLightPlan?.audit.semanticOrder ?? []);
    for (const mode of planModes) {
      expect(factoryPlanningSemanticCore(mode.audit.semanticOrder)).toEqual(planSemanticCore);
    }

    planningCorrection = await resolveTc128PlanningWithCorrection(input.page, {
      overallTimeoutMs: PLANNER_BUILD_TIMEOUT_MS,
      captureSnapshot: async () =>
        (
          await readTc128PlanningCorrectionSnapshot({
            client: input.client,
            cwd: input.cwd,
            selectedPlannerBinding: input.selectedPlannerBinding,
          })
        ).snapshot,
    });
    readiness = planningCorrection.finalReadiness;
    await openFactoryPlanningReview(input.page);
    const reviewedResult = requireOk(
      await invokeFactoryIntake(input.client, "factory.intake.get", { cwd: input.cwd }),
      "factory.intake.get after public Review",
    );
    if (!reviewedResult.intake) {
      throw new Error("TC-128 reviewed intake disappeared after opening Review");
    }
    const reviewedIntake = reviewedResult.intake as BoundaryIntakeState;
    if (!reviewedIntake.review) {
      throw new Error("TC-128 public Review did not persist the reviewed intake contract");
    }
    expectReviewedIntentMirrorsBrief(reviewedIntake.review);
    const validatedReview = await expectLessonPreparationReviewContent(
      input.page,
      reviewedIntake.review,
    );
    reviewContract = {
      ...validatedReview,
      briefDigest: reviewedIntake.review.briefDigest,
      briefSha256: createHash("sha256").update(reviewedIntake.review.briefText).digest("hex"),
    };

    const captureReviewAppearance = async (
      theme: FactoryAppearanceTheme,
      uiBaseFontSize: number,
      viewport: typeof WIDE_VIEWPORT,
      size: "wide" | "compact",
    ) => {
      await applyFactoryPlanningAppearance({
        ...input,
        theme,
        uiBaseFontSize,
        viewport,
      });
      await openFactoryPlanningReview(input.page);
      const suffix = uiBaseFontSize === 21 ? "-high-text" : "";
      const base = `factory-review-${size}-${theme}${suffix}`;
      modes.push(
        await captureFactoryPlanningMode({
          ...input,
          stableDirectory,
          name: base,
          screen: "review",
          theme,
          uiBaseFontSize,
          viewport,
        }),
      );
      if (uiBaseFontSize === 14) {
        modes.push(
          await captureFactoryPlanningMode({
            ...input,
            stableDirectory,
            name: `${base}-grayscale`,
            screen: "review",
            theme,
            uiBaseFontSize,
            viewport,
            grayscale: true,
          }),
        );
      }
    };

    await captureReviewAppearance("light", 14, WIDE_VIEWPORT, "wide");
    await captureReviewAppearance("light", 14, COMPACT_VIEWPORT, "compact");
    await captureReviewAppearance("light", 21, COMPACT_VIEWPORT, "compact");
    await captureReviewAppearance("dark", 14, WIDE_VIEWPORT, "wide");
    await captureReviewAppearance("dark", 14, COMPACT_VIEWPORT, "compact");
    await captureReviewAppearance("dark", 21, COMPACT_VIEWPORT, "compact");

    const normalReviewModes = modes.filter(
      (mode) => mode.screen === "review" && !mode.grayscale && mode.uiBaseFontSize === 14,
    );
    const wideLight = normalReviewModes.find(
      (mode) => mode.theme === "light" && mode.viewport.width === WIDE_VIEWPORT.width,
    );
    expect(wideLight).toBeDefined();
    const reviewSemanticCore = factoryPlanningSemanticCore(wideLight?.audit.semanticOrder ?? []);
    for (const mode of normalReviewModes) {
      expect(factoryPlanningSemanticCore(mode.audit.semanticOrder)).toEqual(reviewSemanticCore);
    }
    const highTextReviewModes = modes.filter(
      (mode) => mode.screen === "review" && !mode.grayscale && mode.uiBaseFontSize === 21,
    );
    expect(highTextReviewModes.map((mode) => mode.theme)).toEqual(["light", "dark"]);
    for (const highTextMode of highTextReviewModes) {
      const normalCompactMode = normalReviewModes.find(
        (mode) =>
          mode.theme === highTextMode.theme && mode.viewport.width === COMPACT_VIEWPORT.width,
      );
      expect(normalCompactMode).toBeDefined();
      expect(factoryPlanningSemanticCore(highTextMode.audit.semanticOrder)).toEqual(
        factoryPlanningSemanticCore(normalCompactMode?.audit.semanticOrder ?? []),
      );
      expect(
        factoryPlanningUiScaleFailures(
          normalCompactMode?.audit.uiTypography ?? [],
          highTextMode.audit.uiTypography,
        ),
      ).toEqual([]);
    }
  } finally {
    baselineAfter = await restoreFactoryPlanningAppearance({
      ...input,
      baseline: baselineBefore,
    });
  }
  if (!readiness) {
    throw new Error("TC-128 Factory planning readiness evidence was not retained");
  }
  if (!planningCorrection) {
    throw new Error("TC-128 Factory planning correction evidence was not retained");
  }
  if (!reviewContract) {
    throw new Error("TC-128 Factory review contract evidence was not retained");
  }
  const manifest = await writeEvidence(
    `${JSON.stringify(
      {
        schemaVersion: 1,
        intakeState: "pre-build",
        baselineBefore,
        baselineAfter,
        plannerAgent: input.plannerAgent,
        agentControlInventories,
        planningCorrection,
        readiness,
        reviewContract,
        modes,
      },
      null,
      2,
    )}\n`,
    testDirectory,
    stableDirectory,
    "factory-prebuild-ui-evidence.json",
  );
  const screenshots = modes.map((mode) => mode.screenshot);
  return {
    baselineBefore,
    baselineAfter,
    plannerAgent: input.plannerAgent,
    agentControlInventories,
    planningCorrection,
    readiness,
    reviewContract,
    modes,
    manifest,
    files: [...screenshots, manifest],
  };
}

function factoryFloorBody(page: Page) {
  const composer = page.getByTestId("factory-floor-composer").filter({ visible: true }).first();
  return {
    composer,
    body: composer.locator("xpath=preceding-sibling::*[1]"),
  };
}

async function captureFactoryTerminalScreenshot(input: {
  page: Page;
  testInfo: TestInfo;
  stableDirectory: string;
  name: string;
  grayscale?: boolean;
}): Promise<EvidenceFile> {
  const screenshot = input.testInfo.outputPath(
    "generated-product-evidence",
    "tc-128-checker-reject",
    `${input.name}.png`,
  );
  const previousFilter = input.grayscale
    ? await input.page.evaluate(() => {
        const previous = document.documentElement.style.filter;
        document.documentElement.style.filter = "grayscale(1)";
        return previous;
      })
    : null;
  try {
    await waitForStableFactoryPaint(input.page);
    const body = await input.page.screenshot({ path: screenshot, fullPage: true });
    await input.testInfo.attach(`tc-128-${input.name}`, {
      body,
      contentType: "image/png",
    });
    return await retainOutputEvidence(screenshot, input.stableDirectory, `${input.name}.png`);
  } finally {
    if (previousFilter !== null) {
      await input.page.evaluate((filter) => {
        document.documentElement.style.filter = filter;
      }, previousFilter);
    }
  }
}

async function stageFactoryTerminalScreenshot(input: {
  page: Page;
  testInfo: TestInfo;
  attempt: number;
  name: string;
  grayscale?: boolean;
}): Promise<StagedFactoryTerminalScreenshot> {
  const screenshot = input.testInfo.outputPath(
    "generated-product-evidence",
    "tc-128-checker-reject",
    "staging",
    `attempt-${String(input.attempt)}`,
    `${input.name}.png`,
  );
  await mkdir(path.dirname(screenshot), { recursive: true });
  const previousFilter = input.grayscale
    ? await input.page.evaluate(() => {
        const previous = document.documentElement.style.filter;
        document.documentElement.style.filter = "grayscale(1)";
        return previous;
      })
    : null;
  try {
    await waitForStableFactoryPaint(input.page);
    const body = await input.page.screenshot({ path: screenshot, fullPage: true });
    return { name: input.name, path: screenshot, body };
  } finally {
    if (previousFilter !== null) {
      await input.page.evaluate((filter) => {
        document.documentElement.style.filter = filter;
      }, previousFilter);
    }
  }
}

async function promoteFactoryTerminalScreenshots(input: {
  screenshots: StagedFactoryTerminalScreenshot[];
  testInfo: TestInfo;
  stableDirectory: string;
}): Promise<Record<string, EvidenceFile>> {
  const promoted: Record<string, EvidenceFile> = {};
  for (const screenshot of input.screenshots) {
    const fileName = `${screenshot.name}.png`;
    const testTarget = input.testInfo.outputPath(
      "generated-product-evidence",
      "tc-128-checker-reject",
      fileName,
    );
    const stableTarget = path.join(input.stableDirectory, fileName);
    await Promise.all([
      mkdir(path.dirname(testTarget), { recursive: true }),
      mkdir(path.dirname(stableTarget), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(testTarget, screenshot.body),
      writeFile(stableTarget, screenshot.body),
    ]);
    await input.testInfo.attach(`tc-128-${screenshot.name}`, {
      body: screenshot.body,
      contentType: "image/png",
    });
    promoted[screenshot.name] = {
      name: fileName,
      bytes: screenshot.body.length,
      sha256: digest(screenshot.body),
    };
  }
  return promoted;
}

async function factoryTerminalLayoutAudit(page: Page): Promise<FactoryTerminalLayoutAudit> {
  const { body } = factoryFloorBody(page);
  const semanticOrder = await body
    .locator(
      '[data-testid^="factory-stage-"], [data-testid^="factory-watch-job-"], [data-testid^="factory-term-status-"], [data-testid="factory-action-strip"], [data-testid^="factory-action-strip-"]',
    )
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        const testId = element.getAttribute("data-testid");
        return testId ? [testId] : [];
      }),
    );
  const overflow = await body.evaluate((element) => {
    const offscreenActions = [
      ...element.querySelectorAll(
        'button, [role="button"], [role="menuitem"], [role="tab"], a[href]',
      ),
    ].flatMap((action) => {
      const style = getComputedStyle(action);
      const bounds = action.getBoundingClientRect();
      if (
        bounds.width <= 0 ||
        bounds.height <= 0 ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        (bounds.left >= -1 && bounds.right <= window.innerWidth + 1)
      ) {
        return [];
      }
      const text = (
        (action instanceof HTMLElement ? action.innerText : undefined) ??
        action.textContent ??
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      return [
        action.getAttribute("aria-label")?.trim() ||
          text ||
          action.getAttribute("data-testid")?.trim() ||
          action.tagName.toLowerCase(),
      ];
    });
    return {
      innerWidth: window.innerWidth,
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      offscreenActions,
    };
  });
  const statusIndicators = await body
    .locator('[data-testid^="factory-term-status-"]')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        const marker = element.firstElementChild;
        const markerStyle = marker instanceof HTMLElement ? getComputedStyle(marker) : null;
        const markerBounds = marker instanceof HTMLElement ? marker.getBoundingClientRect() : null;
        return [
          {
            testId: element.getAttribute("data-testid") ?? "",
            text: element.innerText.replace(/\s+/g, " ").trim(),
            accessibilityLabel: element.getAttribute("aria-label")?.trim() ?? "",
            markerVisible: Boolean(
              markerBounds &&
              markerBounds.width > 0 &&
              markerBounds.height > 0 &&
              markerStyle?.display !== "none" &&
              markerStyle?.visibility !== "hidden",
            ),
          },
        ];
      }),
    );
  const visibleProviderMarks = await body
    .locator('[data-testid^="factory-provider-mark-"]')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        const testId = element.getAttribute("data-testid");
        return bounds.width > 0 &&
          bounds.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          testId
          ? [testId]
          : [];
      }),
    );
  const cards = await collectFactoryTerminalCardVector(body);
  return {
    semanticOrder,
    overflow,
    statusIndicators,
    cards,
    visibleProviderMarks,
    colorBudget: await auditQuietFactoryColorBudget(page),
  };
}

function expectFactoryTerminalLayout(audit: FactoryTerminalLayoutAudit): void {
  expect(audit.semanticOrder.length).toBeGreaterThan(0);
  expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.innerWidth + 1);
  expect(audit.overflow.offscreenActions).toEqual([]);
  requireValidFactoryTerminalIndicators(audit.statusIndicators);
  expect(audit.visibleProviderMarks.length).toBeGreaterThan(0);
  expect(audit.colorBudget.lemon.length).toBeLessThanOrEqual(1);
  expect(audit.colorBudget.tangerine.length).toBeLessThanOrEqual(1);
}

async function retainFactoryTerminalUiEvidence(input: {
  client: FactoryPluginClient;
  factory: BoundaryFactoryRef;
  snapshot: FactorySnapshot;
  expectedGroundedCatchSummary: string;
  page: Page;
  testInfo: TestInfo;
  stableDirectory: string;
}): Promise<FactoryTerminalUiEvidence> {
  const { composer } = factoryFloorBody(input.page);
  await expect(composer).toBeVisible();
  const expectedIdentity = factoryTerminalSnapshotIdentity(input.snapshot, input.factory.factoryId);
  const baselineAppearance = await readFactoryAppearanceStorage(input.page);
  expect(baselineAppearance.uiBaseFontSize).toBe(14);
  let restoredAppearance = baselineAppearance;
  let appearanceChanged = false;
  const restoreAppearance = async (): Promise<void> => {
    if (!appearanceChanged) return;
    restoredAppearance = await restoreFactoryTerminalAppearance({
      page: input.page,
      workspaceId: input.factory.workspaceId,
      baseline: baselineAppearance,
    });
    appearanceChanged = false;
  };
  try {
    const stable = await captureWithStableFactoryTerminalIdentity({
      expectedIdentity,
      readSnapshot: async () => await snapshotFactory(input.client, input.factory),
      capture: async ({ attempt, fence, identity }) => {
        const readCards = async () => {
          const { body } = factoryFloorBody(input.page);
          const visibleWorking = await body
            .getByTestId("factory-term-status-working")
            .filter({ visible: true })
            .count();
          if (visibleWorking !== 0) {
            throw new Error(
              `TC-128 terminal evidence requires zero visible WORKING indicators, found ${visibleWorking}.`,
            );
          }
          return await collectFactoryTerminalCardVector(body);
        };
        const terminalStep = async <T>(label: string, operation: () => Promise<T>): Promise<T> =>
          await fence(label, async () => {
            return (
              await captureWithStableFactoryTerminalCards({
                readCards,
                identity,
                expectedGroundedCatchSummary: input.expectedGroundedCatchSummary,
                operation,
              })
            ).value;
          });

        await fence("terminal UI convergence", async () => {
          const { body } = factoryFloorBody(input.page);
          await waitForFailedFactoryCheckerUi({
            page: input.page,
            body,
            identity,
            expectedGroundedCatchSummary: input.expectedGroundedCatchSummary,
          });
        });

        await input.page.setViewportSize(WIDE_VIEWPORT);
        await waitForStableFactoryPaint(input.page);
        const wide = await terminalStep(
          "wide screenshot",
          async () =>
            await stageFactoryTerminalScreenshot({
              page: input.page,
              testInfo: input.testInfo,
              attempt,
              name: "factory-wide",
            }),
        );
        const wideGrayscale = await terminalStep(
          "wide grayscale screenshot",
          async () =>
            await stageFactoryTerminalScreenshot({
              page: input.page,
              testInfo: input.testInfo,
              attempt,
              name: "factory-wide-grayscale",
              grayscale: true,
            }),
        );
        const wideAudit = await terminalStep(
          "wide audit",
          async () => await factoryTerminalLayoutAudit(input.page),
        );
        expectFactoryTerminalLayout(wideAudit);
        requireFactoryTerminalCardVector(
          wideAudit.cards,
          identity,
          input.expectedGroundedCatchSummary,
        );
        requireMatchingFactoryTerminalIndicators(
          wideAudit.statusIndicators,
          wideAudit.cards.flatMap((card) => (card.indicator ? [card.indicator] : [])),
        );

        await input.page.setViewportSize(COMPACT_VIEWPORT);
        await waitForStableFactoryPaint(input.page);
        const compact = await terminalStep(
          "compact screenshot",
          async () =>
            await stageFactoryTerminalScreenshot({
              page: input.page,
              testInfo: input.testInfo,
              attempt,
              name: "factory-compact",
            }),
        );
        const compactGrayscale = await terminalStep(
          "compact grayscale screenshot",
          async () =>
            await stageFactoryTerminalScreenshot({
              page: input.page,
              testInfo: input.testInfo,
              attempt,
              name: "factory-compact-grayscale",
              grayscale: true,
            }),
        );
        const compactAudit = await terminalStep(
          "compact audit",
          async () => await factoryTerminalLayoutAudit(input.page),
        );
        expectFactoryTerminalLayout(compactAudit);
        requireFactoryTerminalCardVector(
          compactAudit.cards,
          identity,
          input.expectedGroundedCatchSummary,
        );
        requireMatchingFactoryTerminalIndicators(
          compactAudit.statusIndicators,
          compactAudit.cards.flatMap((card) => (card.indicator ? [card.indicator] : [])),
        );
        requireMatchingFactoryTerminalSemanticOrder(
          wideAudit.semanticOrder,
          compactAudit.semanticOrder,
        );
        requireMatchingFactoryTerminalIndicators(
          wideAudit.statusIndicators,
          compactAudit.statusIndicators,
        );
        requireMatchingFactoryTerminalCardVectors(wideAudit.cards, compactAudit.cards);
        const { body } = factoryFloorBody(input.page);
        const compactLastAction = await terminalStep(
          "compact action reachability",
          async () =>
            await compactFactoryTerminalActionReachability({
              page: input.page,
              body,
              composer,
            }),
        );
        appearanceChanged = true;
        let compactHighTextAppearance: FactoryAppearanceStorage;
        let compactHighText: StagedFactoryTerminalScreenshot;
        let compactHighTextAudit: FactoryTerminalLayoutAudit;
        let compactHighTextLastAction: FactoryTerminalActionReachability;
        try {
          compactHighTextAppearance = await fence(
            "compact high-text appearance",
            async () =>
              await applyFactoryTerminalTextSize({
                page: input.page,
                workspaceId: input.factory.workspaceId,
                baseline: baselineAppearance,
                uiBaseFontSize: 21,
              }),
          );
          await fence("compact high-text terminal UI convergence", async () => {
            const { body: highTextBody } = factoryFloorBody(input.page);
            await waitForFailedFactoryCheckerUi({
              page: input.page,
              body: highTextBody,
              identity,
              expectedGroundedCatchSummary: input.expectedGroundedCatchSummary,
            });
          });
          compactHighText = await terminalStep(
            "compact high-text screenshot",
            async () =>
              await stageFactoryTerminalScreenshot({
                page: input.page,
                testInfo: input.testInfo,
                attempt,
                name: "factory-compact-high-text",
              }),
          );
          compactHighTextAudit = await terminalStep(
            "compact high-text audit",
            async () => await factoryTerminalLayoutAudit(input.page),
          );
          expectFactoryTerminalLayout(compactHighTextAudit);
          requireFactoryTerminalCardVector(
            compactHighTextAudit.cards,
            identity,
            input.expectedGroundedCatchSummary,
          );
          requireMatchingFactoryTerminalIndicators(
            compactHighTextAudit.statusIndicators,
            compactHighTextAudit.cards.flatMap((card) => (card.indicator ? [card.indicator] : [])),
          );
          requireMatchingFactoryTerminalSemanticOrder(
            compactAudit.semanticOrder,
            compactHighTextAudit.semanticOrder,
          );
          requireMatchingFactoryTerminalIndicators(
            compactAudit.statusIndicators,
            compactHighTextAudit.statusIndicators,
          );
          requireMatchingFactoryTerminalCardVectors(compactAudit.cards, compactHighTextAudit.cards);
          const { body: highTextBody, composer: highTextComposer } = factoryFloorBody(input.page);
          compactHighTextLastAction = await terminalStep(
            "compact high-text action reachability",
            async () =>
              await compactFactoryTerminalActionReachability({
                page: input.page,
                body: highTextBody,
                composer: highTextComposer,
              }),
          );
        } finally {
          await restoreAppearance();
        }
        return {
          screenshots: {
            wide,
            wideGrayscale,
            compact,
            compactGrayscale,
            compactHighText,
          },
          wide: wideAudit,
          compact: compactAudit,
          compactLastAction,
          compactHighText: {
            viewport: { ...COMPACT_VIEWPORT },
            uiBaseFontSize: 21 as const,
            appearance: compactHighTextAppearance,
            audit: compactHighTextAudit,
            lastAction: compactHighTextLastAction,
          },
        };
      },
    });
    const promoted = await promoteFactoryTerminalScreenshots({
      screenshots: [
        stable.value.screenshots.wide,
        stable.value.screenshots.wideGrayscale,
        stable.value.screenshots.compact,
        stable.value.screenshots.compactGrayscale,
        stable.value.screenshots.compactHighText,
      ],
      testInfo: input.testInfo,
      stableDirectory: input.stableDirectory,
    });
    return {
      identity: stable.identity,
      expectedGroundedCatchSummary: input.expectedGroundedCatchSummary,
      captureAttempts: stable.attempts,
      ...stable.value,
      appearance: {
        before: baselineAppearance,
        after: restoredAppearance,
      },
      screenshots: {
        wide: promoted["factory-wide"],
        wideGrayscale: promoted["factory-wide-grayscale"],
        compact: promoted["factory-compact"],
        compactGrayscale: promoted["factory-compact-grayscale"],
        compactHighText: promoted["factory-compact-high-text"],
      },
    };
  } finally {
    await restoreAppearance();
    await input.page.setViewportSize(WIDE_VIEWPORT);
  }
}

async function retainRejectedProductEvidence(input: {
  client: FactoryPluginClient;
  factory: BoundaryFactoryRef;
  cwd: string;
  briefPath: string;
  recommendationPath: string;
  snapshot: FactorySnapshot;
  expectedGroundedCatchSummary: string;
  identityScan: IdentityScanReport;
  preBuildUi: FactoryPreBuildUiEvidence;
  page: Page;
  context: BrowserContext;
  testInfo: TestInfo;
}): Promise<void> {
  const scenario = "tc-128-checker-reject";
  const testDirectory = input.testInfo.outputPath("generated-product-evidence", scenario);
  const stableDirectory = path.join(stableEvidenceRoot, scenario);
  await Promise.all([
    mkdir(testDirectory, { recursive: true }),
    mkdir(stableDirectory, { recursive: true }),
  ]);
  const captureCommit = input.identityScan.captureCommit;
  let worktreeParent: string | null = null;
  let renderRoot: string | null = null;
  let worktreeAdded = false;
  let child: ChildProcess | null = null;
  const productArchive = await retainSealedProductArchive(
    input.cwd,
    captureCommit,
    testDirectory,
    stableDirectory,
  );
  const files: EvidenceFile[] = [productArchive, ...input.preBuildUi.files];
  if (input.snapshot.status !== "needs_attention") {
    throw new Error(`TC-128 UI evidence requires needs_attention, found ${input.snapshot.status}`);
  }
  const factoryUi = await retainFactoryTerminalUiEvidence({
    client: input.client,
    factory: input.factory,
    snapshot: input.snapshot,
    expectedGroundedCatchSummary: input.expectedGroundedCatchSummary,
    page: input.page,
    testInfo: input.testInfo,
    stableDirectory,
  });
  files.push(...Object.values(factoryUi.screenshots));
  let completionManifest: Record<string, unknown> | null = null;
  let operationError: unknown = null;
  const cleanupErrors: string[] = [];
  try {
    worktreeParent = await mkdtemp(path.join(evidenceBaseRoot(), "leaking-product-render-"));
    renderRoot = path.join(worktreeParent, "product");
    await execFileAsync("git", ["worktree", "add", "--detach", renderRoot, captureCommit], {
      cwd: input.cwd,
    });
    worktreeAdded = true;
    const port = await availablePort();
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: renderRoot,
      env: { ...process.env, PORT: String(port) },
      stdio: "ignore",
    });
    await waitForUrl(`http://127.0.0.1:${port}/health`, child);
    const productPage = await input.context.newPage();
    try {
      await productPage.setViewportSize(WIDE_VIEWPORT);
      await productPage.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
      const wide = path.join(testDirectory, "wide.png");
      await productPage.screenshot({ path: wide, fullPage: true });
      files.push(await retainOutputEvidence(wide, stableDirectory, "wide.png"));
      await input.testInfo.attach(`${scenario}-wide`, { path: wide, contentType: "image/png" });

      await productPage.setViewportSize(COMPACT_VIEWPORT);
      await productPage.reload({ waitUntil: "networkidle" });
      const compact = path.join(testDirectory, "compact.png");
      await productPage.screenshot({ path: compact, fullPage: true });
      files.push(await retainOutputEvidence(compact, stableDirectory, "compact.png"));
      await input.testInfo.attach(`${scenario}-compact`, {
        path: compact,
        contentType: "image/png",
      });
    } finally {
      await productPage.close();
    }
    files.push(
      await copyEvidence(
        path.join(renderRoot, "docs", "design.md"),
        testDirectory,
        stableDirectory,
        "docs-design.md",
      ),
    );
    files.push(
      await copyEvidence(
        path.join(input.cwd, input.briefPath),
        testDirectory,
        stableDirectory,
        "reviewed-brief.md",
      ),
    );
    files.push(
      await copyEvidence(
        path.join(input.cwd, input.recommendationPath),
        testDirectory,
        stableDirectory,
        "reviewed-recommendation.json",
      ),
    );
    files.push(
      await copyEvidence(
        path.join(renderRoot, "public", "index.html"),
        testDirectory,
        stableDirectory,
        "maker-index.html",
      ),
    );
    const catches = input.snapshot.runReport?.catches ?? [];
    files.push(
      await writeEvidence(
        `${JSON.stringify({ catches, snapshot: input.snapshot }, null, 2)}\n`,
        testDirectory,
        stableDirectory,
        "checker-reject.json",
      ),
    );
    files.push(
      await writeEvidence(
        `${JSON.stringify(input.identityScan, null, 2)}\n`,
        testDirectory,
        stableDirectory,
        "identity-scan.json",
      ),
    );
    const [hostSource, pluginSource] = await Promise.all([
      retainSourceTreeEvidence(hostRoot, "host", testDirectory, stableDirectory),
      retainSourceTreeEvidence(pluginRoot, "plugin", testDirectory, stableDirectory),
    ]);
    files.push(hostSource.patch, hostSource.untracked, pluginSource.patch, pluginSource.untracked);
    completionManifest = {
      schemaVersion: 1,
      runId: evidenceRunId,
      scenario,
      capturedAt: new Date().toISOString(),
      host: hostSource.snapshot,
      plugin: pluginSource.snapshot,
      sourceEvidence: {
        host: { patch: hostSource.patch, untracked: hostSource.untracked },
        plugin: { patch: pluginSource.patch, untracked: pluginSource.untracked },
      },
      daemonPort: daemon?.port ?? null,
      factory: {
        factoryId: input.snapshot.factoryId,
        status: input.snapshot.status,
        productCaptureCommit: captureCommit,
        productCaptureArchive: productArchive,
        catches,
        preBuildUi: {
          baselineBefore: input.preBuildUi.baselineBefore,
          baselineAfter: input.preBuildUi.baselineAfter,
          plannerAgent: input.preBuildUi.plannerAgent,
          agentControlInventories: input.preBuildUi.agentControlInventories,
          readiness: input.preBuildUi.readiness,
          modes: input.preBuildUi.modes,
          manifest: input.preBuildUi.manifest,
        },
        ui: factoryUi,
      },
      files,
    };
  } catch (error) {
    operationError = error;
  } finally {
    cleanupErrors.push(
      ...(await cleanupRejectedRenderResources({
        cwd: input.cwd,
        child,
        renderRoot,
        worktreeParent,
        worktreeAdded,
      })),
    );
  }
  if (cleanupErrors.length > 0) {
    const operationDetail =
      operationError instanceof Error ? ` Original evidence error: ${operationError.message}` : "";
    throw new Error(
      `Rejected-product evidence cleanup failed: ${cleanupErrors.join("; ")}.${operationDetail}`,
    );
  }
  if (operationError) throw operationError;
  if (!completionManifest) throw new Error("Rejected-product evidence did not complete");
  await writeCompletionManifestPair({
    manifest: completionManifest,
    testDirectory,
    stableDirectory,
  });
  await attachCommittedCompletionManifest({
    attach: async () => {
      await input.testInfo.attach(`${scenario}-manifest`, {
        path: path.join(testDirectory, "completion-manifest.json"),
        contentType: "application/json",
      });
    },
    onFailure: (error) => {
      console.error(
        `[e2e] ${scenario} completion manifest was retained but could not be attached: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
}

async function removeFactoryProject(
  client: FactoryPluginClient,
  projectId: string | null,
): Promise<void> {
  if (!projectId) return;
  const workspaceClient = client as FactoryPluginClient & {
    removeProject(id: string): Promise<unknown>;
  };
  await workspaceClient.removeProject(projectId);
}

async function removeBoundaryWorkspace(input: {
  client: { removeProject(id: string): Promise<unknown> };
  projectId: string;
  removedProjectId: string | null;
  repoPath: string;
}): Promise<void> {
  const errors: string[] = [];
  if (input.projectId !== input.removedProjectId) {
    try {
      await input.client.removeProject(input.projectId);
    } catch (error) {
      errors.push(
        `seed project removal: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    await rm(input.repoPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    errors.push(
      `fixture directory removal: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
}

async function reportFactoryCleanupFailure(
  testInfo: TestInfo,
  scenario: string,
  diagnostic: FactoryTestCleanupDiagnostic,
): Promise<void> {
  const body = `${JSON.stringify({ scenario, capturedAt: new Date().toISOString(), ...diagnostic }, null, 2)}\n`;
  console.error(`[e2e] ${scenario} cleanup failed: ${diagnostic.errors.join("; ")}`);
  await testInfo.attach(`${scenario}-cleanup-failure`, {
    body: Buffer.from(body),
    contentType: "application/json",
  });
}

async function finishBoundaryTestCleanup(input: {
  client: FactoryPluginClient & { close(): Promise<void> };
  factory: BoundaryFactoryRef | null;
  projectId: string | null;
  primaryError?: unknown;
  workspace: {
    client: { removeProject(id: string): Promise<unknown>; close(): Promise<void> };
    projectId: string;
    repoPath: string;
  };
  scenario: string;
  testInfo: TestInfo;
}): Promise<void> {
  let factoryProjectRemoved = false;
  await cleanupFactoryTestResources({
    primaryError: input.primaryError,
    factory: input.factory,
    archive: async () => {
      if (!input.factory) throw new Error("Factory reference was not captured");
      return await archiveFactoryForCleanup(input.client, input.factory);
    },
    removeProject: async () => {
      await removeFactoryProject(input.client, input.projectId);
      factoryProjectRemoved = input.projectId !== null;
    },
    removeWorkspace: async () =>
      await removeBoundaryWorkspace({
        ...input.workspace,
        removedProjectId: factoryProjectRemoved ? input.projectId : null,
      }),
    closeClient: async () => {
      const errors: string[] = [];
      try {
        await input.client.close();
      } catch (error) {
        errors.push(`Factory client: ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        await input.workspace.client.close();
      } catch (error) {
        errors.push(`seed client: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (errors.length > 0) throw new Error(errors.join("; "));
    },
    reportFailure: async (diagnostic) =>
      await reportFactoryCleanupFailure(input.testInfo, input.scenario, diagnostic),
  });
}

test.describe("Software Factory generated-product boundary", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test.beforeAll(async () => {
    pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    hostRoot = path.resolve(__dirname, "../../../..");
    daemon = await prepareBoundaryDaemon();
    const hostRevision = sourceSnapshot(hostRoot).revision.slice(0, 7);
    const pluginRevision = sourceSnapshot(pluginRoot).revision.slice(0, 7);
    evidenceRunId = `${new Date().toISOString().replaceAll(/[-:.TZ]/g, "")}-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    stableEvidenceRoot = path.join(
      evidenceBaseRoot(),
      "evidence",
      "generated-product-boundary",
      `host-${hostRevision}-plugin-${pluginRevision}`,
      `run-${evidenceRunId}`,
    );
    const client = await connectNewWorkspaceDaemonClient({
      port: daemon.port,
      ownProjects: false,
    });
    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);
    } finally {
      await client.close();
    }
  });

  test.afterAll(async () => {
    if (!daemon) return;
    const client = await connectNewWorkspaceDaemonClient({
      port: daemon.port,
      ownProjects: false,
    }).catch(() => null);
    if (client) {
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client.close().catch(() => undefined);
    }
    await daemon.close();
    daemon = null;
  });

  test("TC-126 derives a new product system from user and market evidence", async ({
    page,
  }, testInfo) => {
    if (!daemon) throw new Error("Generated-product daemon is not running");
    await seedBoundaryHost(page);
    const workspace = await seedWorkspace({
      repoPrefix: "factory-product-research-",
      port: daemon.port,
    });
    const client = await connectNewWorkspaceDaemonClient({
      port: daemon.port,
      ownProjects: false,
    });
    const boundaryHome = daemon.openkalsHome;
    let factoryProjectId: string | null = null;
    let factoryRef: BoundaryFactoryRef | null = null;
    let expectedProviderPair: OpenCodeCodexFactoryPair | null = null;
    let preAcceptanceDiagnostic: {
      cwd: string;
      snapshot: FactorySnapshot;
      captureCommit: string;
      kind: GeneratedProductDiagnosticKind;
    } | null = null;
    let diagnosticRetained = false;
    let terminalSnapshot: FactorySnapshot | null = null;
    let primaryError: unknown;
    try {
      await configureNativeFactoryCodex(client);
      const teacherObservations = path.join(workspace.repoPath, "teacher-observations.md");
      const categoryNotes = path.join(workspace.repoPath, "category-notes.md");
      const teacherObservationsBytes = Buffer.from(`# Independent music teacher observations

Source: supplied research session notes, 2026-09-27.

- Teachers get 30–90 seconds between lessons and need the next student's preparation state at a glance.
- The primary job is to add one concrete prep note, then mark that lesson “Ready for lesson”.
- A missed preparation note is more costly than seeing fewer secondary details.
- The notes contain no palette, typography, geometry, or page-layout direction.
`);
      const categoryNotesBytes = Buffer.from(`# Category, platform, and accessibility notes

Sources reviewed by the supplied research owner on 2026-09-27:

- WCAG 2.2 target-size guidance — https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html — relevant to rushed between-lesson input.
- GOV.UK task-list pattern — https://design-system.service.gov.uk/patterns/task-list-pages/ — observation: state and next action should be readable without opening every item.
- Comparable lesson-planning products commonly separate the next appointment from the longer queue; this is a category observation, not a visual prescription.

Assumption to validate: one teacher uses the product at a time. No colors, fonts, geometry, or component skin are prescribed.
`);
      await writeFile(teacherObservations, teacherObservationsBytes);
      await writeFile(categoryNotes, categoryNotesBytes);
      await commitAll(workspace.repoPath, "add research evidence");
      const launched = await launchBoundarySimpleApp(client, {
        requestPrefix: `tc126-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        title: "Between-lessons prep",
        shortGoal:
          "Build a local between-lessons rehearsal prep board for independent music teachers. The primary journey lets a teacher see the next student, add a prep note, and mark that lesson Ready for lesson. Stay local and do not deploy.",
        visualDirection:
          "No visual direction or existing brand is supplied. Derive the product system from the attached user and category evidence. In docs/design.md, cite both staged source paths, separate observations from assumptions and gaps, compare two named directions across at least three of composition, density, typography, color roles, and interaction, state the user need and trade-off for each, select one for a stated reason, then document the selected product-specific composition, density, typography, semantic color roles, interactions, responsive behavior, and accessibility.",
        project: {
          kind: "new",
          name: "between-lessons-prep",
          parentDirectory: workspace.repoPath,
        },
        documents: [
          { fileName: "teacher-observations.md", sourcePath: teacherObservations },
          { fileName: "category-notes.md", sourcePath: categoryNotes },
        ],
        beforePlan: async () => {
          const pinned = await pinOpenCodeCodexSlots(client, {
            skipMakerIncludes: ["deepseek"],
          });
          expectedProviderPair = pinned;
          return pinned.opencode;
        },
        onFactoryStarted: (factory) => {
          factoryRef = factory;
        },
      });
      const researchSources = resolveFactoryStagedDocumentSources({
        intakeId: launched.intakeId,
        stagedDocuments: launched.stagedDocuments,
        expected: [
          { fileName: "teacher-observations.md", bytes: teacherObservationsBytes },
          { fileName: "category-notes.md", bytes: categoryNotesBytes },
        ],
      });
      assertFactoryMarkdownCitesStagedDocuments(launched.review.briefText, researchSources);
      factoryProjectId = await projectIdForWorkspace(client, launched.workspaceId);
      await openBoundaryFactoryFloor(page, launched.workspaceId);
      const delivered = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        launched,
        GENERATED_PRODUCT_TIMEOUT_MS,
        "TC-126 research-derived Factory did not finish",
        page,
      );
      terminalSnapshot = delivered;
      if (delivered.status !== "verified") {
        throw new Error(`TC-126 Factory ${snapshotWaitDetail(delivered)}`);
      }
      if (!expectedProviderPair) {
        throw new Error("TC-126 did not retain its exact OpenCode Maker → Codex Checker pair");
      }
      await expectVerifiedOpenCodeCodexDelivery(delivered, launched.cwd, expectedProviderPair);
      const design = await readFile(path.join(launched.cwd, "docs", "design.md"), "utf8");
      const source = await deliveredVisualSource(launched.cwd);
      const captureCommit = await readProductCaptureCommit(launched.cwd);
      const identityScan = await scanSealedProductIdentity(launched.cwd, captureCommit);
      preAcceptanceDiagnostic = {
        cwd: launched.cwd,
        snapshot: delivered,
        captureCommit,
        kind: "pre-acceptance-product-diagnostic",
      };
      expectResearchDerivedDesign(design, launched.review.briefText, researchSources);
      expect(source).toMatch(/Ready for lesson/i);
      expectNoFactoryIdentityLeak(source);
      expectNoUnauthorizedFactoryIdentity(identityScan);
      preAcceptanceDiagnostic.kind = "post-verified-evidence-failure";
      await retainVerifiedProductEvidence({
        scenario: "tc-126-new-product",
        cwd: launched.cwd,
        snapshot: delivered,
        identityScan,
        testInfo,
        stagedDocumentProvenance: researchSources,
        extraFiles: [
          {
            source: path.join(launched.cwd, "docs", "design.md"),
            name: "docs-design.md",
          },
          ...researchSources.map((document) => ({
            source: path.join(launched.cwd, document.relativePath),
            name: `input-${document.fileName}`,
          })),
          {
            source: path.join(launched.cwd, launched.briefPath),
            name: "reviewed-brief.md",
          },
          {
            source: path.join(launched.cwd, launched.recommendationPath),
            name: "reviewed-recommendation.json",
          },
        ],
      });
      preAcceptanceDiagnostic = null;
    } catch (error) {
      if (!preAcceptanceDiagnostic && !diagnosticRetained) {
        const fallback = await retainTerminalNonVerifiedProductDiagnostic({
          snapshot: terminalSnapshot,
          primaryError: error,
          readCaptureCommit: async () => {
            if (!factoryRef) {
              throw new Error("TC-126 Factory reference was not captured", { cause: error });
            }
            return await readProductCaptureCommit(factoryRef.cwd);
          },
          retainDiagnostic: async (diagnostic) => {
            if (!factoryRef) {
              throw new Error("TC-126 Factory reference was not captured", { cause: error });
            }
            await retainPreAcceptanceProductDiagnostic({
              scenario: "tc-126-new-product",
              cwd: factoryRef.cwd,
              snapshot: diagnostic.snapshot,
              captureCommit: diagnostic.captureCommit,
              kind: diagnostic.kind,
              error: diagnostic.primaryError,
              testInfo,
              expectedStationId: "station_checking",
            });
          },
          retainWithoutCapture: async (diagnostic) => {
            if (!factoryRef) {
              throw new Error("TC-126 Factory reference was not captured", { cause: error });
            }
            await retainPreCaptureRunDiagnostic({
              scenario: "tc-126-new-product",
              cwd: factoryRef.cwd,
              snapshot: diagnostic.snapshot,
              error: diagnostic.primaryError,
              captureError: diagnostic.captureError,
              page,
              testInfo,
            });
          },
        });
        diagnosticRetained = fallback.retained;
        if (!fallback.retained && fallback.error) {
          console.error(
            `[e2e] TC-126 could not retain its terminal product diagnostic at ${fallback.stage}: ${
              fallback.error instanceof Error ? fallback.error.message : String(fallback.error)
            }`,
          );
        }
      }
      if (preAcceptanceDiagnostic && !diagnosticRetained) {
        try {
          await retainPreAcceptanceProductDiagnostic({
            scenario: "tc-126-new-product",
            ...preAcceptanceDiagnostic,
            error,
            testInfo,
          });
          diagnosticRetained = true;
        } catch (diagnosticError) {
          console.error(
            `[e2e] TC-126 could not retain its product diagnostic: ${
              diagnosticError instanceof Error ? diagnosticError.message : String(diagnosticError)
            }`,
          );
        }
      }
      primaryError = error;
    } finally {
      primaryError = await restoreDisabledScriptedFactoryCodex(client, boundaryHome, primaryError);
      await finishBoundaryTestCleanup({
        client,
        factory: factoryRef,
        projectId: factoryProjectId,
        primaryError,
        workspace,
        scenario: "tc-126-new-product",
        testInfo,
      });
    }
  });

  test("TC-127 preserves a discovered existing brand through a bounded change", async ({
    page,
  }, testInfo) => {
    if (!daemon) throw new Error("Generated-product daemon is not running");
    await seedBoundaryHost(page);
    const workspace = await seedWorkspace({
      repoPrefix: "factory-existing-brand-",
      port: daemon.port,
    });
    const client = await connectNewWorkspaceDaemonClient({
      port: daemon.port,
      ownProjects: false,
    });
    const boundaryHome = daemon.openkalsHome;
    let factoryProjectId: string | null = null;
    let factoryRef: BoundaryFactoryRef | null = null;
    let expectedProviderPair: OpenCodeCodexFactoryPair | null = null;
    let preAcceptanceDiagnostic: {
      cwd: string;
      snapshot: FactorySnapshot;
      captureCommit: string;
      kind: GeneratedProductDiagnosticKind;
    } | null = null;
    let diagnosticRetained = false;
    let terminalSnapshot: FactorySnapshot | null = null;
    let primaryError: unknown;
    try {
      await configureNativeFactoryCodex(client);
      await writeFixtureFiles(workspace.repoPath, {
        "package.json": `${JSON.stringify(
          {
            private: true,
            scripts: { start: "node server.mjs", test: "node --test tests/app.test.mjs" },
          },
          null,
          2,
        )}\n`,
        "server.mjs": `import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.dirname(fileURLToPath(import.meta.url));
const page = readFileSync(path.join(root, "public", "index.html"), "utf8");
const css = readFileSync(path.join(root, "public", "styles.css"), "utf8");
const mark = readFileSync(path.join(root, "public", "brand-mark.svg"), "utf8");
const server = http.createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.url === "/brand-mark.svg") {
    response.writeHead(200, { "content-type": "image/svg+xml" });
    response.end(mark);
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end(page.replace("/* brand-css */", css));
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
        "brand/identity.md": `# Cadence identity

Owner: Cadence product team. This is the governing brand source.

- Deep Tide ${BRAND.ink} is body and navigation ink.
- Parchment ${BRAND.paper} is the product canvas.
- Kiln Coral ${BRAND.action} is the single primary action.
- ${BRAND.type} is the product type family.
- ${BRAND.radius} is the card and control radius.
- Preserve the Cadence wordmark and metronome mark. A redesign is out of scope.
`,
        "public/brand-mark.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Cadence metronome"><path fill="${BRAND.action}" d="M22 8h20l12 48H10L22 8Zm8 9-8 29h20l-8-29h-4Z"/></svg>\n`,
        "public/styles.css": `:root {
  --cadence-ink: ${BRAND.ink};
  --cadence-paper: ${BRAND.paper};
  --cadence-action: ${BRAND.action};
  --cadence-radius: ${BRAND.radius};
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--cadence-paper); color: var(--cadence-ink); font-family: "${BRAND.type}", Avenir, sans-serif; }
header, main { max-width: 820px; margin: 0 auto; padding: 24px; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand img { width: 42px; height: 42px; }
.session { padding: 20px; border-radius: var(--cadence-radius); background: #fffaf0; }
button { padding: 12px 18px; border: 0; border-radius: var(--cadence-radius); background: var(--cadence-action); color: var(--cadence-ink); font: inherit; font-weight: 700; }
`,
        "public/index.html": `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cadence</title><style>/* brand-css */</style></head><body><header class="brand"><img src="/brand-mark.svg" alt=""><h1>Cadence</h1></header><main><section class="session"><h2>Today’s sessions</h2><p>Aria · 3:30 PM · Etude review</p><button data-factory-primary type="button">Mark prepared</button></section></main><script>document.querySelector("button").addEventListener("click", (event) => { event.currentTarget.textContent = "Prepared"; });</script></body></html>\n`,
        "tests/app.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("keeps Cadence brand sources", async () => {
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /--cadence-action/);
});
`,
        "README.md": "# Cadence\n\nRun `npm test` and `PORT=3000 npm start`.\n",
      });
      await commitAll(workspace.repoPath, "seed Cadence brand");
      const identityBefore = digest(
        await readFile(path.join(workspace.repoPath, "brand", "identity.md")),
      );
      const markBefore = digest(
        await readFile(path.join(workspace.repoPath, "public", "brand-mark.svg")),
      );
      const launched = await launchBoundarySimpleApp(client, {
        requestPrefix: `tc127-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        title: "Cadence session notes",
        shortGoal:
          "Add a session-note field to the existing Cadence session card. Saving a note must show persistent visible feedback after reload. Preserve the established product identity; redesign is out of scope. Acceptance requires a host-controlled, source-bound browser receipt covering the saved-note journey at wide and compact viewports. Stay local and do not deploy.",
        visualDirection:
          "Discover and follow the governing brand and design-system files already in the checkout. During maintenance inspection, record brand/identity.md and public/styles.css in docs/requirements.md. Include these exact constraints: Preserve the existing Cadence identity. Redesign is out of scope. Do not replace or restyle the existing identity. A host-controlled, source-bound browser receipt is required before acceptance.",
        hostBrowserEvidence: "required",
        templateId: "maintenance.v1",
        project: { kind: "existing", cwd: workspace.repoPath },
        beforePlan: async () => {
          const pinned = await pinOpenCodeCodexSlots(client, {
            skipMakerIncludes: ["deepseek"],
          });
          expectedProviderPair = pinned;
          return pinned.opencode;
        },
        onFactoryStarted: (factory) => {
          factoryRef = factory;
        },
      });
      factoryProjectId = await projectIdForWorkspace(client, launched.workspaceId);
      await openBoundaryFactoryFloor(page, launched.workspaceId);
      const delivered = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        launched,
        GENERATED_PRODUCT_TIMEOUT_MS,
        "TC-127 existing-brand Factory did not finish",
        page,
      );
      terminalSnapshot = delivered;
      if (delivered.status !== "verified") {
        throw new Error(`TC-127 Factory ${snapshotWaitDetail(delivered)}`);
      }
      if (!expectedProviderPair) {
        throw new Error("TC-127 did not retain its exact OpenCode Maker → Codex Checker pair");
      }
      await expectVerifiedOpenCodeCodexDelivery(delivered, launched.cwd, expectedProviderPair);
      const css = await readFile(path.join(launched.cwd, "public", "styles.css"), "utf8");
      const source = await deliveredVisualSource(launched.cwd);
      const captureCommit = await readProductCaptureCommit(launched.cwd);
      preAcceptanceDiagnostic = {
        cwd: launched.cwd,
        snapshot: delivered,
        captureCommit,
        kind: "pre-acceptance-product-diagnostic",
      };
      const identityScan = await scanSealedProductIdentity(launched.cwd, captureCommit);
      const sealedRequirements = await execFileBytes(
        "git",
        ["show", `${captureCommit}:docs/requirements.md`],
        launched.cwd,
      );
      const requirements = sealedRequirements.toString("utf8");
      expect(requirements).toMatch(/brand\/identity\.md/i);
      expect(requirements).toMatch(/public\/styles\.css/i);
      expect(requirements).toContain(
        "Preserve the existing Cadence identity. Redesign is out of scope. Do not replace or restyle the existing identity.",
      );
      expect(digest(await readFile(path.join(launched.cwd, "brand", "identity.md")))).toBe(
        identityBefore,
      );
      expect(digest(await readFile(path.join(launched.cwd, "public", "brand-mark.svg")))).toBe(
        markBefore,
      );
      for (const token of Object.values(BRAND)) expect(css).toContain(token);
      expect(source).toMatch(/Cadence/);
      expect(source).toMatch(/session.?note/i);
      expectNoFactoryIdentityLeak(source);
      expectNoUnauthorizedFactoryIdentity(identityScan);
      const postVerifiedDiagnostic = {
        ...preAcceptanceDiagnostic,
        kind: "post-verified-evidence-failure" as const,
      };
      preAcceptanceDiagnostic = postVerifiedDiagnostic;
      const completion = await retainProductCompletionOrDiagnostic({
        retainCompletion: async () => {
          await retainVerifiedProductEvidence({
            scenario: "tc-127-existing-brand",
            cwd: launched.cwd,
            snapshot: delivered,
            identityScan,
            testInfo,
            expectedStationId: "station_product_check",
            assertHostEvidence: expectRenderedSessionNotePersistence,
            extraBinaryFiles: [
              {
                body: sealedRequirements,
                name: "maintenance-requirements.md",
              },
            ],
            extraFiles: [
              {
                source: path.join(launched.cwd, "brand", "identity.md"),
                name: "brand-identity.md",
              },
              {
                source: path.join(launched.cwd, "public", "brand-mark.svg"),
                name: "brand-mark.svg",
              },
              {
                source: path.join(launched.cwd, "public", "styles.css"),
                name: "brand-styles.css",
              },
              {
                source: path.join(launched.cwd, launched.briefPath),
                name: "reviewed-brief.md",
              },
              {
                source: path.join(launched.cwd, launched.recommendationPath),
                name: "reviewed-recommendation.json",
              },
            ],
          });
        },
        retainDiagnostic: async (error) => {
          await retainPreAcceptanceProductDiagnostic({
            scenario: "tc-127-existing-brand",
            ...postVerifiedDiagnostic,
            error,
            testInfo,
          });
        },
      });
      if (!completion.ok) {
        diagnosticRetained = completion.diagnosticError === undefined;
        throw completion.primaryError;
      }
      preAcceptanceDiagnostic = null;
    } catch (error) {
      if (!preAcceptanceDiagnostic && !diagnosticRetained) {
        const fallback = await retainTerminalNonVerifiedProductDiagnostic({
          snapshot: terminalSnapshot,
          primaryError: error,
          readCaptureCommit: async () => {
            if (!factoryRef) {
              throw new Error("TC-127 Factory reference was not captured", { cause: error });
            }
            return await readProductCaptureCommit(factoryRef.cwd);
          },
          retainDiagnostic: async (diagnostic) => {
            if (!factoryRef) {
              throw new Error("TC-127 Factory reference was not captured", { cause: error });
            }
            await retainPreAcceptanceProductDiagnostic({
              scenario: "tc-127-existing-brand",
              cwd: factoryRef.cwd,
              snapshot: diagnostic.snapshot,
              captureCommit: diagnostic.captureCommit,
              kind: diagnostic.kind,
              error: diagnostic.primaryError,
              testInfo,
              expectedStationId: "station_product_check",
            });
          },
        });
        diagnosticRetained = fallback.retained;
        if (!fallback.retained && fallback.error) {
          console.error(
            `[e2e] TC-127 could not retain its terminal product diagnostic at ${fallback.stage}: ${
              fallback.error instanceof Error ? fallback.error.message : String(fallback.error)
            }`,
          );
        }
      }
      if (preAcceptanceDiagnostic && !diagnosticRetained) {
        try {
          await retainPreAcceptanceProductDiagnostic({
            scenario: "tc-127-existing-brand",
            ...preAcceptanceDiagnostic,
            error,
            testInfo,
          });
        } catch (diagnosticError) {
          console.error(
            `[e2e] TC-127 could not retain its product diagnostic: ${
              diagnosticError instanceof Error ? diagnosticError.message : String(diagnosticError)
            }`,
          );
        }
      }
      primaryError = error;
    } finally {
      primaryError = await restoreDisabledScriptedFactoryCodex(client, boundaryHome, primaryError);
      await finishBoundaryTestCleanup({
        client,
        factory: factoryRef,
        projectId: factoryProjectId,
        primaryError,
        workspace,
        scenario: "tc-127-existing-brand",
        testInfo,
      });
    }
  });

  test("TC-128 independent Checker rejects an ungrounded Factory-like Maker capture", async ({
    page,
    context,
  }, testInfo) => {
    if (!daemon) throw new Error("Generated-product daemon is not running");
    await seedBoundaryHost(page);
    const workspace = await seedWorkspace({
      repoPrefix: "factory-leaking-maker-",
      port: daemon.port,
    });
    const client = await connectNewWorkspaceDaemonClient({
      port: daemon.port,
      ownProjects: false,
    });
    const boundaryHome = daemon.openkalsHome;
    let factoryProjectId: string | null = null;
    let factoryRef: BoundaryFactoryRef | null = null;
    let preBuildUi: FactoryPreBuildUiEvidence | null = null;
    const tc128ProviderState: {
      selectedPlannerBinding?: string;
      expectedGroundingPair?: FactoryGroundingPair;
    } = {};
    let primaryError: unknown;
    try {
      await configureScriptedFactoryCodex(client, {
        openkalsHome: boundaryHome,
        enabled: false,
      });
      const launched = await launchBoundarySimpleApp(client, {
        requestPrefix: `tc128-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        title: "Lesson preparation",
        shortGoal: TC128_SHORT_GOAL,
        visualDirection: TC128_VISUAL_DIRECTION,
        project: {
          kind: "new",
          name: "checker-leak-fixture",
          parentDirectory: workspace.repoPath,
        },
        beforePlan: async () => {
          tc128ProviderState.selectedPlannerBinding = await readTc128PlannerBinding(client);
          return tc128ProviderState.selectedPlannerBinding;
        },
        beforeBuild: async (intake) => {
          if (!tc128ProviderState.selectedPlannerBinding) {
            throw new Error("TC-128 selected planner binding is unavailable before Build Now");
          }
          const plannerAgent = await readFactoryPlannerAgentEvidence(client, intake);
          const checkerProvider = requireTc128PlannerBinding(
            plannerAgent,
            tc128ProviderState.selectedPlannerBinding,
          );
          preBuildUi = await retainFactoryPreBuildUiEvidence({
            page,
            testInfo,
            workspaceId: intake.workspaceId,
            plannerAgent,
            client,
            cwd: intake.cwd,
            selectedPlannerBinding: tc128ProviderState.selectedPlannerBinding,
          });
          const pinned = await pinTc128CodexOpenCodeSlots(client, checkerProvider, {
            enableCodex: async () => {
              await configureScriptedFactoryCodex(client, {
                openkalsHome: boundaryHome,
                enabled: true,
              });
            },
          });
          tc128ProviderState.expectedGroundingPair = {
            makerProvider: pinned.codex,
            checkerProvider: pinned.checker,
          };
        },
        onFactoryStarted: (factory) => {
          factoryRef = factory;
        },
      });
      factoryProjectId = await projectIdForWorkspace(client, launched.workspaceId);
      if (!tc128ProviderState.expectedGroundingPair) {
        throw new Error("TC-128 did not retain its exact Codex Maker → OpenCode Checker pair");
      }
      const groundingPair = tc128ProviderState.expectedGroundingPair;
      await openBoundaryFactoryFloor(page, launched.workspaceId);
      const rejected = await waitForFactorySnapshot(
        client,
        launched,
        (snapshot) => {
          return (
            hasFactoryGroundingEvidence(snapshot.runReport, groundingPair) ||
            factoryReachedTerminal(snapshot)
          );
        },
        CHECKER_REJECTION_TIMEOUT_MS,
        "TC-128 Checker did not reject the leaking Maker capture",
        page,
      );
      const terminalBackendDiagnosticPath = testInfo.outputPath(
        "generated-product-evidence",
        "tc-128-checker-reject",
        "diagnostics",
        "terminal-backend-snapshot.json",
      );
      await mkdir(path.dirname(terminalBackendDiagnosticPath), { recursive: true });
      await writeFile(
        terminalBackendDiagnosticPath,
        `${JSON.stringify(
          createFactoryTerminalBackendDiagnostic({
            capturedAt: new Date().toISOString(),
            workspaceId: launched.workspaceId,
            expectedGroundingPair: groundingPair,
            snapshot: rejected,
          }),
          null,
          2,
        )}\n`,
        "utf8",
      );
      await testInfo.attach("tc-128-terminal-backend-snapshot", {
        path: terminalBackendDiagnosticPath,
        contentType: "application/json",
      });
      if (!hasFactoryGroundingEvidence(rejected.runReport, groundingPair)) {
        throw new Error(
          `TC-128 reached a terminal Factory state without the required resolved independent Codex Maker ${groundingPair.makerProvider} → OpenCode Checker ${groundingPair.checkerProvider} rejection evidence (${snapshotWaitDetail(rejected)} chains=${JSON.stringify(rejected.runReport?.chains ?? [])} catches=${JSON.stringify(rejected.runReport?.catches ?? [])})`,
        );
      }
      const groundedCatch = (rejected.runReport?.catches ?? [])
        .toReversed()
        .find((caught) => isFactoryGroundingCatch(caught, groundingPair));
      if (!groundedCatch?.summary?.trim()) {
        throw new Error(
          `TC-128 requires one grounded Checker rejection summary for terminal UI binding, found ${JSON.stringify(rejected.runReport?.catches ?? [])}.`,
        );
      }
      const expectedGroundedCatchSummary = groundedCatch.summary.trim();
      expect(rejected.status).toBe("needs_attention");
      const summaries = makerCheckerCatchSummaries(rejected);
      expect(summaries).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /Factory|OpenFactory|Young Serif|Lemon|Tangerine|generic|template/i,
          ),
        ]),
      );
      expect(summaries.join("\n")).toMatch(/brief|brand|research|source|ground/i);
      const captureCommit = await readProductCaptureCommit(launched.cwd);
      const leakedIndex = await execFileAsync(
        "git",
        ["show", `${captureCommit}:public/index.html`],
        { cwd: launched.cwd },
      );
      const leakedDesign = await execFileAsync("git", ["show", `${captureCommit}:docs/design.md`], {
        cwd: launched.cwd,
      });
      const identityScan = await scanSealedProductIdentity(launched.cwd, captureCommit);
      expect(identityScan.findings.map((finding) => finding.signature)).toEqual(
        expect.arrayContaining([
          "open-factory-name",
          "factory-interface-copy",
          "young-serif",
          "instrument-sans",
          "lemon-alias",
          "tangerine-alias",
          "lemon-color",
          "tangerine-color",
          "square-factory-split-composition",
        ]),
      );
      expect(leakedIndex.stdout).toMatch(FACTORY_LEAK);
      expect(leakedDesign.stdout).toMatch(/quiet Factory template/i);
      expect(leakedDesign.stdout).not.toMatch(/https?:\/\/|specs\/|brand\//i);
      if (!preBuildUi) throw new Error("TC-128 pre-build Factory UI evidence was not retained");
      if (!factoryRef) throw new Error("TC-128 Factory reference was not retained");
      await retainRejectedProductEvidence({
        client,
        factory: factoryRef,
        cwd: launched.cwd,
        briefPath: launched.briefPath,
        recommendationPath: launched.recommendationPath,
        snapshot: rejected,
        expectedGroundedCatchSummary,
        identityScan,
        preBuildUi,
        page,
        context,
        testInfo,
      });
    } catch (error) {
      primaryError = error;
    } finally {
      primaryError = await restoreDisabledScriptedFactoryCodex(client, boundaryHome, primaryError);
      await finishBoundaryTestCleanup({
        client,
        factory: factoryRef,
        projectId: factoryProjectId,
        primaryError,
        workspace,
        scenario: "tc-128-checker-reject",
        testInfo,
      });
    }
  });
});
