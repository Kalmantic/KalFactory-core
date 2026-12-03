import type { Locator, Page } from "@playwright/test";

export const FACTORY_PLANNING_BEST_JUDGMENT_REPLY =
  "Use best judgment for all remaining open questions. Record reasonable assumptions, finish the brief, and make it ready for Review brief. Do not start a build.";

const FACTORY_PLANNING_PHASE_PREFIX = "factory-planning-phase-";
const FACTORY_PLANNING_PHASES = [
  "checking",
  "working",
  "needs_input",
  "ready_for_review",
  "unavailable",
] as const;

export type FactoryPlanningPhase = (typeof FACTORY_PLANNING_PHASES)[number];

export interface FactoryPlanningReadinessState {
  phase: FactoryPlanningPhase;
  phaseMessage: string;
  reviewEnabled: boolean;
  skipEnabled: boolean;
  question: string | null;
  composerEditable: boolean;
  inputValue: string;
  matchingUserMessages: number;
}

export interface FactoryPlanningReadinessTurn {
  question: string | null;
  reply: typeof FACTORY_PLANNING_BEST_JUDGMENT_REPLY;
  pre: FactoryPlanningReadinessState;
  post: FactoryPlanningReadinessState;
}

export interface FactoryPlanningReadinessResolution {
  reply: typeof FACTORY_PLANNING_BEST_JUDGMENT_REPLY;
  questions: Array<string | null>;
  turns: FactoryPlanningReadinessTurn[];
  initial: FactoryPlanningReadinessState;
  final: FactoryPlanningReadinessState;
}

export interface FactoryPlanningReadinessPolicy {
  overallTimeoutMs?: number;
  pollIntervalMs?: number;
  maxTurns?: number;
}

interface PlanningSurfaces {
  review: Locator;
  skip: Locator;
  messageRoot: Locator;
  textbox: Locator;
  question: Locator;
  phaseMarker: Locator;
  userMessages: Locator;
}

async function exactVisible(locator: Locator, label: string): Promise<Locator> {
  const visible = locator.filter({ visible: true });
  const count = await visible.count();
  if (count !== 1) {
    throw new Error(`Factory planning requires exactly one visible ${label}; found ${count}.`);
  }
  return visible.first();
}

async function planningSurfaces(page: Page): Promise<PlanningSurfaces> {
  const planning = await exactVisible(page.getByTestId("factory-planning"), "factory-planning");
  const review = await exactVisible(
    planning.getByRole("button", { name: "Review brief", exact: true }),
    "Review brief button",
  );
  const skip = await exactVisible(
    planning.getByTestId("factory-skip-and-build"),
    "skip/build button",
  );
  const messageRoot = await exactVisible(
    planning.getByTestId("message-input-root"),
    "message-input-root",
  );
  const textbox = await exactVisible(
    messageRoot.getByRole("textbox", { name: "Message agent...", exact: true }),
    "planning composer textbox",
  );
  const alerts = planning.getByRole("alert").filter({ visible: true });
  const alertCount = await alerts.count();
  if (alertCount > 0) {
    const messages = (await alerts.allTextContents())
      .map((message) => message.trim())
      .filter(Boolean);
    throw new Error(
      `Factory planning surfaced ${alertCount} alert${alertCount === 1 ? "" : "s"}: ${messages.join(" | ") || "no detail"}`,
    );
  }
  const question = planning
    .getByLabel("Current planning question", { exact: true })
    .filter({ visible: true });
  const questionCount = await question.count();
  if (questionCount > 1) {
    throw new Error(
      `Factory planning requires at most one visible Current planning question; found ${questionCount}.`,
    );
  }
  const phaseMarker = await exactVisible(
    planning.locator(`[data-testid^="${FACTORY_PLANNING_PHASE_PREFIX}"]`),
    "planning phase marker",
  );
  return {
    review,
    skip,
    messageRoot,
    textbox,
    question,
    phaseMarker,
    userMessages: planning.getByTestId("user-message"),
  };
}

async function exactPlanningSendButton(messageRoot: Locator): Promise<Locator> {
  const visible = messageRoot
    .getByRole("button", { name: "Send message", exact: true })
    .filter({ visible: true });
  const count = await visible.count();
  if (count !== 1) {
    throw new Error(
      `Factory planning requires exactly one visible Send message button in the owning message-input-root; found ${count}.`,
    );
  }
  const send = visible.first();
  if (!(await send.isEnabled())) {
    throw new Error(
      "Factory planning requires the visible Send message button in the owning message-input-root to be enabled.",
    );
  }
  return send;
}

function normalizeVisibleText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

async function exactReplyMessageCount(messages: Locator): Promise<number> {
  return await messages.evaluateAll((elements, reply) => {
    const normalize = (value: string | null | undefined) =>
      value?.replace(/\s+/g, " ").trim() ?? "";
    return elements.filter((element) => {
      const candidates = [element, ...element.querySelectorAll("*")];
      return candidates.some(
        (candidate) =>
          candidate.childElementCount === 0 && normalize(candidate.textContent) === reply,
      );
    }).length;
  }, FACTORY_PLANNING_BEST_JUDGMENT_REPLY);
}

async function planningState(page: Page): Promise<FactoryPlanningReadinessState> {
  const surfaces = await planningSurfaces(page);
  const phaseTestId = await surfaces.phaseMarker.getAttribute("data-testid");
  const phase = phaseTestId?.slice(FACTORY_PLANNING_PHASE_PREFIX.length);
  if (!FACTORY_PLANNING_PHASES.includes(phase as FactoryPlanningPhase)) {
    throw new Error(
      `Factory planning exposed an unknown phase marker: ${phaseTestId ?? "missing data-testid"}.`,
    );
  }
  const reviewEnabled = await surfaces.review.isEnabled();
  const skipEnabled = await surfaces.skip.isEnabled();
  const composerEditable = await surfaces.textbox.isEditable();
  const inputValue = await surfaces.textbox.inputValue();
  const matchingUserMessages = await exactReplyMessageCount(surfaces.userMessages);
  const questionTexts = await surfaces.question.allTextContents();
  return {
    phase: phase as FactoryPlanningPhase,
    phaseMessage: normalizeVisibleText(await surfaces.phaseMarker.textContent()),
    reviewEnabled,
    skipEnabled,
    question: normalizeVisibleText(questionTexts[0]) || null,
    composerEditable,
    inputValue,
    matchingUserMessages,
  };
}

function stateDiagnostic(state: FactoryPlanningReadinessState | null): string {
  return state ? JSON.stringify(state) : "no state observed";
}

function requireReplyCount(
  state: FactoryPlanningReadinessState,
  expected: number,
  context: string,
): void {
  if (state.matchingUserMessages !== expected) {
    throw new Error(
      `Factory planning ${context} has ${state.matchingUserMessages} exact replies; expected ${expected}: ${stateDiagnostic(state)}`,
    );
  }
}

function remainingActionTimeout(deadline: number, context: string): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error(`Factory planning deadline expired before ${context}.`);
  }
  return remaining;
}

async function revalidateSettledReply(input: {
  page: Page;
  deadline: number;
  pollIntervalMs: number;
  expectedReplies: number;
  turn: number;
}): Promise<FactoryPlanningReadinessState> {
  const remaining = remainingActionTimeout(
    input.deadline,
    `quiet revalidation after reply ${input.turn}`,
  );
  await input.page.waitForTimeout(Math.min(Math.max(1, input.pollIntervalMs), remaining));
  const revalidated = await planningState(input.page);
  requireReplyCount(revalidated, input.expectedReplies, `post reply ${input.turn}`);
  return revalidated;
}

async function waitForState(input: {
  page: Page;
  deadline: number;
  pollIntervalMs: number;
  description: string;
  predicate: (state: FactoryPlanningReadinessState) => boolean;
}): Promise<FactoryPlanningReadinessState> {
  let last: FactoryPlanningReadinessState | null = null;
  while (Date.now() <= input.deadline) {
    last = await planningState(input.page);
    if (input.predicate(last)) return last;
    const remaining = input.deadline - Date.now();
    if (remaining <= 0) break;
    await input.page.waitForTimeout(Math.min(input.pollIntervalMs, remaining));
  }
  throw new Error(`${input.description}; last state: ${stateDiagnostic(last)}`);
}

function planningStateIsReady(state: FactoryPlanningReadinessState): boolean {
  return state.phase === "ready_for_review" && state.reviewEnabled;
}

function planningStateIsReplyable(state: FactoryPlanningReadinessState): boolean {
  return state.phase === "needs_input" && state.skipEnabled && state.composerEditable;
}

function requireAvailablePlanning(state: FactoryPlanningReadinessState): void {
  if (state.phase !== "unavailable") return;
  throw new Error(
    `Factory planning is unavailable: ${state.phaseMessage || "No visible status detail was provided."}`,
  );
}

async function waitForReadyOrNeedsInput(input: {
  page: Page;
  deadline: number;
  pollIntervalMs: number;
  description: string;
}): Promise<FactoryPlanningReadinessState> {
  return await waitForState({
    ...input,
    predicate: (state) => {
      requireAvailablePlanning(state);
      return planningStateIsReady(state) || planningStateIsReplyable(state);
    },
  });
}

function requireReplyable(state: FactoryPlanningReadinessState): string | null {
  requireAvailablePlanning(state);
  if (state.phase !== "needs_input") {
    throw new Error(
      `Factory planning may reply only to needs_input; observed ${stateDiagnostic(state)}.`,
    );
  }
  if (!state.skipEnabled) {
    throw new Error(
      `Factory planning is idle but skip/build is disabled: ${stateDiagnostic(state)}`,
    );
  }
  if (!state.composerEditable) {
    throw new Error(
      `Factory planning question has no editable composer: ${stateDiagnostic(state)}`,
    );
  }
  return state.question;
}

function resolution(
  initial: FactoryPlanningReadinessState,
  final: FactoryPlanningReadinessState,
  turns: FactoryPlanningReadinessTurn[],
): FactoryPlanningReadinessResolution {
  return {
    reply: FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
    questions: turns.map((turn) => turn.question),
    turns,
    initial,
    final,
  };
}

export async function resolveFactoryPlanningReadiness(
  page: Page,
  policy: FactoryPlanningReadinessPolicy = {},
): Promise<FactoryPlanningReadinessResolution> {
  const deadline = Date.now() + (policy.overallTimeoutMs ?? 30 * 60 * 1000);
  const pollIntervalMs = policy.pollIntervalMs ?? 250;
  const initial = await waitForReadyOrNeedsInput({
    page,
    deadline,
    pollIntervalMs,
    description: "Factory planning did not become ready or replyable",
  });
  if (planningStateIsReady(initial)) return resolution(initial, initial, []);

  const turns: FactoryPlanningReadinessTurn[] = [];
  const maxTurns = policy.maxTurns ?? 10;
  for (let index = 0; index < maxTurns; index += 1) {
    const pre =
      index === 0
        ? initial
        : await waitForReadyOrNeedsInput({
            page,
            deadline,
            pollIntervalMs,
            description: `Factory planning did not settle before reply ${index + 1}`,
          });
    if (planningStateIsReady(pre)) return resolution(initial, pre, turns);
    const question = requireReplyable(pre);
    const surfaces = await planningSurfaces(page);
    const baselineMessages = pre.matchingUserMessages;
    await surfaces.textbox.fill(FACTORY_PLANNING_BEST_JUDGMENT_REPLY, {
      timeout: remainingActionTimeout(deadline, `filling reply ${index + 1}`),
    });

    const beforeSend = await planningState(page);
    if (beforeSend.phase === "ready_for_review") {
      await surfaces.textbox.fill("", {
        timeout: remainingActionTimeout(deadline, `clearing raced reply ${index + 1}`),
      });
      const final = await waitForReadyOrNeedsInput({
        page,
        deadline,
        pollIntervalMs,
        description: `Factory planning did not enable Review after readiness won reply ${index + 1}`,
      });
      requireReplyCount(final, baselineMessages, "readiness race");
      if (planningStateIsReady(final)) return resolution(initial, final, turns);
      throw new Error(
        `Factory planning returned to needs_input after readiness won reply ${index + 1}: ${stateDiagnostic(final)}`,
      );
    }
    requireReplyable(beforeSend);
    if (beforeSend.inputValue !== FACTORY_PLANNING_BEST_JUDGMENT_REPLY) {
      throw new Error(
        `Factory planning composer changed before reply ${index + 1} could be sent: ${stateDiagnostic(beforeSend)}`,
      );
    }
    const send = await exactPlanningSendButton(surfaces.messageRoot);
    await send.click({
      timeout: remainingActionTimeout(deadline, `sending reply ${index + 1}`),
    });

    let processingObserved = false;
    const acknowledged = await waitForState({
      page,
      deadline,
      pollIntervalMs,
      description: `Factory planning did not acknowledge reply ${index + 1}`,
      predicate: (state) => {
        requireAvailablePlanning(state);
        if (
          state.phase === "checking" ||
          state.phase === "working" ||
          state.phase === "ready_for_review" ||
          !state.skipEnabled
        ) {
          processingObserved = true;
        }
        if (state.matchingUserMessages > baselineMessages + 1) {
          throw new Error(
            `Factory planning duplicated reply ${index + 1}: ${stateDiagnostic(state)}`,
          );
        }
        return (
          processingObserved &&
          state.inputValue === "" &&
          state.matchingUserMessages === baselineMessages + 1
        );
      },
    });

    const post =
      planningStateIsReady(acknowledged) || planningStateIsReplyable(acknowledged)
        ? acknowledged
        : await waitForReadyOrNeedsInput({
            page,
            deadline,
            pollIntervalMs,
            description: `Factory planning made no fresh progress after question ${index + 1}`,
          });
    requireReplyCount(post, baselineMessages + 1, `settled reply ${index + 1}`);
    const revalidatedPost = await revalidateSettledReply({
      page,
      deadline,
      pollIntervalMs,
      expectedReplies: baselineMessages + 1,
      turn: index + 1,
    });
    requireAvailablePlanning(revalidatedPost);
    if (!planningStateIsReady(revalidatedPost) && !planningStateIsReplyable(revalidatedPost)) {
      throw new Error(
        `Factory planning did not remain settled after reply ${index + 1}: ${stateDiagnostic(revalidatedPost)}`,
      );
    }
    if (
      revalidatedPost.phase === "needs_input" &&
      question !== null &&
      revalidatedPost.question === question
    ) {
      throw new Error(
        `Factory planning repeated the unchanged question after reply ${index + 1}: ${question}`,
      );
    }
    turns.push({
      question,
      reply: FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
      pre,
      post: revalidatedPost,
    });
    if (planningStateIsReady(revalidatedPost)) return resolution(initial, revalidatedPost, turns);
  }

  const final = await planningState(page);
  throw new Error(
    `Factory planning exceeded the ${maxTurns}-question readiness bound: ${JSON.stringify({ questions: turns.map((turn) => turn.question), final })}`,
  );
}
