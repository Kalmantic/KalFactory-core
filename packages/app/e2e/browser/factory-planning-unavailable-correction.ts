import type { ElementHandle, Locator, Page } from "@playwright/test";
import {
  FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
  resolveFactoryPlanningReadiness,
  type FactoryPlanningReadinessResolution,
} from "./factory-planning-readiness";

export const TC128_PLANNING_CORRECTION_CASES = {
  direction_a_fit: {
    id: "direction_a_fit",
    reason: "Direction A fit must substantively explain why Direction A fits.",
    error:
      "Keep planning before review. Direction A fit must substantively explain why Direction A fits.",
    readinessError:
      "Factory planning is unavailable: Keep planning before review. Direction A fit must substantively explain why Direction A fits.",
    reply:
      "Revise only Direction A fit. Include at least one exact distinctive word copied from Direction A's concrete name. Do not change the goal, alternatives, tradeoffs, selected direction, local-only delivery authority, or any other brief content. Do not start a build.",
  },
  direction_b_fit: {
    id: "direction_b_fit",
    reason: "Direction B fit must substantively explain why Direction B fits.",
    error:
      "Keep planning before review. Direction B fit must substantively explain why Direction B fits.",
    readinessError:
      "Factory planning is unavailable: Keep planning before review. Direction B fit must substantively explain why Direction B fits.",
    reply:
      "Revise only Direction B fit. Include at least one exact distinctive word copied from Direction B's concrete name. Do not change the goal, alternatives, tradeoffs, selected direction, local-only delivery authority, or any other brief content. Do not start a build.",
  },
  product_system_shape: {
    id: "product_system_shape",
    reason:
      "Product system must use product-specific system, product-specific visual system, or the full selected direction name between product-specific and system.",
    error:
      "Keep planning before review. Product system must use product-specific system, product-specific visual system, or the full selected direction name between product-specific and system.",
    readinessError:
      "Factory planning is unavailable: Keep planning before review. Product system must use product-specific system, product-specific visual system, or the full selected direction name between product-specific and system.",
    reply:
      'Revise only the Product system line so it begins "Build a product-specific system" with no modifier between "product-specific" and "system", then describe the original audience and job. Preserve the original goal, two alternatives and tradeoffs, selected direction, axes, local-only authority, and all other brief content. Do not start a build.',
  },
} as const;

export type Tc128PlanningCorrectionCaseId = keyof typeof TC128_PLANNING_CORRECTION_CASES;
type Tc128PlanningCorrectionCase =
  (typeof TC128_PLANNING_CORRECTION_CASES)[Tc128PlanningCorrectionCaseId];
type Tc128PlanningCorrectionError = Tc128PlanningCorrectionCase["error"];
type Tc128PlanningCorrectionReadinessError = Tc128PlanningCorrectionCase["readinessError"];
type Tc128PlanningCorrectionReply = Tc128PlanningCorrectionCase["reply"];

const PHASE_PREFIX = "factory-planning-phase-";
const PHASES = ["checking", "working", "needs_input", "ready_for_review", "unavailable"] as const;

type PlanningPhase = (typeof PHASES)[number];

interface CorrectionUiState {
  phase: PlanningPhase;
  message: string;
  reviewEnabled: boolean;
  inputValue: string | null;
  composerEditable: boolean | null;
  correctionReplies: Record<Tc128PlanningCorrectionCaseId, number>;
  totalCorrectionReplies: number;
  matchingOrdinaryReplies: number;
  transcriptMessages: number;
}

export interface FactoryPlanningUnavailableCorrectionPolicy {
  overallTimeoutMs?: number;
  pollIntervalMs?: number;
  triggerTimeoutMs?: number;
  triggerPollIntervalMs?: number;
  onExactTriggerConfirmed?: () => Promise<void>;
}

export type FactoryPlanningUnavailableCorrection =
  | {
      kind: "not_needed";
      caseId: null;
      initialError: null;
      readinessError: null;
      reply: null;
      initialPhase: "ready_for_review" | "needs_input";
      postPhase: "ready_for_review" | "needs_input";
      beforeCorrectionReplies: number;
      afterCorrectionReplies: number;
    }
  | {
      kind: "raced_ready";
      caseId: Tc128PlanningCorrectionCaseId;
      initialError: Tc128PlanningCorrectionError;
      readinessError: Tc128PlanningCorrectionReadinessError;
      reply: null;
      initialPhase: "unavailable";
      postPhase: "ready_for_review" | "needs_input";
      beforeCorrectionReplies: number;
      afterCorrectionReplies: number;
    }
  | {
      kind: "corrected";
      caseId: Tc128PlanningCorrectionCaseId;
      initialError: Tc128PlanningCorrectionError;
      readinessError: Tc128PlanningCorrectionReadinessError;
      reply: Tc128PlanningCorrectionReply;
      initialPhase: "unavailable";
      postPhase: "ready_for_review";
      beforeCorrectionReplies: number;
      afterCorrectionReplies: number;
    };

export interface Tc128PlanningCorrectionBoundarySnapshot {
  intakeId: string;
  workspaceId: string;
  plannerAgentId: string;
  shortGoal: string;
  selectedProviderBinding: string;
  revision: number;
  briefDigest: string;
}

export interface Tc128PlanningCorrectionBoundaryEvidence {
  mode: "not_needed" | "raced_ready" | "corrected";
  intakeId: string;
  workspaceId: string;
  plannerAgentId: string;
  shortGoal: string;
  selectedProviderBinding: string;
  beforeRevision: number;
  afterRevision: number;
  beforeBriefDigest: string;
  afterBriefDigest: string;
}

export interface Tc128PlanningCorrectionEvidence {
  caseId: Tc128PlanningCorrectionCaseId | null;
  trigger: Tc128PlanningCorrectionReadinessError | null;
  ordinaryBestJudgmentReplyCount: number;
  transcriptMessageCount: number;
  action: FactoryPlanningUnavailableCorrection;
  boundary: Tc128PlanningCorrectionBoundaryEvidence;
  finalReadiness: FactoryPlanningReadinessResolution;
}

export interface Tc128PlanningCorrectionOrchestrationPolicy extends FactoryPlanningUnavailableCorrectionPolicy {
  captureSnapshot: () => Promise<Tc128PlanningCorrectionBoundarySnapshot>;
  resolveReadiness?: (input: {
    overallTimeoutMs: number;
    pollIntervalMs: number;
    maxTurns?: number;
  }) => Promise<FactoryPlanningReadinessResolution>;
}

const CORRECTION_CASE_IDS = Object.keys(
  TC128_PLANNING_CORRECTION_CASES,
) as Tc128PlanningCorrectionCaseId[];

function correctionCase(caseId: Tc128PlanningCorrectionCaseId): Tc128PlanningCorrectionCase {
  return TC128_PLANNING_CORRECTION_CASES[caseId];
}

function correctionCaseForReadinessError(error: string): Tc128PlanningCorrectionCase | undefined {
  return CORRECTION_CASE_IDS.map(correctionCase).find(
    (candidate) => candidate.readinessError === error,
  );
}

function normalize(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

async function exactVisible(locator: Locator, label: string): Promise<Locator> {
  const visible = locator.filter({ visible: true });
  const count = await visible.count();
  if (count !== 1) {
    throw new Error(
      `TC-128 planning correction requires exactly one visible ${label}; found ${count}.`,
    );
  }
  return visible.first();
}

async function planningRoot(page: Page): Promise<Locator> {
  const planning = await exactVisible(page.getByTestId("factory-planning"), "factory-planning");
  const alerts = planning.getByRole("alert").filter({ visible: true });
  const alertCount = await alerts.count();
  if (alertCount > 0) {
    throw new Error(
      `TC-128 planning correction found ${alertCount} alert${alertCount === 1 ? "" : "s"}: ${normalize((await alerts.allTextContents()).join(" | ")) || "no detail"}`,
    );
  }
  return planning;
}

async function exactMessageCount(planning: Locator, exactMessage: string): Promise<number> {
  return await planning.getByTestId("user-message").evaluateAll((elements, reply) => {
    const normalizeText = (value: string | null | undefined) =>
      value?.replace(/\s+/g, " ").trim() ?? "";
    return elements.filter((element) => {
      const candidates = [element, ...element.querySelectorAll("*")];
      return candidates.some(
        (candidate) =>
          candidate.childElementCount === 0 && normalizeText(candidate.textContent) === reply,
      );
    }).length;
  }, exactMessage);
}

async function readState(page: Page): Promise<CorrectionUiState> {
  const planning = await planningRoot(page);
  const marker = await exactVisible(
    planning.locator(`[data-testid^="${PHASE_PREFIX}"]`),
    "planning phase marker",
  );
  const markerSnapshot = await marker.evaluate((element) => ({
    testId: element.getAttribute("data-testid"),
    text: element.textContent,
  }));
  const testId = markerSnapshot.testId;
  const phase = testId?.slice(PHASE_PREFIX.length);
  if (!PHASES.includes(phase as PlanningPhase)) {
    throw new Error(
      `TC-128 planning correction found an unknown phase marker: ${testId ?? "none"}.`,
    );
  }
  const review = await exactVisible(
    planning.getByRole("button", { name: "Review brief", exact: true }),
    "Review brief button",
  );
  const messageRoot = planning.getByTestId("message-input-root").filter({ visible: true });
  const messageRootCount = await messageRoot.count();
  if (messageRootCount > 1) {
    throw new Error(
      `TC-128 planning correction requires at most one visible message-input-root; found ${messageRootCount}.`,
    );
  }
  const textbox = messageRoot.first().getByRole("textbox", {
    name: "Message agent...",
    exact: true,
  });
  const textboxCount = messageRootCount === 1 ? await textbox.filter({ visible: true }).count() : 0;
  if (textboxCount > 1) {
    throw new Error(
      `TC-128 planning correction requires at most one visible planning composer textbox; found ${textboxCount}.`,
    );
  }
  const correctionReplies = Object.fromEntries(
    await Promise.all(
      CORRECTION_CASE_IDS.map(async (caseId) => [
        caseId,
        await exactMessageCount(planning, correctionCase(caseId).reply),
      ]),
    ),
  ) as Record<Tc128PlanningCorrectionCaseId, number>;
  return {
    phase: phase as PlanningPhase,
    message: normalize(markerSnapshot.text),
    reviewEnabled: await review.isEnabled(),
    inputValue: textboxCount === 1 ? await textbox.inputValue() : null,
    composerEditable: textboxCount === 1 ? await textbox.isEditable() : null,
    correctionReplies,
    totalCorrectionReplies: Object.values(correctionReplies).reduce(
      (total, count) => total + count,
      0,
    ),
    matchingOrdinaryReplies: await exactMessageCount(
      planning,
      FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
    ),
    transcriptMessages: await planning.getByTestId("user-message").count(),
  };
}

function diagnostic(state: CorrectionUiState | null): string {
  return state ? JSON.stringify(state) : "no state observed";
}

function remaining(deadline: number, action: string): number {
  const timeout = deadline - Date.now();
  if (timeout <= 0)
    throw new Error(`TC-128 planning correction deadline expired before ${action}.`);
  return timeout;
}

function requireAggregateCorrectionCount(
  state: CorrectionUiState,
  expected: number,
  context: string,
): void {
  if (state.totalCorrectionReplies !== expected) {
    throw new Error(
      `TC-128 planning correction ${context} has ${state.totalCorrectionReplies} aggregate exact replies; expected ${expected}: ${diagnostic(state)}`,
    );
  }
}

function requireReadyWithoutPriorCorrection(state: CorrectionUiState): void {
  requireAggregateCorrectionCount(state, 0, "ordinary readiness");
  if (state.phase !== "ready_for_review" || !state.reviewEnabled) {
    throw new Error(
      `TC-128 ordinary readiness resolved without a visible ready_for_review state: ${diagnostic(state)}`,
    );
  }
}

async function exactCorrectionComposer(page: Page): Promise<{
  root: Locator;
  textbox: Locator;
}> {
  const planning = await planningRoot(page);
  const root = await exactVisible(
    planning.getByTestId("message-input-root"),
    "owning message-input-root",
  );
  const textbox = await exactVisible(
    root.getByRole("textbox", { name: "Message agent...", exact: true }),
    "planning composer textbox",
  );
  if (!(await textbox.isEditable())) {
    throw new Error("TC-128 planning correction requires an editable planning composer textbox.");
  }
  if ((await textbox.inputValue()) !== "") {
    throw new Error(
      "TC-128 planning correction refuses to overwrite a nonempty planning composer draft.",
    );
  }
  return { root, textbox };
}

async function visibleCorrectionSend(
  root: Locator,
): Promise<ElementHandle<SVGElement | HTMLElement> | null> {
  const send = root
    .getByRole("button", { name: "Send message", exact: true })
    .filter({ visible: true });
  const sendCount = await send.count();
  if (sendCount > 1) {
    throw new Error(
      `TC-128 planning correction requires exactly one visible Send message button in the owning message-input-root; found ${sendCount}.`,
    );
  }
  if (sendCount === 0) return null;
  if (!(await send.first().isEnabled())) {
    throw new Error(
      "TC-128 planning correction requires the owning Send message button to be enabled.",
    );
  }
  const handle = await send.first().elementHandle();
  if (!handle) {
    throw new Error("TC-128 planning correction could not retain the owning Send message button.");
  }
  return handle;
}

export async function requireSameVisibleCorrectionSend(
  root: Locator,
  retained: ElementHandle<SVGElement | HTMLElement>,
): Promise<void> {
  const current = await visibleCorrectionSend(root);
  if (!current) {
    throw new Error(
      "TC-128 planning correction owning Send message button disappeared before click.",
    );
  }
  const same = await retained
    .evaluate((element, candidate) => element === candidate, current)
    .catch(() => false);
  if (!same) {
    throw new Error(
      "TC-128 planning correction owning Send message button was replaced before click.",
    );
  }
}

async function quietRevalidate(input: {
  page: Page;
  deadline: number;
  pollIntervalMs: number;
  correction: Tc128PlanningCorrectionCase;
  expectedTotalReplies: number;
  expectedSelectedReplies: number;
}): Promise<CorrectionUiState & { phase: "ready_for_review" }> {
  const timeout = remaining(input.deadline, "quiet revalidation");
  await input.page.waitForTimeout(Math.min(Math.max(1, input.pollIntervalMs), timeout));
  const state = await readState(input.page);
  requireAggregateCorrectionCount(state, input.expectedTotalReplies, "quiet revalidation");
  if (state.correctionReplies[input.correction.id] !== input.expectedSelectedReplies) {
    throw new Error(
      `TC-128 planning correction quiet revalidation has ${state.correctionReplies[input.correction.id]} ${input.correction.id} replies; expected ${input.expectedSelectedReplies}: ${diagnostic(state)}`,
    );
  }
  if (state.phase !== "ready_for_review" || !state.reviewEnabled) {
    throw new Error(
      `TC-128 planning correction did not remain ready for Review brief: ${diagnostic(state)}`,
    );
  }
  if (state.inputValue !== "") {
    throw new Error(`TC-128 planning correction composer was not cleared: ${diagnostic(state)}`);
  }
  return { ...state, phase: "ready_for_review" };
}

function needsNoCorrection(phase: PlanningPhase): phase is "ready_for_review" | "needs_input" {
  return phase === "ready_for_review" || phase === "needs_input";
}

async function waitForCorrectionEntry(input: {
  page: Page;
  correction: Tc128PlanningCorrectionCase;
  timeoutMs: number;
  pollIntervalMs: number;
}): Promise<CorrectionUiState> {
  const deadline = Date.now() + input.timeoutMs;
  let last: CorrectionUiState | null = null;
  while (Date.now() <= deadline) {
    last = await readState(input.page);
    if (last.totalCorrectionReplies !== 0) {
      throw new Error(
        `TC-128 planning correction transcript already contains ${last.totalCorrectionReplies} aggregate exact correction ${last.totalCorrectionReplies === 1 ? "reply" : "replies"}; refusing to send or edit another.`,
      );
    }
    if (last.phase === "unavailable") {
      requireCorrectionTrigger(last, input.correction);
      return last;
    }
    if (last.phase === "ready_for_review" && last.reviewEnabled) return last;
    if (last.phase === "needs_input") {
      throw new Error(
        `TC-128 planning correction refuses needs_input after an unavailable readiness result: ${diagnostic(last)}`,
      );
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await input.page.waitForTimeout(Math.min(input.pollIntervalMs, remainingMs));
  }
  throw new Error(
    `TC-128 planning correction did not expose the exact unavailable trigger within ${input.timeoutMs}ms; last state: ${diagnostic(last)}`,
  );
}

function noCorrectionResult(
  state: CorrectionUiState,
): Extract<FactoryPlanningUnavailableCorrection, { kind: "not_needed" }> {
  if (!needsNoCorrection(state.phase)) {
    throw new Error(`TC-128 planning correction cannot skip phase ${state.phase}.`);
  }
  return {
    kind: "not_needed",
    caseId: null,
    initialError: null,
    readinessError: null,
    reply: null,
    initialPhase: state.phase,
    postPhase: state.phase,
    beforeCorrectionReplies: state.totalCorrectionReplies,
    afterCorrectionReplies: state.totalCorrectionReplies,
  };
}

function requireCorrectionTrigger(
  state: CorrectionUiState,
  correction: Tc128PlanningCorrectionCase,
): void {
  if (state.phase !== "unavailable") {
    throw new Error(
      `TC-128 planning correction requires unavailable, ready_for_review, or needs_input; observed ${diagnostic(state)}.`,
    );
  }
  if (state.message !== correction.error) {
    throw new Error(
      `TC-128 planning correction refuses an unavailable state that does not match ${correction.id}: ${state.message || "no visible message"}.`,
    );
  }
}

async function prepareCorrection(input: {
  page: Page;
  deadline: number;
  correction: Tc128PlanningCorrectionCase;
  controls: { root: Locator; textbox: Locator };
  pollIntervalMs: number;
  baselineTotalReplies: number;
  baselineSelectedReplies: number;
}): Promise<
  | { raced: Extract<FactoryPlanningUnavailableCorrection, { kind: "raced_ready" }>; send: null }
  | { raced: null; send: ElementHandle<SVGElement | HTMLElement> }
> {
  await input.controls.textbox.fill(input.correction.reply, {
    timeout: remaining(input.deadline, "filling the bounded correction"),
  });
  const revalidate = async (
    context: string,
  ): Promise<Extract<FactoryPlanningUnavailableCorrection, { kind: "raced_ready" }> | null> => {
    const beforeSend = await readState(input.page);
    requireAggregateCorrectionCount(beforeSend, input.baselineTotalReplies, context);
    if (beforeSend.phase === "ready_for_review" && beforeSend.reviewEnabled) {
      if (
        beforeSend.inputValue !== input.correction.reply ||
        beforeSend.composerEditable !== true
      ) {
        throw new Error(
          `TC-128 planning correction refuses to clear a ready-race draft it no longer owns: ${diagnostic(beforeSend)}`,
        );
      }
      await input.controls.textbox.fill("", {
        timeout: remaining(input.deadline, "clearing a raced correction"),
      });
      return {
        kind: "raced_ready",
        caseId: input.correction.id,
        initialError: input.correction.error,
        readinessError: input.correction.readinessError,
        reply: null,
        initialPhase: "unavailable",
        postPhase: beforeSend.phase,
        beforeCorrectionReplies: input.baselineTotalReplies,
        afterCorrectionReplies: input.baselineTotalReplies,
      };
    }
    if (
      beforeSend.phase !== "unavailable" ||
      beforeSend.message !== input.correction.error ||
      beforeSend.inputValue !== input.correction.reply
    ) {
      throw new Error(
        `TC-128 planning correction state changed before send: ${diagnostic(beforeSend)}`,
      );
    }
    return null;
  };

  const racedAfterFill = await revalidate("pre-send revalidation");
  if (racedAfterFill) return { raced: racedAfterFill, send: null };
  let send: ElementHandle<SVGElement | HTMLElement> | null = null;
  while (Date.now() <= input.deadline) {
    const racedWhileWaiting = await revalidate("send-action wait revalidation");
    if (racedWhileWaiting) return { raced: racedWhileWaiting, send: null };
    send = await visibleCorrectionSend(input.controls.root);
    if (send) break;
    const timeout = input.deadline - Date.now();
    if (timeout <= 0) break;
    await input.page.waitForTimeout(Math.min(Math.max(1, input.pollIntervalMs), timeout));
  }
  if (!send) {
    throw new Error(
      "TC-128 planning correction requires exactly one visible Send message button in the owning message-input-root; found 0.",
    );
  }
  const racedBeforeClick = await revalidate("immediate pre-click revalidation");
  if (racedBeforeClick) return { raced: racedBeforeClick, send: null };
  await requireSameVisibleCorrectionSend(input.controls.root, send);
  const sendState = await send
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return {
        connected: element.isConnected,
        visible:
          bounds.width > 0 &&
          bounds.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden",
        enabled:
          !(element instanceof HTMLButtonElement && element.disabled) &&
          element.getAttribute("aria-disabled") !== "true",
      };
    })
    .catch(() => ({ connected: false, visible: false, enabled: false }));
  if (!sendState.connected || !sendState.visible || !sendState.enabled) {
    throw new Error(
      `TC-128 planning correction owning Send message button changed before click: ${JSON.stringify(sendState)}.`,
    );
  }
  return { raced: null, send };
}

function requireNonUnavailableProgress(
  state: CorrectionUiState,
  correction: Tc128PlanningCorrectionCase,
  processingObserved: boolean,
): void {
  if (state.phase !== "unavailable") return;
  if (state.message === correction.error && !processingObserved) return;
  if (state.message === correction.error) {
    throw new Error(
      `TC-128 planning correction repeated the same unavailable error: ${correction.error}`,
    );
  }
  throw new Error(
    `TC-128 planning correction ended in an unrelated unavailable state: ${state.message || "no visible message"}.`,
  );
}

async function waitForCorrectedReady(input: {
  page: Page;
  deadline: number;
  pollIntervalMs: number;
  correction: Tc128PlanningCorrectionCase;
  baselineTotalReplies: number;
  baselineSelectedReplies: number;
}): Promise<Extract<FactoryPlanningUnavailableCorrection, { kind: "corrected" }>> {
  let processingObserved = false;
  let last: CorrectionUiState | null = null;
  while (Date.now() <= input.deadline) {
    last = await readState(input.page);
    if (last.totalCorrectionReplies > input.baselineTotalReplies + 1) {
      throw new Error(`TC-128 planning correction was duplicated: ${diagnostic(last)}`);
    }
    requireNonUnavailableProgress(last, input.correction, processingObserved);
    if (["checking", "working", "ready_for_review"].includes(last.phase)) {
      processingObserved = true;
    }
    if (
      processingObserved &&
      last.phase === "ready_for_review" &&
      last.reviewEnabled &&
      last.inputValue === "" &&
      last.totalCorrectionReplies === input.baselineTotalReplies + 1 &&
      last.correctionReplies[input.correction.id] === input.baselineSelectedReplies + 1
    ) {
      const final = await quietRevalidate({
        page: input.page,
        deadline: input.deadline,
        pollIntervalMs: input.pollIntervalMs,
        correction: input.correction,
        expectedTotalReplies: input.baselineTotalReplies + 1,
        expectedSelectedReplies: input.baselineSelectedReplies + 1,
      });
      return {
        kind: "corrected",
        caseId: input.correction.id,
        initialError: input.correction.error,
        readinessError: input.correction.readinessError,
        reply: input.correction.reply,
        initialPhase: "unavailable",
        postPhase: final.phase,
        beforeCorrectionReplies: input.baselineTotalReplies,
        afterCorrectionReplies: final.totalCorrectionReplies,
      };
    }
    const timeout = input.deadline - Date.now();
    if (timeout <= 0) break;
    await input.page.waitForTimeout(Math.min(input.pollIntervalMs, timeout));
  }
  throw new Error(
    `TC-128 planning correction did not reach fresh ready_for_review before its deadline; last state: ${diagnostic(last)}`,
  );
}

export async function recoverTc128UnavailablePlanning(
  page: Page,
  caseId: Tc128PlanningCorrectionCaseId,
  policy: FactoryPlanningUnavailableCorrectionPolicy = {},
): Promise<FactoryPlanningUnavailableCorrection> {
  const correction = correctionCase(caseId);
  const deadline = Date.now() + (policy.overallTimeoutMs ?? 30 * 60 * 1000);
  const pollIntervalMs = policy.pollIntervalMs ?? 250;
  const initial = await waitForCorrectionEntry({
    page,
    correction,
    timeoutMs: policy.triggerTimeoutMs ?? 10_000,
    pollIntervalMs: policy.triggerPollIntervalMs ?? 250,
  });
  if (initial.phase === "ready_for_review") {
    return {
      kind: "raced_ready",
      caseId,
      initialError: correction.error,
      readinessError: correction.readinessError,
      reply: null,
      initialPhase: "unavailable",
      postPhase: "ready_for_review",
      beforeCorrectionReplies: initial.totalCorrectionReplies,
      afterCorrectionReplies: initial.totalCorrectionReplies,
    };
  }
  requireCorrectionTrigger(initial, correction);

  await policy.onExactTriggerConfirmed?.();
  const revalidated = await readState(page);
  requireAggregateCorrectionCount(revalidated, 0, "trigger revalidation");
  requireCorrectionTrigger(revalidated, correction);

  const controls = await exactCorrectionComposer(page);
  const baselineTotalReplies = revalidated.totalCorrectionReplies;
  const baselineSelectedReplies = revalidated.correctionReplies[caseId];
  const prepared = await prepareCorrection({
    page,
    deadline,
    correction,
    controls,
    pollIntervalMs,
    baselineTotalReplies,
    baselineSelectedReplies,
  });
  if (prepared.raced) return prepared.raced;
  await prepared.send.click({ timeout: remaining(deadline, "sending the bounded correction") });
  return await waitForCorrectedReady({
    page,
    deadline,
    pollIntervalMs,
    correction,
    baselineTotalReplies,
    baselineSelectedReplies,
  });
}

export function validateTc128PlanningCorrectionBoundary(
  before: Tc128PlanningCorrectionBoundarySnapshot,
  after: Tc128PlanningCorrectionBoundarySnapshot,
  mode: Tc128PlanningCorrectionBoundaryEvidence["mode"] = "corrected",
): Tc128PlanningCorrectionBoundaryEvidence {
  for (const key of [
    "intakeId",
    "workspaceId",
    "plannerAgentId",
    "shortGoal",
    "selectedProviderBinding",
  ] as const) {
    if (before[key] !== after[key]) {
      throw new Error(
        `TC-128 planning correction changed ${key}: ${JSON.stringify(before[key])} -> ${JSON.stringify(after[key])}.`,
      );
    }
  }
  if (after.revision < before.revision) {
    throw new Error(
      `TC-128 planning correction regressed intake revision ${before.revision} -> ${after.revision}.`,
    );
  }
  if (
    mode === "not_needed" &&
    (before.revision !== after.revision || before.briefDigest !== after.briefDigest)
  ) {
    throw new Error("TC-128 no-correction planning snapshots changed unexpectedly.");
  }
  if (mode === "corrected" && before.briefDigest === after.briefDigest) {
    throw new Error("TC-128 corrected planning brief digest did not change.");
  }
  return {
    mode,
    intakeId: before.intakeId,
    workspaceId: before.workspaceId,
    plannerAgentId: before.plannerAgentId,
    shortGoal: before.shortGoal,
    selectedProviderBinding: before.selectedProviderBinding,
    beforeRevision: before.revision,
    afterRevision: after.revision,
    beforeBriefDigest: before.briefDigest,
    afterBriefDigest: after.briefDigest,
  };
}

export async function resolveTc128PlanningWithCorrection(
  page: Page,
  policy: Tc128PlanningCorrectionOrchestrationPolicy,
): Promise<Tc128PlanningCorrectionEvidence> {
  const overallTimeoutMs = policy.overallTimeoutMs ?? 30 * 60 * 1000;
  const pollIntervalMs = policy.pollIntervalMs ?? 250;
  const resolveReadiness =
    policy.resolveReadiness ?? ((input) => resolveFactoryPlanningReadiness(page, input));
  let initialReadiness: FactoryPlanningReadinessResolution | null = null;
  let selectedCorrection: Tc128PlanningCorrectionCase | null = null;
  try {
    initialReadiness = await resolveReadiness({ overallTimeoutMs, pollIntervalMs });
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    selectedCorrection = correctionCaseForReadinessError(error.message) ?? null;
    if (!selectedCorrection) throw error;
  }
  if (initialReadiness) {
    const state = await readState(page);
    requireReadyWithoutPriorCorrection(state);
    const before = await policy.captureSnapshot();
    const after = await policy.captureSnapshot();
    return {
      caseId: null,
      trigger: null,
      ordinaryBestJudgmentReplyCount: state.matchingOrdinaryReplies,
      transcriptMessageCount: state.transcriptMessages,
      action: noCorrectionResult(state),
      boundary: validateTc128PlanningCorrectionBoundary(before, after, "not_needed"),
      finalReadiness: initialReadiness,
    };
  }

  if (!selectedCorrection) {
    throw new Error("TC-128 planning correction did not select an exact correction case.");
  }
  let before: Tc128PlanningCorrectionBoundarySnapshot | undefined;
  const action = await recoverTc128UnavailablePlanning(page, selectedCorrection.id, {
    ...policy,
    onExactTriggerConfirmed: async () => {
      before = await policy.captureSnapshot();
    },
  });
  before ??= await policy.captureSnapshot();
  const after = await policy.captureSnapshot();
  const boundary = validateTc128PlanningCorrectionBoundary(
    before,
    after,
    action.kind === "corrected" ? "corrected" : "raced_ready",
  );
  const finalReadiness = await resolveReadiness({
    overallTimeoutMs,
    pollIntervalMs,
    maxTurns: 0,
  });
  if (finalReadiness.turns.length !== 0) {
    throw new Error("TC-128 post-correction readiness unexpectedly sent an ordinary reply.");
  }
  const finalState = await readState(page);
  requireAggregateCorrectionCount(
    finalState,
    action.afterCorrectionReplies,
    "post-correction readiness",
  );
  const expectedSelectedReplies = action.kind === "corrected" ? 1 : 0;
  if (finalState.correctionReplies[selectedCorrection.id] !== expectedSelectedReplies) {
    throw new Error(
      `TC-128 post-correction readiness has ${finalState.correctionReplies[selectedCorrection.id]} ${selectedCorrection.id} replies; expected ${expectedSelectedReplies}: ${diagnostic(finalState)}`,
    );
  }
  if (finalState.phase !== "ready_for_review" || !finalState.reviewEnabled) {
    throw new Error(
      `TC-128 post-correction readiness did not remain ready for Review brief: ${diagnostic(finalState)}`,
    );
  }
  return {
    caseId: selectedCorrection.id,
    trigger: selectedCorrection.readinessError,
    ordinaryBestJudgmentReplyCount: finalState.matchingOrdinaryReplies,
    transcriptMessageCount: finalState.transcriptMessages,
    action,
    boundary,
    finalReadiness,
  };
}
