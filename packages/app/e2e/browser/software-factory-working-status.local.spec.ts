import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PLUGIN_ID,
  checkerHostTurnIdleAfterMaker,
  ensureFactoryFloorPage,
  expectIndependentOpenCodeClaudePair,
  expectVerifiedOpenCodeDelivery,
  type FactorySnapshot,
  factoryHostReceiptPathForEvidence,
  factoryReachedTerminal,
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
} from "../support/helpers/factory-local";

const SIMPLE_APP_STATION_TIMEOUT_MINUTES = 60;
const TERMINAL_WITH_ONE_RETRY_TIMEOUT_MS = 130 * 60 * 1000;
const LIVE_TIMEOUT_MS = 240 * 60 * 1000;
const WIDE_VIEWPORT = { width: 1280, height: 900 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const LEMON_RGB = "rgb(245, 197, 24)";
const TANGERINE_RGB = "rgb(255, 90, 31)";

interface AccentAction {
  label: string;
  fill: string;
}

interface LayoutEvidence {
  semanticOrder: string[];
  accentActions: AccentAction[];
  overflow: {
    innerWidth: number;
    scrollWidth: number;
    offscreenActions: string[];
  };
}

type EvidenceFactorySnapshot = FactorySnapshot & {
  runnable?: {
    ready?: boolean;
    crashed?: boolean;
    startCommand?: string[];
  } | null;
  runReport?: FactorySnapshot["runReport"] & {
    runSteps?: string[];
    deploySteps?: string[];
  };
};

interface HostEvidenceRetention {
  sourceReceiptPath: string | null;
  requiredPaths: string[];
  retainedPaths: string[];
  complete: boolean;
  errors: string[];
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  name: string,
  options: { grayscale?: boolean } = {},
): Promise<string> {
  const screenshot = testInfo.outputPath(`${name}.png`);
  const previousFilter = options.grayscale
    ? await page.evaluate(() => {
        const previous = document.documentElement.style.filter;
        document.documentElement.style.filter = "grayscale(1)";
        return previous;
      })
    : null;
  try {
    const body = await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach(name, { body, contentType: "image/png" });
  } finally {
    if (previousFilter !== null) {
      await page.evaluate((filter) => {
        document.documentElement.style.filter = filter;
      }, previousFilter);
    }
  }
  return name;
}

async function layoutEvidence(page: Page): Promise<LayoutEvidence> {
  const semanticOrder = await page
    .locator(
      '[data-testid^="factory-stage-"], [data-testid^="factory-watch-job-"], [data-testid^="factory-term-status-"], [data-testid="factory-output-run"], [data-testid="factory-output-deploy"], [data-testid="factory-verification-findings"], [data-testid="factory-verification-pairs"]',
    )
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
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
  const accentActions = await page
    .locator('button, [role="button"], [role="menuitem"], [role="tab"], a[href]')
    .evaluateAll(
      (elements, actionFills) => {
        const fills = new Set(actionFills);
        const actions = elements.flatMap((element) => {
          if (!(element instanceof HTMLElement)) return [];
          const style = getComputedStyle(element);
          const bounds = element.getBoundingClientRect();
          if (
            bounds.width <= 0 ||
            bounds.height <= 0 ||
            style.display === "none" ||
            style.visibility === "hidden" ||
            !fills.has(style.backgroundColor)
          ) {
            return [];
          }
          return [
            {
              label:
                element.getAttribute("aria-label")?.trim() ||
                element.innerText.replace(/\s+/g, " ").trim() ||
                element.getAttribute("data-testid") ||
                element.tagName.toLowerCase(),
              fill: style.backgroundColor,
            },
          ];
        });
        return [
          ...new Map(actions.map((action) => [`${action.fill}:${action.label}`, action])).values(),
        ].sort((left, right) =>
          `${left.fill}:${left.label}`.localeCompare(`${right.fill}:${right.label}`),
        );
      },
      [LEMON_RGB, TANGERINE_RGB],
    );
  const overflow = await page.evaluate(() => {
    const offscreenActions = [
      ...document.querySelectorAll<HTMLElement>(
        'button, [role="button"], [role="menuitem"], [role="tab"], a[href]',
      ),
    ].flatMap((element) => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      if (
        bounds.width <= 0 ||
        bounds.height <= 0 ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        (bounds.left >= -1 && bounds.right <= window.innerWidth + 1)
      ) {
        return [];
      }
      return [
        element.getAttribute("aria-label")?.trim() ||
          element.innerText.replace(/\s+/g, " ").trim() ||
          element.getAttribute("data-testid") ||
          element.tagName.toLowerCase(),
      ];
    });
    return {
      innerWidth: window.innerWidth,
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      offscreenActions,
    };
  });
  return { semanticOrder, accentActions, overflow };
}

function expectQuietFactoryLayout(evidence: LayoutEvidence): void {
  expect(evidence.overflow.scrollWidth).toBeLessThanOrEqual(evidence.overflow.innerWidth + 1);
  expect(evidence.overflow.offscreenActions).toEqual([]);
  expect(
    evidence.accentActions.filter((action) => action.fill === LEMON_RGB).length,
  ).toBeLessThanOrEqual(1);
  expect(
    evidence.accentActions.filter((action) => action.fill === TANGERINE_RGB).length,
  ).toBeLessThanOrEqual(1);
}

function expectEquivalentLayouts(wide: LayoutEvidence, compact: LayoutEvidence): void {
  expectQuietFactoryLayout(wide);
  expectQuietFactoryLayout(compact);
  expect(compact.semanticOrder).toEqual(wide.semanticOrder);
  expect(compact.accentActions).toEqual(wide.accentActions);
}

function assertWorkingFacts(snapshot: FactorySnapshot, expectedMakerProvider: string): void {
  expect(snapshot.status).toBe("running");
  expect(taskByRole(snapshot, "implementation")).toMatchObject({
    status: "started",
    agentActivity: "running",
    provider: expectedMakerProvider,
  });
}

function assertVerifiedFacts(
  snapshot: FactorySnapshot,
  expectedMakerProvider: string,
): EvidenceFactorySnapshot {
  const evidence = snapshot as EvidenceFactorySnapshot;
  expectIndependentOpenCodeClaudePair(snapshot);
  expect(taskByRole(snapshot, "implementation")).toMatchObject({
    status: "completed",
    agentActivity: expect.stringMatching(/^(idle|finished|closed)$/),
    provider: expectedMakerProvider,
  });
  expect(taskByRole(snapshot, "checking")).toMatchObject({
    status: "completed",
    agentActivity: expect.stringMatching(/^(idle|finished|closed)$/),
    provider: expect.stringMatching(/^claude\//),
  });
  expect(evidence.runnable).toMatchObject({ ready: true, crashed: false });
  expect(evidence.runnable?.startCommand?.length).toBeGreaterThan(0);
  expect(evidence.runReport?.runSteps?.length).toBeGreaterThan(0);
  expect(evidence.runReport?.deploySteps?.length).toBeGreaterThan(0);
  expect(evidence.runReport?.runSteps?.join("\n")).not.toContain("Waiting for a crash-free prove");
  expect(evidence.runReport?.deploySteps?.join("\n")).not.toContain(
    "Waiting for a crash-free prove",
  );
  return evidence;
}

function stateEvidence(snapshot: FactorySnapshot): Record<string, unknown> {
  const evidence = snapshot as EvidenceFactorySnapshot;
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    activityRevision: snapshot.activityRevision,
    retryActivityRevision: snapshot.retryActivityRevision,
    status: snapshot.status,
    error: snapshot.error ?? null,
    deliveryLabel: snapshot.deliveryLabel,
    pendingDecision: snapshot.pendingDecision?.id ?? null,
    previewUrl: snapshot.previewUrl ?? null,
    tasks: snapshot.watch.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      status: task.status,
      agentActivity: task.agentActivity,
      agentId: task.agentId,
      provider: task.provider,
    })),
    runnable: evidence.runnable,
    runSteps: evidence.runReport?.runSteps,
    deploySteps: evidence.runReport?.deploySteps,
    chains: evidence.runReport?.chains,
    visual: evidence.runReport?.visual,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function retainHostEvidence(
  sourceReceiptPath: string | null,
  factoryId: string | null,
  testInfo: TestInfo,
): Promise<HostEvidenceRetention> {
  const retention: HostEvidenceRetention = {
    sourceReceiptPath,
    requiredPaths: [],
    retainedPaths: [],
    complete: false,
    errors: [],
  };
  if (!sourceReceiptPath) return retention;
  if (!factoryId) {
    retention.errors.push("Cannot retain Host evidence without a Factory ID.");
    console.error(`[Factory evidence retention] ${retention.errors[0]}`);
    return retention;
  }

  const isolatedHome = process.env.E2E_OPENKALS_HOME?.trim();
  if (!isolatedHome) {
    retention.errors.push("Cannot retain Host evidence without E2E_OPENKALS_HOME.");
    console.error(`[Factory evidence retention] ${retention.errors[0]}`);
    return retention;
  }

  let requiredSources: Awaited<
    ReturnType<typeof resolveFactoryHostEvidenceSources>
  >["requiredSources"] = [];
  try {
    const sources = await resolveFactoryHostEvidenceSources({
      openKalsHome: isolatedHome,
      receiptPath: sourceReceiptPath,
      expectedFactoryId: factoryId,
    });
    retention.requiredPaths = sources.requiredPaths;
    requiredSources = sources.requiredSources;
  } catch (error) {
    retention.errors.push(`Rejected Host evidence sources: ${errorMessage(error)}`);
    console.error(`[Factory evidence retention] ${retention.errors[0]}`);
    return retention;
  }

  const retainedDirectory = testInfo.outputPath("tc-121-tc-124-host-evidence");
  try {
    await mkdir(retainedDirectory, { recursive: true });
  } catch (error) {
    retention.errors.push(
      `Could not create retained Host evidence directory: ${errorMessage(error)}`,
    );
  }

  for (const source of requiredSources) {
    const name = path.basename(source.path);
    const retainedPath = path.join(retainedDirectory, name);
    try {
      const bytes = await readFactoryHostEvidenceSource(source);
      await writeFile(retainedPath, bytes);
      retention.retainedPaths.push(retainedPath);
    } catch (error) {
      retention.errors.push(`Could not copy ${source.path}: ${errorMessage(error)}`);
      continue;
    }
    try {
      await testInfo.attach(`Retained Host evidence: ${name}`, {
        path: retainedPath,
        contentType: name.endsWith(".png") ? "image/png" : "application/json",
      });
    } catch (error) {
      retention.errors.push(`Could not attach ${retainedPath}: ${errorMessage(error)}`);
    }
  }

  retention.complete =
    retention.errors.length === 0 &&
    retention.retainedPaths.length === retention.requiredPaths.length;
  for (const error of retention.errors) {
    console.error(`[Factory evidence retention] ${error}`);
  }
  return retention;
}

interface OccupyingSettings {
  ok: boolean;
  message: string | null;
  occupying: Array<{ factoryId: string; occupiesSlot?: boolean }>;
}

async function occupyingSlot(
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>,
  factoryId: string,
): Promise<boolean | undefined> {
  const occupying = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as OccupyingSettings,
    "factory.settings.get",
  );
  return occupying.occupying.find((row) => row.factoryId === factoryId)?.occupiesSlot;
}

test.describe("Software Factory truthful Working", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Working follows a live host worker and clears when Checker is idle or verified", async ({
    context,
    page,
  }, testInfo) => {
    const evidence: Record<string, unknown> = {
      sendBack: {
        status: "blocked",
        reason:
          "No public deterministic Factory RPC creates a send-back state; this test does not write Factory internals.",
      },
      screenshots: [],
    };
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f08a-working-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    let factoryProjectId: string | null = null;
    let factory: { cwd: string; workspaceId: string; factoryId: string } | null = null;
    let latestFactorySnapshot: FactorySnapshot | null = null;
    let terminalFactorySnapshot: FactorySnapshot | null = null;
    let latestReceiptFactorySnapshot: FactorySnapshot | null = null;
    let latestHostReceiptPath: string | null = null;
    let retainedHostEvidence: HostEvidenceRetention | null = null;
    const rememberFactorySnapshot = (snapshot: FactorySnapshot): FactorySnapshot => {
      latestFactorySnapshot = snapshot;
      if (factoryReachedTerminal(snapshot)) terminalFactorySnapshot = snapshot;
      const receiptPath = factoryHostReceiptPathForEvidence(snapshot);
      if (receiptPath) {
        latestHostReceiptPath = receiptPath;
        latestReceiptFactorySnapshot = snapshot;
      }
      return snapshot;
    };

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      const pinned = await pinOpenCodeClaudeSlots(client, { skipMakerIncludes: ["deepseek"] });
      evidence.providerPin = pinned;
      const selectedTemplate = await simpleAppTemplate(client);
      expect(selectedTemplate).toMatchObject({
        limits: { stationTimeoutMinutes: SIMPLE_APP_STATION_TIMEOUT_MINUTES },
      });
      evidence.stationTimeoutMinutes = SIMPLE_APP_STATION_TIMEOUT_MINUTES;
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `f08a-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "focus-list-working",
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      factory = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };

      const making = rememberFactorySnapshot(
        await waitForFactorySnapshot(
          client,
          factory,
          makerHostTurnRunning,
          20 * 60 * 1000,
          "OpenCode Maker host turn did not start",
          page,
        ),
      );
      expect(taskByRole(making, "implementation")).toMatchObject({
        status: "started",
        agentActivity: "running",
        provider: pinned.opencode,
      });
      expect(await occupyingSlot(client, launched.factoryId)).toBe(true);

      await page.setViewportSize(WIDE_VIEWPORT);
      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      await expect(page.getByTestId("factory-term-status-working")).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByText("WORKING", { exact: true })).toBeVisible();
      const pendingAssignedPair = page.getByText(
        "OpenCode → Claude · different families assigned · verification pending",
        { exact: true },
      );
      await expect(pendingAssignedPair).toHaveCount(2);
      await expect(pendingAssignedPair.first()).toBeVisible();
      const workingWideSnapshot = rememberFactorySnapshot(await snapshotFactory(client, factory));
      assertWorkingFacts(workingWideSnapshot, pinned.opencode);
      const workingWide = await layoutEvidence(page);
      (evidence.screenshots as string[]).push(
        await capture(page, testInfo, "tc-121-tc-124-working-wide"),
        await capture(page, testInfo, "tc-121-working-wide-grayscale", { grayscale: true }),
      );

      await page.setViewportSize(COMPACT_VIEWPORT);
      await expect(page.getByTestId("factory-term-status-working")).toBeVisible();
      await expect(page.getByText("WORKING", { exact: true })).toBeVisible();
      const workingCompactSnapshot = rememberFactorySnapshot(
        await snapshotFactory(client, factory),
      );
      assertWorkingFacts(workingCompactSnapshot, pinned.opencode);
      const workingCompact = await layoutEvidence(page);
      (evidence.screenshots as string[]).push(
        await capture(page, testInfo, "tc-121-tc-124-working-compact"),
      );
      expectEquivalentLayouts(workingWide, workingCompact);
      evidence.working = {
        wideRpc: stateEvidence(workingWideSnapshot),
        compactRpc: stateEvidence(workingCompactSnapshot),
        wide: workingWide,
        compact: workingCompact,
      };
      await page.setViewportSize(WIDE_VIEWPORT);

      const afterMaker = rememberFactorySnapshot(
        await waitForFactorySnapshot(
          client,
          factory,
          (snapshot) => checkerHostTurnIdleAfterMaker(snapshot) || factoryReachedTerminal(snapshot),
          55 * 60 * 1000,
          "Checker did not idle after Maker, and Factory did not finish",
          page,
        ),
      );
      let floorPage = await ensureFactoryFloorPage(page, context, launched.workspaceId);
      if (checkerHostTurnIdleAfterMaker(afterMaker)) {
        expect(taskByRole(afterMaker, "checking")).toMatchObject({
          status: "started",
          agentActivity: expect.stringMatching(/^(idle|finished|closed)$/),
        });
        expect(await occupyingSlot(client, launched.factoryId)).toBe(false);
        await expect(floorPage.getByTestId("factory-term-status-working")).toHaveCount(0);
        await floorPage.screenshot({
          path: testInfo.outputPath("factory-f08a-checker-idle.png"),
          fullPage: true,
        });
      }

      const finished = rememberFactorySnapshot(
        await waitForVerifiedFactoryAfterQuotaWalk(
          client,
          factory,
          TERMINAL_WITH_ONE_RETRY_TIMEOUT_MS,
          "Factory did not finish after Checker idle",
          floorPage,
          {
            maxAcceptedProviderRetries: 1,
            observeRetryableTerminal: (snapshot) => {
              rememberFactorySnapshot(snapshot);
            },
          },
        ),
      );
      evidence.terminal = stateEvidence(finished);
      await expectVerifiedOpenCodeDelivery(finished, launched.cwd);
      const verifiedFacts = assertVerifiedFacts(finished, pinned.opencode);
      expect(await occupyingSlot(client, launched.factoryId)).not.toBe(true);
      floorPage = await ensureFactoryFloorPage(floorPage, context, launched.workspaceId);
      await expect(floorPage.getByTestId("factory-term-status-working")).toHaveCount(0);
      await expect(floorPage.getByText("WORKING", { exact: true })).toHaveCount(0);

      await floorPage.setViewportSize(WIDE_VIEWPORT);
      await floorPage.getByTestId("factory-stage-output").click();
      await expect(floorPage.getByText("The app is verified.", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        floorPage.getByRole("button", {
          name: /^(Open in browser|Start locally|Start this app)$/,
        }),
      ).toBeEnabled();
      await expect(floorPage.getByTestId("factory-output-run")).toBeVisible();
      await expect(floorPage.getByTestId("factory-output-run")).not.toContainText(
        "Waiting for a crash-free prove",
      );
      await expect(floorPage.getByTestId("factory-output-deploy")).toBeVisible();
      await expect(floorPage.getByTestId("factory-output-deploy")).not.toContainText(
        "Waiting for a crash-free prove",
      );
      const acceptedReview = floorPage.getByText(/^Maker wrote\. Checker accepted\./);
      await expect(acceptedReview).toHaveCount(1);
      await expect(acceptedReview).toBeVisible();
      await expect(floorPage.getByText(/Checker accepted\. Checker accepted\./)).toHaveCount(0);
      await expect(
        floorPage.getByText(
          "Factory is checking which station is ready next. Select this station to review it.",
          { exact: true },
        ),
      ).toHaveCount(0);
      const outputWide = await layoutEvidence(floorPage);
      (evidence.screenshots as string[]).push(
        await capture(floorPage, testInfo, "tc-121-tc-124-verified-output-wide"),
        await capture(floorPage, testInfo, "tc-121-verified-output-wide-grayscale", {
          grayscale: true,
        }),
      );

      await floorPage.setViewportSize(COMPACT_VIEWPORT);
      await expect(floorPage.getByText("The app is verified.", { exact: true })).toBeVisible();
      await expect(floorPage.getByTestId("factory-output-run")).toBeVisible();
      await expect(floorPage.getByTestId("factory-output-deploy")).toBeVisible();
      const outputCompact = await layoutEvidence(floorPage);
      (evidence.screenshots as string[]).push(
        await capture(floorPage, testInfo, "tc-121-tc-124-verified-output-compact"),
      );
      expectEquivalentLayouts(outputWide, outputCompact);

      await floorPage.setViewportSize(WIDE_VIEWPORT);
      await floorPage.getByTestId("factory-stage-verification").click();
      const findings = floorPage.getByTestId("factory-verification-findings");
      const pairs = floorPage.getByTestId("factory-verification-pairs");
      await expect(floorPage.getByText("Named findings")).toBeVisible({ timeout: 30_000 });
      await expect(findings).toBeVisible();
      await expect(findings.getByText("OpenCode → Claude · independent")).toBeVisible();
      await expect(pairs).toBeVisible();
      await expect(pairs.getByText(/OpenCode/).first()).toBeVisible();
      await expect(pairs.getByText(/Claude/).first()).toBeVisible();
      await expect(
        floorPage.getByText(
          "Factory is checking which station is ready next. Select this station to review it.",
          { exact: true },
        ),
      ).toHaveCount(0);
      const verificationWide = await layoutEvidence(floorPage);
      (evidence.screenshots as string[]).push(
        await capture(floorPage, testInfo, "tc-121-tc-124-verification-wide"),
        await capture(floorPage, testInfo, "tc-121-verification-wide-grayscale", {
          grayscale: true,
        }),
      );

      await floorPage.setViewportSize(COMPACT_VIEWPORT);
      await expect(findings).toBeVisible();
      await expect(findings.getByText("OpenCode → Claude · independent")).toBeVisible();
      await expect(pairs).toBeVisible();
      await expect(pairs.getByText(/OpenCode/).first()).toBeVisible();
      await expect(pairs.getByText(/Claude/).first()).toBeVisible();
      const verificationCompact = await layoutEvidence(floorPage);
      (evidence.screenshots as string[]).push(
        await capture(floorPage, testInfo, "tc-121-tc-124-verification-compact"),
      );
      expectEquivalentLayouts(verificationWide, verificationCompact);
      evidence.verified = {
        rpc: stateEvidence(verifiedFacts),
        output: { wide: outputWide, compact: outputCompact },
        verification: { wide: verificationWide, compact: verificationCompact },
      };

      const stillVerified = rememberFactorySnapshot(await snapshotFactory(client, factory));
      await expectVerifiedOpenCodeDelivery(stillVerified, launched.cwd);
      assertVerifiedFacts(stillVerified, pinned.opencode);
      retainedHostEvidence = await retainHostEvidence(
        latestHostReceiptPath,
        launched.factoryId,
        testInfo,
      );
      expect(retainedHostEvidence.complete).toBe(true);
      expect(retainedHostEvidence.errors).toEqual([]);
      expect(retainedHostEvidence.requiredPaths.map((value) => path.basename(value))).toEqual(
        expect.arrayContaining(["request.v1.json", "receipt.v1.json"]),
      );
      expect(retainedHostEvidence.requiredPaths.length).toBeGreaterThanOrEqual(4);
      expect(retainedHostEvidence.requiredPaths.length).toBeLessThanOrEqual(8);
      expect(retainedHostEvidence.retainedPaths).toHaveLength(
        retainedHostEvidence.requiredPaths.length,
      );
      await Promise.all(
        retainedHostEvidence.retainedPaths.map((retainedPath) => access(retainedPath)),
      );
    } finally {
      let cleanupSnapshot: FactorySnapshot | null = null;
      if (factory) {
        try {
          cleanupSnapshot = rememberFactorySnapshot(await snapshotFactory(client, factory));
        } catch (error) {
          const message = `Could not capture final Factory snapshot before cleanup: ${errorMessage(error)}`;
          evidence.finalSnapshotError = message;
          console.error(`[Factory evidence retention] ${message}`);
        }
      }
      const latestSnapshot = cleanupSnapshot ?? latestFactorySnapshot ?? terminalFactorySnapshot;
      const receiptSnapshot = latestReceiptFactorySnapshot;
      evidence.latest = latestSnapshot ? stateEvidence(latestSnapshot) : null;
      evidence.hostEvidenceSnapshot = receiptSnapshot ? stateEvidence(receiptSnapshot) : null;
      evidence.hostEvidenceRetention =
        retainedHostEvidence ??
        (await retainHostEvidence(
          latestHostReceiptPath,
          factory?.factoryId ?? null,
          testInfo,
        ).catch((error) => {
          const message = `Unexpected Host evidence retention failure: ${errorMessage(error)}`;
          console.error(`[Factory evidence retention] ${message}`);
          return {
            sourceReceiptPath: latestHostReceiptPath,
            requiredPaths: [],
            retainedPaths: [],
            complete: false,
            errors: [message],
          } satisfies HostEvidenceRetention;
        }));
      const statePath = testInfo.outputPath("tc-121-tc-124-working-verified-state.json");
      await writeFile(statePath, `${JSON.stringify(evidence, null, 2)}\n`).catch((error) => {
        console.error(
          `[Factory evidence retention] Could not write state evidence: ${errorMessage(error)}`,
        );
      });
      await testInfo
        .attach("TC-121 and TC-124 Working and Verified state", {
          path: statePath,
          contentType: "application/json",
        })
        .catch((error) => {
          console.error(
            `[Factory evidence retention] Could not attach state evidence: ${errorMessage(error)}`,
          );
        });
      const isolatedHome = process.env.E2E_OPENKALS_HOME?.trim();
      if (isolatedHome) {
        const daemonLog = await readFile(path.join(isolatedHome, "daemon.log"), "utf8").catch(
          () => "",
        );
        const daemonLogTail = daemonLog.trimEnd().split("\n").slice(-160).join("\n");
        const daemonLogPath = testInfo.outputPath("tc-121-tc-124-isolated-daemon-tail.txt");
        await writeFile(daemonLogPath, `${daemonLogTail}\n`).catch(() => undefined);
        await testInfo
          .attach("TC-121 and TC-124 isolated daemon log tail", {
            path: daemonLogPath,
            contentType: "text/plain",
          })
          .catch(() => undefined);
      }
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });
});
