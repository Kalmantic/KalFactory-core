import type { Locator, Page } from "@playwright/test";
import type { FactorySnapshot } from "../support/helpers/factory-local";

const STATUS_PREFIX = "factory-term-status-";

export interface FactoryTerminalStatusIndicator {
  testId: string;
  text: string;
  accessibilityLabel: string;
  markerVisible: boolean;
}

export interface FactoryTerminalTaskIdentity {
  id: string;
  role: string;
  status: string;
  agentActivity: string | null;
}

export interface FactoryTerminalSnapshotIdentity {
  factoryId: string;
  revision: number;
  activityRevision: number;
  engineAttached: false;
  status: "needs_attention";
  tasks: FactoryTerminalTaskIdentity[];
}

export interface FactoryTerminalCardEvidence {
  taskId: string;
  ownerCount: number;
  cardAnchorCount: number;
  indicator: FactoryTerminalStatusIndicator | null;
  indicatorCount: number;
  finding: string | null;
  findingCount: number;
}

export interface FactoryTerminalBackendDiagnostic {
  schemaVersion: 1;
  capturedAt: string;
  factoryId: string;
  workspaceId: string;
  expectedGroundingPair: {
    makerProvider: string;
    checkerProvider: string;
  };
  snapshot: FactorySnapshot;
}

class FactoryTerminalIdentityDriftError extends Error {}

function normalize(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

export function createFactoryTerminalBackendDiagnostic(input: {
  capturedAt: string;
  workspaceId: string;
  expectedGroundingPair: {
    makerProvider: string;
    checkerProvider: string;
  };
  snapshot: FactorySnapshot;
}): FactoryTerminalBackendDiagnostic {
  return {
    schemaVersion: 1,
    capturedAt: input.capturedAt,
    factoryId: input.snapshot.factoryId,
    workspaceId: input.workspaceId,
    expectedGroundingPair: structuredClone(input.expectedGroundingPair),
    snapshot: structuredClone(input.snapshot),
  };
}

export function factoryTerminalSnapshotIdentity(
  snapshot: FactorySnapshot,
  expectedFactoryId?: string,
): FactoryTerminalSnapshotIdentity {
  if (expectedFactoryId && snapshot.factoryId !== expectedFactoryId) {
    throw new Error(
      `TC-128 terminal evidence expected Factory ${expectedFactoryId}, found ${snapshot.factoryId}.`,
    );
  }
  if (snapshot.status !== "needs_attention") {
    throw new Error(`TC-128 terminal evidence requires needs_attention, found ${snapshot.status}.`);
  }
  if (!Number.isInteger(snapshot.activityRevision)) {
    throw new Error("TC-128 terminal evidence requires an authoritative activityRevision.");
  }
  if (snapshot.engineAttached !== false) {
    throw new Error(
      `TC-128 terminal evidence requires engineAttached=false, found ${String(snapshot.engineAttached)}.`,
    );
  }
  const tasks = snapshot.watch.tasks.map((task) => ({
    id: task.id,
    role: task.role,
    status: task.status,
    agentActivity: task.agentActivity ?? null,
  }));
  const checkers = tasks.filter((task) => task.role === "checking");
  if (checkers.length !== 1 || checkers[0]?.status !== "failed") {
    throw new Error(
      `TC-128 terminal evidence requires exactly one failed Checker task, found ${JSON.stringify(checkers)}.`,
    );
  }
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    activityRevision: snapshot.activityRevision as number,
    engineAttached: false,
    status: snapshot.status,
    tasks,
  };
}

function identityJson(identity: FactoryTerminalSnapshotIdentity): string {
  return JSON.stringify(identity);
}

function requireSameIdentity(
  expected: FactoryTerminalSnapshotIdentity,
  observed: FactoryTerminalSnapshotIdentity,
  label: string,
): void {
  if (identityJson(expected) !== identityJson(observed)) {
    throw new FactoryTerminalIdentityDriftError(
      `TC-128 terminal evidence identity drifted ${label}: expected ${identityJson(expected)}, observed ${identityJson(observed)}.`,
    );
  }
}

/** Retries reads of one approved public identity; a later terminal revision never becomes baseline. */
export async function captureWithStableFactoryTerminalIdentity<T>(input: {
  readSnapshot: () => Promise<FactorySnapshot>;
  expectedIdentity: FactoryTerminalSnapshotIdentity;
  maxAttempts?: number;
  capture: (input: {
    attempt: number;
    identity: FactoryTerminalSnapshotIdentity;
    fence: <R>(label: string, operation: () => Promise<R>) => Promise<R>;
  }) => Promise<T>;
}): Promise<{ value: T; identity: FactoryTerminalSnapshotIdentity; attempts: number }> {
  const maxAttempts = input.maxAttempts ?? 3;
  let lastDrift: FactoryTerminalIdentityDriftError | null = null;
  const readExpectedIdentity = async (label: string): Promise<void> => {
    try {
      const observed = factoryTerminalSnapshotIdentity(
        await input.readSnapshot(),
        input.expectedIdentity.factoryId,
      );
      requireSameIdentity(input.expectedIdentity, observed, label);
    } catch (error) {
      if (error instanceof FactoryTerminalIdentityDriftError) throw error;
      throw new FactoryTerminalIdentityDriftError(
        `TC-128 terminal evidence identity drifted ${label}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await readExpectedIdentity(`at attempt ${attempt} start`);
      const fence = async <R>(label: string, operation: () => Promise<R>): Promise<R> => {
        await readExpectedIdentity(`before ${label}`);
        const value = await operation();
        await readExpectedIdentity(`after ${label}`);
        return value;
      };
      const value = await input.capture({
        attempt,
        identity: input.expectedIdentity,
        fence,
      });
      await readExpectedIdentity(`at attempt ${attempt} completion`);
      return { value, identity: input.expectedIdentity, attempts: attempt };
    } catch (error) {
      if (!(error instanceof FactoryTerminalIdentityDriftError)) throw error;
      lastDrift = error;
    }
  }
  throw new Error(
    `TC-128 terminal evidence did not match its validated identity after ${maxAttempts} attempts: ${lastDrift?.message ?? "unknown identity drift"}`,
  );
}

export function normalizeFactoryTerminalSemanticOrder(tokens: string[]): string[] {
  return tokens.map((token) => (token.startsWith(STATUS_PREFIX) ? "factory-term-status" : token));
}

export function requireMatchingFactoryTerminalSemanticOrder(
  wide: string[],
  compact: string[],
): void {
  const normalizedWide = normalizeFactoryTerminalSemanticOrder(wide);
  const normalizedCompact = normalizeFactoryTerminalSemanticOrder(compact);
  if (normalizedWide.length === 0 || normalizedCompact.length === 0) {
    throw new Error("TC-128 terminal semantic order requires a nonempty stable structure.");
  }
  if (!normalizedWide.includes("factory-term-status")) {
    throw new Error("TC-128 terminal semantic order is missing its status slot.");
  }
  if (JSON.stringify(normalizedWide) !== JSON.stringify(normalizedCompact)) {
    throw new Error(
      `TC-128 terminal semantic order changed across modes: ${JSON.stringify(normalizedWide)} != ${JSON.stringify(normalizedCompact)}.`,
    );
  }
}

export function requireValidFactoryTerminalIndicators(
  indicators: FactoryTerminalStatusIndicator[],
): void {
  if (indicators.length === 0) {
    throw new Error("TC-128 terminal evidence requires visible status indicators.");
  }
  for (const indicator of indicators) {
    if (!indicator.testId.startsWith(STATUS_PREFIX)) {
      throw new Error(`TC-128 terminal indicator has an invalid test ID: ${indicator.testId}.`);
    }
    const status = indicator.testId.slice(STATUS_PREFIX.length).replaceAll("-", " ");
    if (
      indicator.text !== status.toUpperCase() ||
      indicator.accessibilityLabel !== `Status ${status}`
    ) {
      throw new Error(
        `TC-128 terminal indicator disagrees with ${indicator.testId}: text=${JSON.stringify(indicator.text)} aria=${JSON.stringify(indicator.accessibilityLabel)}.`,
      );
    }
    if (!indicator.markerVisible) {
      throw new Error(`TC-128 terminal indicator ${indicator.testId} has no visible marker.`);
    }
  }
}

export function requireMatchingFactoryTerminalIndicators(
  wide: FactoryTerminalStatusIndicator[],
  compact: FactoryTerminalStatusIndicator[],
): void {
  requireValidFactoryTerminalIndicators(wide);
  requireValidFactoryTerminalIndicators(compact);
  if (JSON.stringify(wide) !== JSON.stringify(compact)) {
    throw new Error(
      `TC-128 raw terminal indicator vectors changed across modes: ${JSON.stringify(wide)} != ${JSON.stringify(compact)}.`,
    );
  }
}

function expectedIndicatorStatus(task: FactoryTerminalTaskIdentity): string {
  if (task.role === "checking" && task.status === "failed") return "failed";
  if (task.role === "implementation" && task.status === "completed") return "done";
  if (task.role === "governor" && task.status === "waiting") return "detached";
  if (
    task.role === "governor" &&
    task.status === "started" &&
    (task.agentActivity === "closed" || task.agentActivity === "missing")
  ) {
    return "detached";
  }
  throw new Error(
    `TC-128 terminal evidence does not recognize authoritative task presentation ${task.id}:${task.role}:${task.status}.`,
  );
}

export function requireFactoryTerminalCardVector(
  cards: FactoryTerminalCardEvidence[],
  identity: FactoryTerminalSnapshotIdentity,
  expectedGroundedCatchSummary: string,
): void {
  if (identity.engineAttached !== false) {
    throw new Error(
      `TC-128 terminal evidence requires engineAttached=false, found ${String(identity.engineAttached)}.`,
    );
  }
  const expectedIds = identity.tasks.map((task) => task.id);
  const observedIds = cards.map((card) => card.taskId);
  if (new Set(observedIds).size !== observedIds.length) {
    throw new Error(
      `TC-128 terminal Watch cards contain duplicate task IDs: ${JSON.stringify(observedIds)}.`,
    );
  }
  if (JSON.stringify(observedIds) !== JSON.stringify(expectedIds)) {
    throw new Error(
      `TC-128 terminal Watch cards do not match authoritative task order: ${JSON.stringify(observedIds)} != ${JSON.stringify(expectedIds)}.`,
    );
  }
  const checkers = identity.tasks.filter((task) => task.role === "checking");
  if (checkers.length !== 1 || checkers[0]?.status !== "failed") {
    throw new Error(
      `TC-128 terminal evidence requires exactly one failed Checker task, found ${JSON.stringify(checkers)}.`,
    );
  }
  const expectedSummary = normalize(expectedGroundedCatchSummary);
  if (!expectedSummary) {
    throw new Error("TC-128 terminal evidence requires a nonempty grounded Checker catch summary.");
  }
  for (const [index, card] of cards.entries()) {
    const task = identity.tasks[index];
    if (!task) throw new Error(`TC-128 terminal evidence is missing task ${card.taskId}.`);
    if (card.ownerCount !== 1 || card.cardAnchorCount !== 1) {
      throw new Error(
        `TC-128 terminal Watch card ${card.taskId} has ambiguous ownership: owners=${card.ownerCount} anchors=${card.cardAnchorCount}.`,
      );
    }
    if (card.indicatorCount !== 1 || !card.indicator) {
      throw new Error(
        `TC-128 terminal Watch card ${card.taskId} requires exactly one visible status indicator, found ${card.indicatorCount}.`,
      );
    }
    requireValidFactoryTerminalIndicators([card.indicator]);
    const expectedStatus = expectedIndicatorStatus(task);
    if (card.indicator.testId !== `${STATUS_PREFIX}${expectedStatus}`) {
      throw new Error(
        `TC-128 terminal Watch card ${card.taskId} status does not match ${task.role}:${task.status}: ${card.indicator.testId}.`,
      );
    }
    if (task.role === "checking") {
      if (card.findingCount !== 1 || !normalize(card.finding).includes(expectedSummary)) {
        throw new Error(
          `TC-128 terminal Checker finding does not contain its validated grounded rejection: expected ${JSON.stringify(expectedSummary)}, found ${JSON.stringify(normalize(card.finding))}.`,
        );
      }
    } else if (card.findingCount > 1) {
      throw new Error(
        `TC-128 terminal Watch card ${card.taskId} has ambiguous findings: ${card.findingCount}.`,
      );
    }
  }
}

export function requireMatchingFactoryTerminalCardVectors(
  wide: FactoryTerminalCardEvidence[],
  compact: FactoryTerminalCardEvidence[],
): void {
  if (JSON.stringify(wide) !== JSON.stringify(compact)) {
    throw new Error(
      `TC-128 raw terminal Watch card vectors changed across modes: ${JSON.stringify(wide)} != ${JSON.stringify(compact)}.`,
    );
  }
}

export async function collectFactoryTerminalCardVector(
  body: Locator,
): Promise<FactoryTerminalCardEvidence[]> {
  return await body.evaluate((root, statusPrefix) => {
    const normalizeText = (value: string | null | undefined): string =>
      value?.replace(/\s+/g, " ").trim() ?? "";
    const visible = (element: Element): boolean => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return (
        bounds.width > 0 &&
        bounds.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden"
      );
    };
    const indicator = (element: Element): FactoryTerminalStatusIndicator => {
      const marker = element.firstElementChild;
      const markerStyle = marker ? getComputedStyle(marker) : null;
      const markerBounds = marker?.getBoundingClientRect();
      return {
        testId: element.getAttribute("data-testid")?.trim() ?? "",
        text: normalizeText(
          (element instanceof HTMLElement ? element.innerText : undefined) ?? element.textContent,
        ),
        accessibilityLabel: element.getAttribute("aria-label")?.trim() ?? "",
        markerVisible: Boolean(
          markerBounds &&
          markerBounds.width > 0 &&
          markerBounds.height > 0 &&
          markerStyle?.display !== "none" &&
          markerStyle?.visibility !== "hidden",
        ),
      };
    };
    return [...root.querySelectorAll('[data-testid^="factory-watch-job-"]')]
      .filter(visible)
      .map((anchor) => {
        const taskId =
          anchor.getAttribute("data-testid")?.trim().slice("factory-watch-job-".length) ?? "";
        const owners: Element[] = [];
        for (let current: Element | null = anchor; current && current !== root; ) {
          if (current.getAttribute("role") === "button") owners.push(current);
          current = current.parentElement;
        }
        const owner = owners.length === 1 ? owners[0] : null;
        const card = owner?.parentElement ?? null;
        const cardAnchors = card
          ? [...card.querySelectorAll('[data-testid^="factory-watch-job-"]')].filter(visible)
          : [];
        const indicators = card
          ? [...card.querySelectorAll(`[data-testid^="${statusPrefix}"]`)].filter(visible)
          : [];
        const findings = card
          ? [
              ...card.querySelectorAll(
                `[data-testid="factory-watch-finding-${CSS.escape(taskId)}"]`,
              ),
            ].filter(visible)
          : [];
        return {
          taskId,
          ownerCount: owners.length,
          cardAnchorCount: cardAnchors.length,
          indicator: indicators.length === 1 ? indicator(indicators[0]) : null,
          indicatorCount: indicators.length,
          finding:
            findings.length === 1
              ? normalizeText(
                  (findings[0] instanceof HTMLElement ? findings[0].innerText : undefined) ??
                    findings[0].textContent,
                )
              : null,
          findingCount: findings.length,
        };
      });
  }, STATUS_PREFIX);
}

export async function captureWithStableFactoryTerminalCards<T>(input: {
  readCards: () => Promise<FactoryTerminalCardEvidence[]>;
  identity: FactoryTerminalSnapshotIdentity;
  expectedGroundedCatchSummary: string;
  operation: () => Promise<T>;
}): Promise<{ value: T; cards: FactoryTerminalCardEvidence[] }> {
  const before = await input.readCards();
  requireFactoryTerminalCardVector(before, input.identity, input.expectedGroundedCatchSummary);
  const value = await input.operation();
  const after = await input.readCards();
  requireFactoryTerminalCardVector(after, input.identity, input.expectedGroundedCatchSummary);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(
      `TC-128 terminal Watch card vector changed during evidence capture: ${JSON.stringify(before)} != ${JSON.stringify(after)}.`,
    );
  }
  return { value, cards: after };
}

export async function waitForFailedFactoryCheckerUi(input: {
  page: Page;
  body: Locator;
  identity: FactoryTerminalSnapshotIdentity;
  expectedGroundedCatchSummary: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
}): Promise<FactoryTerminalCardEvidence[]> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const pollIntervalMs = input.pollIntervalMs ?? 100;
  const deadline = Date.now() + timeoutMs;
  let cards = await collectFactoryTerminalCardVector(input.body);
  let working = await input.body
    .getByTestId("factory-term-status-working")
    .filter({ visible: true })
    .count();
  let lastError: unknown = null;
  while (Date.now() <= deadline) {
    try {
      if (working !== 0) {
        throw new Error(
          `TC-128 terminal evidence requires zero visible WORKING indicators, found ${working}.`,
        );
      }
      requireFactoryTerminalCardVector(cards, input.identity, input.expectedGroundedCatchSummary);
      return cards;
    } catch (error) {
      lastError = error;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await input.page.waitForTimeout(Math.min(pollIntervalMs, remaining));
    cards = await collectFactoryTerminalCardVector(input.body);
    working = await input.body
      .getByTestId("factory-term-status-working")
      .filter({ visible: true })
      .count();
  }
  throw new Error(
    `TC-128 terminal Checker UI did not converge to its validated task/card/finding vector within ${timeoutMs}ms: ${lastError instanceof Error ? lastError.message : normalize(JSON.stringify(cards))}`,
  );
}
