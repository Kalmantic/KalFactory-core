import { expect, test } from "@playwright/test";
import {
  recoverTc128UnavailablePlanning,
  requireSameVisibleCorrectionSend,
  resolveTc128PlanningWithCorrection,
  TC128_PLANNING_CORRECTION_CASES,
  type Tc128PlanningCorrectionCaseId,
  validateTc128PlanningCorrectionBoundary,
} from "./factory-planning-unavailable-correction";
import {
  FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
  type FactoryPlanningReadinessResolution,
} from "./factory-planning-readiness";

type FixtureMode =
  | "success"
  | "delayed-processing"
  | "repeat"
  | "stuck"
  | "duplicate"
  | "unrelated"
  | "ready"
  | "needs_input";

const FIT_CORRECTION = TC128_PLANNING_CORRECTION_CASES.direction_a_fit;
const DIRECTION_B_FIT_CORRECTION = TC128_PLANNING_CORRECTION_CASES.direction_b_fit;
const PRODUCT_SYSTEM_CORRECTION = TC128_PLANNING_CORRECTION_CASES.product_system_shape;

test("owns the exact three-case correction catalog", () => {
  expect(Object.keys(TC128_PLANNING_CORRECTION_CASES)).toEqual([
    "direction_a_fit",
    "direction_b_fit",
    "product_system_shape",
  ]);
  expect(FIT_CORRECTION.reason).toBe(
    "Direction A fit must substantively explain why Direction A fits.",
  );
  expect(FIT_CORRECTION.error).toBe(
    "Keep planning before review. Direction A fit must substantively explain why Direction A fits.",
  );
  expect(DIRECTION_B_FIT_CORRECTION).toEqual({
    id: "direction_b_fit",
    reason: "Direction B fit must substantively explain why Direction B fits.",
    error:
      "Keep planning before review. Direction B fit must substantively explain why Direction B fits.",
    readinessError:
      "Factory planning is unavailable: Keep planning before review. Direction B fit must substantively explain why Direction B fits.",
    reply:
      "Revise only Direction B fit. Include at least one exact distinctive word copied from Direction B's concrete name. Do not change the goal, alternatives, tradeoffs, selected direction, local-only delivery authority, or any other brief content. Do not start a build.",
  });
  expect(PRODUCT_SYSTEM_CORRECTION.reply).toBe(
    'Revise only the Product system line so it begins "Build a product-specific system" with no modifier between "product-specific" and "system", then describe the original audience and job. Preserve the original goal, two alternatives and tradeoffs, selected direction, axes, local-only authority, and all other brief content. Do not start a build.',
  );
});

async function mountFixture(
  page: import("@playwright/test").Page,
  mode: FixtureMode,
  options: {
    sendButtons?: number;
    sendDisabled?: boolean;
    sendDelayMs?: number;
    sendTransition?: "remove" | "replace";
    readyOnFillDelayMs?: number;
    operatorDraftOnReady?: string;
    readonly?: boolean;
    existingCorrection?: boolean;
    existingCorrectionCaseId?: Tc128PlanningCorrectionCaseId;
    correctionCaseId?: Tc128PlanningCorrectionCaseId;
    postCorrectionCaseId?: Tc128PlanningCorrectionCaseId;
    injectCorrectionOnFillCaseId?: Tc128PlanningCorrectionCaseId;
    draft?: string;
  } = {},
) {
  const correction = TC128_PLANNING_CORRECTION_CASES[options.correctionCaseId ?? "direction_a_fit"];
  let initialPhase = "unavailable";
  if (mode === "ready") initialPhase = "ready_for_review";
  if (mode === "needs_input") initialPhase = "needs_input";
  const initialMessage =
    mode === "unrelated" ? "A different planning contract failed." : correction.error;
  const postCorrectionError = options.postCorrectionCaseId
    ? TC128_PLANNING_CORRECTION_CASES[options.postCorrectionCaseId].error
    : null;
  await page.setContent(`
    <main data-testid="factory-planning">
      <div id="phase" data-testid="factory-planning-phase-${initialPhase}">${initialMessage}</div>
      <button id="review" ${initialPhase === "ready_for_review" ? "" : "disabled"}>Review brief</button>
      <div data-testid="messages"></div>
      <div data-testid="message-input-root">
        <textarea aria-label="Message agent..." ${options.readonly ? "readonly" : ""}></textarea>
        <div data-testid="send-slot"></div>
      </div>
    </main>
    <div data-testid="message-input-root">
      <textarea aria-label="Message agent...">outside decoy</textarea>
      <button type="button">Send message</button>
    </div>
    <script>
      const mode = ${JSON.stringify(mode)};
      const selectedError = ${JSON.stringify(correction.error)};
      const postCorrectionError = ${JSON.stringify(postCorrectionError)};
      const root = document.querySelector('[data-testid="factory-planning"]');
      const phase = root.querySelector('#phase');
      const review = root.querySelector('#review');
      const textbox = root.querySelector('textarea');
      const messages = root.querySelector('[data-testid="messages"]');
      const sendSlot = root.querySelector('[data-testid="send-slot"]');
      root.dataset.sendClicks = '0';
      const sendButtonCount = ${JSON.stringify(options.sendButtons ?? 1)};
      const sendDisabled = ${JSON.stringify(options.sendDisabled ?? false)};
      const sendDelayMs = ${JSON.stringify(options.sendDelayMs ?? 0)};
      const sendTransition = ${JSON.stringify(options.sendTransition ?? null)};
      const readyOnFillDelayMs = ${JSON.stringify(options.readyOnFillDelayMs ?? null)};
      const operatorDraftOnReady = ${JSON.stringify(options.operatorDraftOnReady ?? null)};
      const injectedReply = ${JSON.stringify(
        options.injectCorrectionOnFillCaseId
          ? TC128_PLANNING_CORRECTION_CASES[options.injectCorrectionOnFillCaseId].reply
          : null,
      )};
      const appendInjectedReply = () => {
        if (injectedReply) {
          if (!textbox.value || messages.querySelector('[data-injected-correction]')) return;
          const message = document.createElement('div');
          message.dataset.testid = 'user-message';
          message.dataset.injectedCorrection = 'true';
          message.textContent = injectedReply;
          messages.append(message);
        }
      };
      const sendMessage = () => {
        root.dataset.sendClicks = String(Number(root.dataset.sendClicks) + 1);
        const message = document.createElement('div');
        message.dataset.testid = 'user-message';
        message.textContent = textbox.value;
        messages.append(message);
        textbox.value = '';
        sendSlot.replaceChildren();
        const beginProcessing = () => {
          phase.dataset.testid = 'factory-planning-phase-working';
          phase.textContent = 'Checking planning progress…';
          if (mode === 'stuck') return;
          setTimeout(() => {
            if (mode === 'repeat') {
              phase.dataset.testid = 'factory-planning-phase-unavailable';
              phase.textContent = selectedError;
              return;
            }
            if (postCorrectionError) {
              phase.dataset.testid = 'factory-planning-phase-unavailable';
              phase.textContent = postCorrectionError;
              return;
            }
            phase.dataset.testid = 'factory-planning-phase-ready_for_review';
            phase.textContent = 'Ready for Review brief';
            review.disabled = false;
          }, mode === 'repeat' || mode === 'delayed-processing' ? 30 : 5);
        };
        if (mode === 'delayed-processing') setTimeout(beginProcessing, 20);
        else beginProcessing();
        if (mode === 'duplicate') {
          setTimeout(() => messages.append(message.cloneNode(true)), 12);
        }
      };
      const renderSendButtons = () => {
        sendSlot.replaceChildren();
        if (!textbox.value) return;
        for (let index = 0; index < sendButtonCount; index += 1) {
          const send = document.createElement('button');
          send.type = 'button';
          send.textContent = 'Send message';
          send.disabled = sendDisabled;
          send.addEventListener('click', sendMessage);
          sendSlot.append(send);
          if (sendTransition && index === 0) {
            send.addEventListener('pointerover', () => {
              if (!send.isConnected) return;
              if (sendTransition === 'remove') send.remove();
              if (sendTransition === 'replace') {
                const replacement = send.cloneNode(true);
                send.replaceWith(replacement);
              }
            }, { once: true });
          }
        }
      };
      let sendTimer;
      textbox.addEventListener('input', () => {
        appendInjectedReply();
        clearTimeout(sendTimer);
        sendSlot.replaceChildren();
        if (!textbox.value) return;
        if (readyOnFillDelayMs !== null) {
          const makeReady = () => {
            if (operatorDraftOnReady !== null) textbox.value = operatorDraftOnReady;
            phase.dataset.testid = 'factory-planning-phase-ready_for_review';
            phase.textContent = 'Ready for Review brief';
            review.disabled = false;
          };
          if (readyOnFillDelayMs === 0) makeReady();
          else setTimeout(makeReady, readyOnFillDelayMs);
        }
        if (sendDelayMs > 0) sendTimer = setTimeout(renderSendButtons, sendDelayMs);
        else renderSendButtons();
      });
    </script>
  `);
  const planning = page.getByTestId("factory-planning");
  if (options.existingCorrection) {
    await planning.getByTestId("messages").evaluate((messages, reply) => {
      const message = document.createElement("div");
      message.dataset.testid = "user-message";
      message.textContent = reply;
      messages.append(message);
    }, correction.reply);
  }
  if (options.existingCorrectionCaseId) {
    await planning.getByTestId("messages").evaluate((messages, reply) => {
      const message = document.createElement("div");
      message.dataset.testid = "user-message";
      message.textContent = reply;
      messages.append(message);
    }, TC128_PLANNING_CORRECTION_CASES[options.existingCorrectionCaseId].reply);
  }
  if (options.draft !== undefined) {
    await planning
      .getByRole("textbox", { name: "Message agent...", exact: true })
      .fill(options.draft);
  }
}

async function mountRealReadinessCorrectionFixture(
  page: import("@playwright/test").Page,
  caseId: Tc128PlanningCorrectionCaseId = "direction_a_fit",
): Promise<void> {
  const correctionCase = TC128_PLANNING_CORRECTION_CASES[caseId];
  await page.setContent(`
    <main data-testid="factory-planning">
      <div data-testid="factory-planning-phase-needs_input">
        Reply below, or choose Skip remaining questions and build.
      </div>
      <p aria-label="Current planning question">Choose the product direction.</p>
      <button id="review" disabled>Review brief</button>
      <button data-testid="factory-skip-and-build">Skip remaining questions and build</button>
      <div data-testid="messages"></div>
      <div data-testid="message-input-root">
        <textarea aria-label="Message agent..."></textarea>
        <div data-testid="send-slot"></div>
      </div>
    </main>
  `);
  await page.evaluate(
    ({ correction, error, ordinaryReply }) => {
      const planning = document.querySelector<HTMLElement>('[data-testid="factory-planning"]');
      const phase = planning?.querySelector<HTMLElement>(
        '[data-testid^="factory-planning-phase-"]',
      );
      const question = planning?.querySelector<HTMLElement>(
        '[aria-label="Current planning question"]',
      );
      const review = planning?.querySelector<HTMLButtonElement>("#review");
      const skip = planning?.querySelector<HTMLButtonElement>(
        '[data-testid="factory-skip-and-build"]',
      );
      const messages = planning?.querySelector<HTMLElement>('[data-testid="messages"]');
      const textbox = planning?.querySelector<HTMLTextAreaElement>(
        '[aria-label="Message agent..."]',
      );
      const sendSlot = planning?.querySelector<HTMLElement>(
        '[data-testid="message-input-root"] [data-testid="send-slot"]',
      );
      if (!phase || !question || !review || !skip || !messages || !textbox || !sendSlot) {
        throw new Error("Combined planning fixture is incomplete");
      }
      const setPhase = (
        value: "needs_input" | "working" | "unavailable" | "ready_for_review",
        text: string,
      ) => {
        phase.dataset.testid = `factory-planning-phase-${value}`;
        phase.textContent = text;
      };
      const sendMessage = () => {
        const value = textbox.value;
        const message = document.createElement("div");
        message.dataset.testid = "user-message";
        message.textContent = value;
        messages.append(message);
        textbox.value = "";
        sendSlot.replaceChildren();
        skip.disabled = true;
        question.hidden = true;
        setPhase("working", "Checking planning progress…");
        setTimeout(() => {
          skip.disabled = false;
          if (value === ordinaryReply) {
            setPhase("unavailable", error);
            return;
          }
          if (value === correction) {
            review.disabled = false;
            setPhase("ready_for_review", "Ready for Review brief");
          }
        }, 10);
      };
      textbox.addEventListener("input", () => {
        sendSlot.replaceChildren();
        if (!textbox.value) return;
        const send = document.createElement("button");
        send.type = "button";
        send.textContent = "Send message";
        send.addEventListener("click", sendMessage);
        sendSlot.append(send);
      });
    },
    {
      correction: correctionCase.reply,
      error: correctionCase.error,
      ordinaryReply: FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
    },
  );
}

function readyResolution(): FactoryPlanningReadinessResolution {
  const state = {
    phase: "ready_for_review" as const,
    phaseMessage: "Ready for Review brief",
    reviewEnabled: true,
    skipEnabled: true,
    question: null,
    composerEditable: true,
    inputValue: "",
    matchingUserMessages: 0,
  };
  return {
    reply: FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
    questions: [],
    turns: [],
    initial: state,
    final: state,
  };
}

function boundarySnapshot(
  overrides: Partial<{
    intakeId: string;
    workspaceId: string;
    plannerAgentId: string;
    shortGoal: string;
    selectedProviderBinding: string;
    revision: number;
    briefDigest: string;
  }> = {},
) {
  return {
    intakeId: "intake_1",
    workspaceId: "workspace_1",
    plannerAgentId: "agent_1",
    shortGoal: "Build the lesson preparation product.",
    selectedProviderBinding: "opencode/opencode-go/gpt-6-luna",
    revision: 4,
    briefDigest: "before",
    ...overrides,
  };
}

async function setPlanningPhase(
  page: import("@playwright/test").Page,
  phase: "checking" | "working" | "needs_input" | "ready_for_review" | "unavailable",
  message: string,
): Promise<void> {
  await page.getByTestId("factory-planning").evaluate(
    (planning, input) => {
      const marker = planning.querySelector('[data-testid^="factory-planning-phase-"]');
      const review = planning.querySelector<HTMLButtonElement>("#review");
      if (!marker || !review) throw new Error("Planning fixture is incomplete");
      marker.setAttribute("data-testid", `factory-planning-phase-${input.phase}`);
      marker.textContent = input.message;
      review.disabled = input.phase !== "ready_for_review";
    },
    { phase, message },
  );
}

async function appendPlanningMessage(
  page: import("@playwright/test").Page,
  text: string,
): Promise<void> {
  await page
    .getByTestId("factory-planning")
    .getByTestId("messages")
    .evaluate((messages, value) => {
      const message = document.createElement("div");
      message.dataset.testid = "user-message";
      message.textContent = value;
      messages.append(message);
    }, text);
}

test("sends one bounded correction and requires fresh quiet Review readiness", async ({ page }) => {
  await mountFixture(page, "success");
  const planning = page.getByTestId("factory-planning");
  await expect(
    planning.getByRole("button", { name: "Send message", exact: true }).filter({ visible: true }),
  ).toHaveCount(0);

  const result = await recoverTc128UnavailablePlanning(page, "direction_a_fit", {
    overallTimeoutMs: 500,
    pollIntervalMs: 20,
  });

  expect(result).toEqual({
    kind: "corrected",
    caseId: "direction_a_fit",
    initialError: FIT_CORRECTION.error,
    readinessError: FIT_CORRECTION.readinessError,
    reply: FIT_CORRECTION.reply,
    initialPhase: "unavailable",
    postPhase: "ready_for_review",
    beforeCorrectionReplies: 0,
    afterCorrectionReplies: 1,
  });
  await expect(page.locator('body > [data-testid="message-input-root"] textarea')).toHaveValue(
    "outside decoy",
  );
  await expect(planning).toHaveAttribute("data-send-clicks", "1");
});

test("sends the exact Product system correction once and reaches ready", async ({ page }) => {
  await mountFixture(page, "success", { correctionCaseId: "product_system_shape" });

  const result = await recoverTc128UnavailablePlanning(page, "product_system_shape", {
    overallTimeoutMs: 500,
    pollIntervalMs: 20,
  });

  expect(result).toEqual({
    kind: "corrected",
    caseId: "product_system_shape",
    initialError: PRODUCT_SYSTEM_CORRECTION.error,
    readinessError: PRODUCT_SYSTEM_CORRECTION.readinessError,
    reply: PRODUCT_SYSTEM_CORRECTION.reply,
    initialPhase: "unavailable",
    postPhase: "ready_for_review",
    beforeCorrectionReplies: 0,
    afterCorrectionReplies: 1,
  });
  await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveText(
    PRODUCT_SYSTEM_CORRECTION.reply,
  );
});

test("sends the exact Direction B fit correction once and reaches ready", async ({ page }) => {
  await mountFixture(page, "success", { correctionCaseId: "direction_b_fit" });

  const result = await recoverTc128UnavailablePlanning(page, "direction_b_fit", {
    overallTimeoutMs: 500,
    pollIntervalMs: 20,
  });

  expect(result).toEqual({
    kind: "corrected",
    caseId: "direction_b_fit",
    initialError: DIRECTION_B_FIT_CORRECTION.error,
    readinessError: DIRECTION_B_FIT_CORRECTION.readinessError,
    reply: DIRECTION_B_FIT_CORRECTION.reply,
    initialPhase: "unavailable",
    postPhase: "ready_for_review",
    beforeCorrectionReplies: 0,
    afterCorrectionReplies: 1,
  });
  await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveText(
    DIRECTION_B_FIT_CORRECTION.reply,
  );
});

test("waits through the post-click stale unavailable paint before processing", async ({ page }) => {
  await mountFixture(page, "delayed-processing");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 500,
      pollIntervalMs: 5,
    }),
  ).resolves.toMatchObject({
    kind: "corrected",
    caseId: "direction_a_fit",
    beforeCorrectionReplies: 0,
    afterCorrectionReplies: 1,
  });
});

test("a settled ready race sends nothing", async ({ page }) => {
  await mountFixture(page, "ready");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).resolves.toMatchObject({ kind: "raced_ready", reply: null });
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("needs_input after an unavailable readiness result fails without sending", async ({
  page,
}) => {
  await mountFixture(page, "needs_input");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/refuses needs_input after an unavailable readiness result/i);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("rejects an unrelated unavailable state without sending", async ({ page }) => {
  await mountFixture(page, "unrelated");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/does not match direction_a_fit/i);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("rejects a known but mismatched unavailable case without sending", async ({ page }) => {
  await mountFixture(page, "success", { correctionCaseId: "product_system_shape" });
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/does not match direction_a_fit/i);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("rejects Direction A when recovery expects the Direction B case", async ({ page }) => {
  await mountFixture(page, "success", { correctionCaseId: "direction_a_fit" });
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_b_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/does not match direction_b_fit/i);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("refuses a second correction across reload without changing the existing draft", async ({
  page,
}) => {
  const draft = "Keep this operator draft unchanged.";
  await mountFixture(page, "success", { existingCorrection: true, draft });
  const planning = page.getByTestId("factory-planning");

  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/transcript already contains 1 aggregate exact correction reply/i);
  await expect(planning.getByTestId("user-message")).toHaveCount(1);
  await expect(
    planning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(draft);
});

test("an opposite-case prior correction consumes the aggregate budget", async ({ page }) => {
  const draft = "Do not overwrite this draft.";
  await mountFixture(page, "success", {
    existingCorrectionCaseId: "product_system_shape",
    draft,
  });
  const planning = page.getByTestId("factory-planning");

  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/1 aggregate exact correction reply/i);
  await expect(planning.getByTestId("user-message")).toHaveText(PRODUCT_SYSTEM_CORRECTION.reply);
  await expect(
    planning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(draft);
});

test("an opposite-case reply arriving during fill blocks the send and preserves the draft", async ({
  page,
}) => {
  await mountFixture(page, "success", {
    injectCorrectionOnFillCaseId: "product_system_shape",
  });
  const planning = page.getByTestId("factory-planning");
  const textbox = planning.getByRole("textbox", {
    name: "Message agent...",
    exact: true,
  });

  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/pre-send revalidation has 1 aggregate exact replies; expected 0/i);
  await expect(planning.getByTestId("user-message")).toHaveText(PRODUCT_SYSTEM_CORRECTION.reply);
  await expect(textbox).toHaveValue(FIT_CORRECTION.reply);
  await expect(planning).toHaveAttribute("data-send-clicks", "0");
  await expect(planning.getByTestId(`factory-planning-phase-unavailable`)).toHaveText(
    FIT_CORRECTION.error,
  );
});

test("a prior Direction A correction consumes the Direction B aggregate budget", async ({
  page,
}) => {
  const draft = "Keep the Direction B operator draft.";
  await mountFixture(page, "success", {
    correctionCaseId: "direction_b_fit",
    existingCorrectionCaseId: "direction_a_fit",
    draft,
  });
  const planning = page.getByTestId("factory-planning");

  await expect(
    recoverTc128UnavailablePlanning(page, "direction_b_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/1 aggregate exact correction reply/i);
  await expect(planning.getByTestId("user-message")).toHaveText(FIT_CORRECTION.reply);
  await expect(
    planning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(draft);
  await expect(planning).toHaveAttribute("data-send-clicks", "0");
});

test("an injected opposite correction blocks Direction B before send", async ({ page }) => {
  await mountFixture(page, "success", {
    correctionCaseId: "direction_b_fit",
    injectCorrectionOnFillCaseId: "product_system_shape",
  });
  const planning = page.getByTestId("factory-planning");

  await expect(
    recoverTc128UnavailablePlanning(page, "direction_b_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/pre-send revalidation has 1 aggregate exact replies; expected 0/i);
  await expect(planning.getByTestId("user-message")).toHaveText(PRODUCT_SYSTEM_CORRECTION.reply);
  await expect(
    planning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(DIRECTION_B_FIT_CORRECTION.reply);
  await expect(planning).toHaveAttribute("data-send-clicks", "0");
});

test("refuses to overwrite a nonempty composer draft", async ({ page }) => {
  const draft = "An operator is still composing this message.";
  await mountFixture(page, "success", { draft });
  const textbox = page
    .getByTestId("factory-planning")
    .getByRole("textbox", { name: "Message agent...", exact: true });
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/refuses to overwrite a nonempty planning composer draft/i);
  await expect(textbox).toHaveValue(draft);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("rejects repeated exact error after one send", async ({ page }) => {
  await mountFixture(page, "repeat");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 300,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/repeated the same unavailable error/i);
  await expect(page.getByTestId("user-message")).toHaveCount(1);
});

test("rejects a delayed duplicate during quiet revalidation", async ({ page }) => {
  await mountFixture(page, "duplicate");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 300,
      pollIntervalMs: 30,
    }),
  ).rejects.toThrow(/duplicated|exact replies; expected 1/i);
});

test("rejects a stuck processing transition at the deadline", async ({ page }) => {
  await mountFixture(page, "stuck");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 300,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/did not reach fresh ready_for_review/i);
  await expect(page.getByTestId("user-message")).toHaveCount(1);
});

for (const fixture of [
  {
    name: "missing",
    options: { sendButtons: 0 },
    error: /exactly one visible Send message button.*found 0/i,
  },
  {
    name: "ambiguous",
    options: { sendButtons: 2 },
    error: /exactly one visible Send message button.*found 2/i,
  },
  {
    name: "disabled",
    options: { sendDisabled: true },
    error: /Send message button to be enabled/i,
  },
] as const) {
  test(`rejects a ${fixture.name} owning Send boundary after retaining the exact draft`, async ({
    page,
  }) => {
    await mountFixture(page, "success", fixture.options);
    const planning = page.getByTestId("factory-planning");
    await expect(
      recoverTc128UnavailablePlanning(page, "direction_a_fit", {
        overallTimeoutMs: 200,
        pollIntervalMs: 10,
      }),
    ).rejects.toThrow(fixture.error);
    await expect(
      planning.getByRole("textbox", { name: "Message agent...", exact: true }),
    ).toHaveValue(FIT_CORRECTION.reply);
    await expect(planning).toHaveAttribute("data-send-clicks", "0");
    await expect(page.locator('body > [data-testid="message-input-root"] textarea')).toHaveValue(
      "outside decoy",
    );
  });
}

test("rejects a readonly composer before filling or discovering Send", async ({ page }) => {
  await mountFixture(page, "success", { readonly: true });
  const planning = page.getByTestId("factory-planning");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 200,
      pollIntervalMs: 10,
    }),
  ).rejects.toThrow(/editable planning composer textbox/i);
  await expect(planning).toHaveAttribute("data-send-clicks", "0");
});

test("waits for the conditional owning Send action after fill", async ({ page }) => {
  await mountFixture(page, "success", { sendDelayMs: 25 });
  const planning = page.getByTestId("factory-planning");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 500,
      pollIntervalMs: 5,
    }),
  ).resolves.toMatchObject({ kind: "corrected", caseId: "direction_a_fit" });
  await expect(planning).toHaveAttribute("data-send-clicks", "1");
});

test("does not wait for the conditional owning Send action past the deadline", async ({ page }) => {
  await mountFixture(page, "success", { sendDelayMs: 250 });
  const latePlanning = page.getByTestId("factory-planning");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 50,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow(/exactly one visible Send message button.*found 0/i);
  await expect(
    latePlanning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(FIT_CORRECTION.reply);
  await expect(latePlanning).toHaveAttribute("data-send-clicks", "0");
});

test("clears its draft when Review becomes ready while the conditional Send action is absent", async ({
  page,
}) => {
  await mountFixture(page, "success", {
    sendButtons: 0,
    readyOnFillDelayMs: 0,
  });
  const planning = page.getByTestId("factory-planning");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 300,
      pollIntervalMs: 5,
    }),
  ).resolves.toMatchObject({ kind: "raced_ready", reply: null });
  await expect(
    planning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue("");
  await expect(planning).toHaveAttribute("data-send-clicks", "0");
});

test("preserves an operator draft that replaces the helper reply during a ready race", async ({
  page,
}) => {
  const operatorDraft = "Operator-owned follow-up; do not erase this.";
  await mountFixture(page, "success", {
    sendButtons: 0,
    readyOnFillDelayMs: 0,
    operatorDraftOnReady: operatorDraft,
  });
  const planning = page.getByTestId("factory-planning");
  await expect(
    recoverTc128UnavailablePlanning(page, "direction_a_fit", {
      overallTimeoutMs: 300,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow(/refuses to clear a ready-race draft it no longer owns/i);
  await expect(
    planning.getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(operatorDraft);
  await expect(planning).toHaveAttribute("data-send-clicks", "0");
});

for (const transition of ["remove", "replace"] as const) {
  test(`fails without a click when the owning Send action is ${transition}d during click`, async ({
    page,
  }) => {
    await mountFixture(page, "success", { sendTransition: transition });
    const planning = page.getByTestId("factory-planning");
    await expect(
      recoverTc128UnavailablePlanning(page, "direction_a_fit", {
        overallTimeoutMs: 200,
        pollIntervalMs: 5,
      }),
    ).rejects.toThrow();
    await expect(
      planning.getByRole("textbox", { name: "Message agent...", exact: true }),
    ).toHaveValue(FIT_CORRECTION.reply);
    await expect(planning).toHaveAttribute("data-send-clicks", "0");
  });
}

test("pre-click guard rejects a second or replacement scoped Send action", async ({ page }) => {
  await page.setContent(`
    <div data-testid="message-input-root">
      <button type="button">Send message</button>
    </div>
  `);
  const root = page.getByTestId("message-input-root");
  const send = root.getByRole("button", { name: "Send message", exact: true });
  const retained = await send.elementHandle();
  if (!retained) throw new Error("test fixture is missing its Send action");
  await root.evaluate((element) => {
    const second = document.createElement("button");
    second.type = "button";
    second.textContent = "Send message";
    element.append(second);
  });
  await expect(requireSameVisibleCorrectionSend(root, retained)).rejects.toThrow(/found 2/i);

  await page.setContent(`
    <div data-testid="message-input-root">
      <button type="button">Send message</button>
    </div>
  `);
  const replacementRoot = page.getByTestId("message-input-root");
  const original = replacementRoot.getByRole("button", { name: "Send message", exact: true });
  const originalHandle = await original.elementHandle();
  if (!originalHandle) throw new Error("test fixture is missing its original Send action");
  await original.evaluate((element) => element.replaceWith(element.cloneNode(true)));
  await expect(requireSameVisibleCorrectionSend(replacementRoot, originalHandle)).rejects.toThrow(
    /replaced before click/i,
  );
});

test("orchestrates needs_input through one ordinary reply, one exact correction, and ready", async ({
  page,
}) => {
  await mountFixture(page, "needs_input");
  const events: string[] = [];
  let readinessCalls = 0;
  let snapshotCalls = 0;
  const result = await resolveTc128PlanningWithCorrection(page, {
    overallTimeoutMs: 500,
    pollIntervalMs: 10,
    triggerTimeoutMs: 200,
    triggerPollIntervalMs: 10,
    captureSnapshot: async () => {
      events.push(`snapshot-${snapshotCalls + 1}`);
      snapshotCalls += 1;
      return boundarySnapshot({ briefDigest: snapshotCalls === 1 ? "before" : "after" });
    },
    resolveReadiness: async (policy) => {
      readinessCalls += 1;
      events.push(`readiness-${readinessCalls}`);
      if (readinessCalls === 1) {
        await appendPlanningMessage(page, FACTORY_PLANNING_BEST_JUDGMENT_REPLY);
        await setPlanningPhase(page, "unavailable", FIT_CORRECTION.error);
        throw new Error(FIT_CORRECTION.readinessError);
      }
      expect(policy.maxTurns).toBe(0);
      return readyResolution();
    },
  });

  expect(events).toEqual(["readiness-1", "snapshot-1", "snapshot-2", "readiness-2"]);
  expect(result).toMatchObject({
    caseId: "direction_a_fit",
    trigger: FIT_CORRECTION.readinessError,
    ordinaryBestJudgmentReplyCount: 1,
    transcriptMessageCount: 2,
    action: { kind: "corrected" },
    boundary: { mode: "corrected", beforeBriefDigest: "before", afterBriefDigest: "after" },
    finalReadiness: { turns: [] },
  });
});

for (const caseId of ["direction_a_fit", "direction_b_fit", "product_system_shape"] as const) {
  test(`uses the real readiness resolver for ${caseId} and the final zero-turn fence`, async ({
    page,
  }) => {
    const correction = TC128_PLANNING_CORRECTION_CASES[caseId];
    await mountRealReadinessCorrectionFixture(page, caseId);
    let snapshots = 0;

    const result = await resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
      triggerTimeoutMs: 200,
      triggerPollIntervalMs: 5,
      captureSnapshot: async () =>
        boundarySnapshot({ briefDigest: ++snapshots === 1 ? "before" : "after" }),
    });

    expect(result).toMatchObject({
      caseId,
      trigger: correction.readinessError,
      ordinaryBestJudgmentReplyCount: 1,
      transcriptMessageCount: 2,
      action: {
        kind: "corrected",
        caseId,
        initialError: correction.error,
        readinessError: correction.readinessError,
        reply: correction.reply,
        beforeCorrectionReplies: 0,
        afterCorrectionReplies: 1,
      },
      finalReadiness: { turns: [] },
    });
    await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveText([
      FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
      correction.reply,
    ]);
  });
}

test("immediate ordinary readiness records stable not-needed evidence without sending", async ({
  page,
}) => {
  await mountFixture(page, "ready");
  const stable = boundarySnapshot();
  let readinessCalls = 0;
  const result = await resolveTc128PlanningWithCorrection(page, {
    captureSnapshot: async () => ({ ...stable }),
    resolveReadiness: async () => {
      readinessCalls += 1;
      return readyResolution();
    },
  });

  expect(readinessCalls).toBe(1);
  expect(result).toMatchObject({
    caseId: null,
    trigger: null,
    action: {
      kind: "not_needed",
      caseId: null,
      initialError: null,
      readinessError: null,
      reply: null,
      beforeCorrectionReplies: 0,
      afterCorrectionReplies: 0,
    },
    boundary: { mode: "not_needed" },
    ordinaryBestJudgmentReplyCount: 0,
    transcriptMessageCount: 0,
  });
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("ordinary readiness rejects an existing exact correction before snapshots", async ({
  page,
}) => {
  const draft = "Preserve this operator draft.";
  await mountFixture(page, "ready", { existingCorrection: true, draft });
  let snapshotCalls = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      captureSnapshot: async () => {
        snapshotCalls += 1;
        return boundarySnapshot();
      },
      resolveReadiness: async () => readyResolution(),
    }),
  ).rejects.toThrow(/ordinary readiness has 1 aggregate exact replies; expected 0/i);

  expect(snapshotCalls).toBe(0);
  await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveCount(1);
  await expect(
    page
      .getByTestId("factory-planning")
      .getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(draft);
});

test("ordinary ready rejects an opposite-case prior correction before snapshots", async ({
  page,
}) => {
  const draft = "Retain this draft too.";
  await mountFixture(page, "ready", {
    existingCorrectionCaseId: "product_system_shape",
    draft,
  });
  let snapshotCalls = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      captureSnapshot: async () => {
        snapshotCalls += 1;
        return boundarySnapshot();
      },
      resolveReadiness: async () => readyResolution(),
    }),
  ).rejects.toThrow(/ordinary readiness has 1 aggregate exact replies/i);
  expect(snapshotCalls).toBe(0);
  await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveText(
    PRODUCT_SYSTEM_CORRECTION.reply,
  );
  await expect(
    page
      .getByTestId("factory-planning")
      .getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue(draft);
});

test("ordinary readiness rejects a ready-to-needs-input race before snapshots", async ({
  page,
}) => {
  await mountFixture(page, "ready");
  let snapshotCalls = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      captureSnapshot: async () => {
        snapshotCalls += 1;
        return boundarySnapshot();
      },
      resolveReadiness: async () => {
        await setPlanningPhase(page, "needs_input", "One more planning answer is required.");
        return readyResolution();
      },
    }),
  ).rejects.toThrow(/resolved without a visible ready_for_review state/i);

  expect(snapshotCalls).toBe(0);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("recovers an exact initial unavailable result", async ({ page }) => {
  await mountFixture(page, "success");
  let snapshots = 0;
  const result = await resolveTc128PlanningWithCorrection(page, {
    overallTimeoutMs: 500,
    pollIntervalMs: 10,
    captureSnapshot: async () =>
      boundarySnapshot({ briefDigest: ++snapshots === 1 ? "before" : "after" }),
    resolveReadiness: async (policy) => {
      if (policy.maxTurns === 0) return readyResolution();
      throw new Error(FIT_CORRECTION.readinessError);
    },
  });
  expect(result.action.kind).toBe("corrected");
  expect(result.ordinaryBestJudgmentReplyCount).toBe(0);
});

for (const [name, message] of [
  ["bare reason", FIT_CORRECTION.error],
  ["prefix", `Unexpected: ${FIT_CORRECTION.readinessError}`],
  ["suffix", `${FIT_CORRECTION.readinessError} Retry.`],
  ["case variant", FIT_CORRECTION.readinessError.toUpperCase()],
  ["unrelated", "Factory planning is unavailable: another failure"],
] as const) {
  test(`${name} readiness error never enters correction`, async ({ page }) => {
    await mountFixture(page, "success");
    let snapshots = 0;
    await expect(
      resolveTc128PlanningWithCorrection(page, {
        captureSnapshot: async () => {
          snapshots += 1;
          return boundarySnapshot();
        },
        resolveReadiness: async () => {
          throw new Error(message);
        },
      }),
    ).rejects.toThrow(message);
    expect(snapshots).toBe(0);
    await expect(page.getByTestId("user-message")).toHaveCount(0);
  });
}

test("a second readiness failure does not send a second correction", async ({ page }) => {
  await mountFixture(page, "success");
  let readinessCalls = 0;
  let snapshots = 0;
  await expect(
    resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 500,
      pollIntervalMs: 10,
      captureSnapshot: async () =>
        boundarySnapshot({ briefDigest: ++snapshots === 1 ? "before" : "after" }),
      resolveReadiness: async () => {
        readinessCalls += 1;
        if (readinessCalls === 1) throw new Error(FIT_CORRECTION.readinessError);
        throw new Error("post-correction readiness failed");
      },
    }),
  ).rejects.toThrow("post-correction readiness failed");
  await expect(page.getByTestId("user-message")).toHaveCount(1);
});

test("a known maxTurns zero final error propagates without a second correction", async ({
  page,
}) => {
  await mountFixture(page, "success", { correctionCaseId: "direction_a_fit" });
  let readinessCalls = 0;
  let snapshots = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 500,
      pollIntervalMs: 10,
      captureSnapshot: async () =>
        boundarySnapshot({ briefDigest: ++snapshots === 1 ? "before" : "after" }),
      resolveReadiness: async (policy) => {
        readinessCalls += 1;
        if (readinessCalls === 1) throw new Error(FIT_CORRECTION.readinessError);
        expect(policy.maxTurns).toBe(0);
        throw new Error(PRODUCT_SYSTEM_CORRECTION.readinessError);
      },
    }),
  ).rejects.toThrow(PRODUCT_SYSTEM_CORRECTION.readinessError);
  expect(readinessCalls).toBe(2);
  await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveText(
    FIT_CORRECTION.reply,
  );
});

test("a second known correction error still consumes only one aggregate correction", async ({
  page,
}) => {
  await mountFixture(page, "success", {
    correctionCaseId: "direction_a_fit",
    postCorrectionCaseId: "product_system_shape",
  });
  let snapshots = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 500,
      pollIntervalMs: 10,
      captureSnapshot: async () =>
        boundarySnapshot({ briefDigest: ++snapshots === 1 ? "before" : "after" }),
      resolveReadiness: async () => {
        throw new Error(FIT_CORRECTION.readinessError);
      },
    }),
  ).rejects.toThrow(/ended in an unrelated unavailable state.*Product system must use/i);
  await expect(page.getByTestId("factory-planning").getByTestId("user-message")).toHaveText(
    FIT_CORRECTION.reply,
  );
});

test("Direction B followed by another known unavailable error sends only once", async ({
  page,
}) => {
  await mountFixture(page, "success", {
    correctionCaseId: "direction_b_fit",
    postCorrectionCaseId: "product_system_shape",
  });
  let snapshots = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 500,
      pollIntervalMs: 10,
      captureSnapshot: async () =>
        boundarySnapshot({ briefDigest: ++snapshots === 1 ? "before" : "after" }),
      resolveReadiness: async () => {
        throw new Error(DIRECTION_B_FIT_CORRECTION.readinessError);
      },
    }),
  ).rejects.toThrow(/ended in an unrelated unavailable state.*Product system must use/i);
  const planning = page.getByTestId("factory-planning");
  await expect(planning.getByTestId("user-message")).toHaveText(DIRECTION_B_FIT_CORRECTION.reply);
  await expect(planning).toHaveAttribute("data-send-clicks", "1");
});

test("snapshot failure prevents the correction send", async ({ page }) => {
  await mountFixture(page, "success");
  await expect(
    resolveTc128PlanningWithCorrection(page, {
      captureSnapshot: async () => {
        throw new Error("snapshot unavailable");
      },
      resolveReadiness: async () => {
        throw new Error(FIT_CORRECTION.readinessError);
      },
    }),
  ).rejects.toThrow("snapshot unavailable");
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("snapshot-to-send revalidation rejects a different known case", async ({ page }) => {
  await mountFixture(page, "success", { correctionCaseId: "direction_a_fit" });
  let snapshotCalls = 0;

  await expect(
    resolveTc128PlanningWithCorrection(page, {
      captureSnapshot: async () => {
        snapshotCalls += 1;
        await setPlanningPhase(page, "unavailable", PRODUCT_SYSTEM_CORRECTION.error);
        return boundarySnapshot();
      },
      resolveReadiness: async () => {
        throw new Error(FIT_CORRECTION.readinessError);
      },
    }),
  ).rejects.toThrow(/does not match direction_a_fit/i);
  expect(snapshotCalls).toBe(1);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("corrected digest fence fails after exactly one send", async ({ page }) => {
  await mountFixture(page, "success");
  await expect(
    resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 500,
      pollIntervalMs: 10,
      captureSnapshot: async () => boundarySnapshot({ briefDigest: "unchanged" }),
      resolveReadiness: async () => {
        throw new Error(FIT_CORRECTION.readinessError);
      },
    }),
  ).rejects.toThrow(/corrected planning brief digest did not change/i);
  await expect(page.getByTestId("user-message")).toHaveCount(1);
});

for (const transientPhase of ["checking", "working"] as const) {
  test(`waits briefly through ${transientPhase} before the exact correction trigger`, async ({
    page,
  }) => {
    await mountFixture(page, "success");
    await page.evaluate(() => {
      Object.assign(window, { __tc128EventOrder: [] });
      document
        .querySelector('[data-testid="factory-planning"]')
        ?.addEventListener("click", (event) => {
          if ((event.target as HTMLElement).textContent === "Send message") {
            (
              window as typeof window & {
                __tc128EventOrder: string[];
              }
            ).__tc128EventOrder.push("send");
          }
        });
    });
    await setPlanningPhase(page, transientPhase, "Checking planning progress…");
    await page.evaluate((message) => {
      setTimeout(() => {
        const marker = document.querySelector('[data-testid^="factory-planning-phase-"]');
        if (!marker) return;
        marker.setAttribute("data-testid", "factory-planning-phase-unavailable");
        marker.textContent = message;
        (
          window as typeof window & {
            __tc128EventOrder: string[];
          }
        ).__tc128EventOrder.push("trigger");
      }, 30);
    }, FIT_CORRECTION.error);
    let snapshots = 0;
    const result = await resolveTc128PlanningWithCorrection(page, {
      overallTimeoutMs: 500,
      pollIntervalMs: 10,
      triggerTimeoutMs: 200,
      triggerPollIntervalMs: 5,
      captureSnapshot: async () => {
        snapshots += 1;
        if (snapshots === 1) {
          await page.evaluate(() => {
            (
              window as typeof window & {
                __tc128EventOrder: string[];
              }
            ).__tc128EventOrder.push("snapshot");
          });
        }
        return boundarySnapshot({ briefDigest: snapshots === 1 ? "before" : "after" });
      },
      resolveReadiness: async (policy) => {
        if (policy.maxTurns === 0) return readyResolution();
        throw new Error(FIT_CORRECTION.readinessError);
      },
    });
    expect(result.action.kind).toBe("corrected");
    expect(
      await page.evaluate(
        () =>
          (
            window as typeof window & {
              __tc128EventOrder: string[];
            }
          ).__tc128EventOrder,
      ),
    ).toEqual(["trigger", "snapshot", "send"]);
  });
}

test("retains the public identity fence while allowing revision and brief changes", () => {
  const before = {
    intakeId: "intake_1",
    workspaceId: "workspace_1",
    plannerAgentId: "agent_1",
    shortGoal: "Build the lesson preparation product.",
    selectedProviderBinding: "opencode/opencode-go/gpt-6-luna",
    revision: 4,
    briefDigest: "before",
  };
  expect(
    validateTc128PlanningCorrectionBoundary(before, {
      ...before,
      revision: 5,
      briefDigest: "after",
    }),
  ).toMatchObject({
    beforeRevision: 4,
    afterRevision: 5,
    beforeBriefDigest: "before",
    afterBriefDigest: "after",
  });
});

test("requires normal not-needed snapshots to remain equal", () => {
  const before = boundarySnapshot();
  expect(() =>
    validateTc128PlanningCorrectionBoundary(
      before,
      { ...before, briefDigest: "changed-without-correction" },
      "not_needed",
    ),
  ).toThrow(/no-correction planning snapshots changed unexpectedly/i);
});

test("rejects intake revision regression", () => {
  const before = {
    intakeId: "intake_1",
    workspaceId: "workspace_1",
    plannerAgentId: "agent_1",
    shortGoal: "Build the lesson preparation product.",
    selectedProviderBinding: "opencode/opencode-go/gpt-6-luna",
    revision: 4,
    briefDigest: "before",
  };
  expect(() =>
    validateTc128PlanningCorrectionBoundary(before, {
      ...before,
      revision: 3,
      briefDigest: "after",
    }),
  ).toThrow(/regressed intake revision 4 -> 3/i);
});

for (const key of [
  "intakeId",
  "workspaceId",
  "plannerAgentId",
  "shortGoal",
  "selectedProviderBinding",
] as const) {
  test(`rejects ${key} drift across the correction`, () => {
    const before = {
      intakeId: "intake_1",
      workspaceId: "workspace_1",
      plannerAgentId: "agent_1",
      shortGoal: "Build the lesson preparation product.",
      selectedProviderBinding: "opencode/opencode-go/gpt-6-luna",
      revision: 4,
      briefDigest: "before",
    };
    expect(() =>
      validateTc128PlanningCorrectionBoundary(before, {
        ...before,
        [key]: `${before[key]}-changed`,
      }),
    ).toThrow(new RegExp(`changed ${key}`, "i"));
  });
}
