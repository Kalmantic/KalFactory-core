import { expect, test, type Page } from "@playwright/test";
import {
  FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
  resolveFactoryPlanningReadiness,
} from "./factory-planning-readiness";

type FixtureMode =
  | "questions"
  | "race"
  | "stale"
  | "checking"
  | "stuck-checking"
  | "repeat-question"
  | "delayed-duplicate"
  | "uncleared"
  | "direct-review"
  | "direct-review-delayed-duplicate";
type SendButtonMode = "present" | "missing" | "ambiguous" | "disabled";

async function installPlanningFixture(
  page: Page,
  input: {
    questions?: Array<string | null>;
    ready?: boolean;
    mode?: FixtureMode;
    alert?: string;
    initialBusyDelayMs?: number;
    unavailableMessage?: string;
    sendButton?: SendButtonMode;
  },
): Promise<void> {
  await page.setContent(`
    <main data-testid="factory-planning">
      <button aria-label="Review brief">Review brief</button>
      <button data-testid="factory-skip-and-build">Skip remaining questions and build</button>
      <div data-testid="factory-planning-phase-checking">
        <p aria-label="Current planning question"></p>
        <p data-testid="planning-status-message"></p>
      </div>
      <section data-testid="planning-messages"></section>
      <div data-testid="message-input-root">
        <textarea aria-label="Message agent..."></textarea>
        <button type="button" aria-label="Send message">Send message</button>
      </div>
      <p role="alert" hidden></p>
    </main>
    <div data-testid="message-input-root" id="decoy-composer">
      <textarea aria-label="Message agent...">Stale global draft</textarea>
      <div data-testid="user-message">${FACTORY_PLANNING_BEST_JUDGMENT_REPLY}</div>
      <button type="button" aria-label="Send message" id="decoy-send">Send message</button>
    </div>
  `);
  await page.evaluate(
    ({
      alert,
      initialBusyDelayMs,
      mode,
      questions,
      ready,
      reply,
      sendButtonMode,
      unavailableMessage,
    }) => {
      const requiredElement = <T extends Element>(element: T | null, label: string): T => {
        if (!element) throw new Error(`Planning fixture is missing ${label}`);
        return element;
      };
      const planning = requiredElement(
        document.querySelector<HTMLElement>('[data-testid="factory-planning"]'),
        "factory-planning",
      );
      const review = requiredElement(
        planning.querySelector<HTMLButtonElement>('[aria-label="Review brief"]'),
        "Review brief",
      );
      const skip = requiredElement(
        planning.querySelector<HTMLButtonElement>('[data-testid="factory-skip-and-build"]'),
        "factory-skip-and-build",
      );
      const question = requiredElement(
        planning.querySelector<HTMLElement>('[aria-label="Current planning question"]'),
        "Current planning question",
      );
      const textbox = requiredElement(
        planning.querySelector<HTMLTextAreaElement>('[aria-label="Message agent..."]'),
        "Message agent textbox",
      );
      const send = requiredElement(
        planning.querySelector<HTMLButtonElement>('[aria-label="Send message"]'),
        "Send message",
      );
      const messages = requiredElement(
        planning.querySelector<HTMLElement>('[data-testid="planning-messages"]'),
        "planning-messages",
      );
      const alertElement = requiredElement(
        planning.querySelector<HTMLElement>('[role="alert"]'),
        "alert",
      );
      const phase = requiredElement(
        planning.querySelector<HTMLElement>('[data-testid^="factory-planning-phase-"]'),
        "planning phase",
      );
      const statusMessage = requiredElement(
        planning.querySelector<HTMLElement>('[data-testid="planning-status-message"]'),
        "planning-status-message",
      );

      const fixture = {
        questions,
        index: 0,
        sent: [] as string[],
        enterAttempts: 0,
        decoyClicks: 0,
        released: initialBusyDelayMs === 0,
      };
      Object.assign(window, { __factoryPlanningFixture: fixture });

      const setPhase = (
        value: "checking" | "working" | "needs_input" | "ready_for_review" | "unavailable",
        message: string,
      ) => {
        phase.dataset.testid = `factory-planning-phase-${value}`;
        statusMessage.textContent = message;
      };

      const render = () => {
        if (unavailableMessage) {
          review.disabled = true;
          skip.disabled = false;
          question.hidden = true;
          question.textContent = "";
          textbox.disabled = false;
          setPhase("unavailable", unavailableMessage);
          return;
        }
        if (!fixture.released) {
          review.disabled = true;
          skip.disabled = true;
          question.hidden = true;
          question.textContent = "";
          textbox.disabled = true;
          setPhase("working", "Updating your brief…");
          return;
        }
        const current = fixture.questions[fixture.index];
        const complete = ready || fixture.index >= fixture.questions.length;
        review.disabled = !complete;
        question.hidden = complete || !current;
        question.textContent = current ?? "";
        skip.disabled = false;
        textbox.disabled = false;
        send.hidden = false;
        send.disabled = sendButtonMode === "disabled";
        send.setAttribute("aria-label", "Send message");
        send.textContent = "Send message";
        setPhase(
          complete ? "ready_for_review" : "needs_input",
          complete
            ? "Your brief and team are ready. Review them before starting."
            : "Reply below, or choose Skip remaining questions and build.",
        );
      };
      render();
      if (!fixture.released) {
        window.setTimeout(() => {
          fixture.released = true;
          render();
        }, initialBusyDelayMs);
      }

      alertElement.hidden = !alert;
      alertElement.textContent = alert;

      textbox.addEventListener("input", () => {
        if (mode !== "race" || textbox.value !== reply) return;
        review.disabled = false;
        question.hidden = true;
        question.textContent = "";
        setPhase("ready_for_review", "Your brief and team are ready. Review them before starting.");
      });
      textbox.addEventListener("keydown", (event) => {
        if (event.key === "Enter") fixture.enterAttempts += 1;
      });
      document.querySelector("#decoy-send")?.addEventListener("click", () => {
        fixture.decoyClicks += 1;
      });

      if (sendButtonMode === "missing") send.remove();
      if (sendButtonMode === "ambiguous") send.after(send.cloneNode(true));
      send.addEventListener("click", () => {
        fixture.sent.push(textbox.value);
        const userMessage = document.createElement("div");
        userMessage.dataset.testid = "user-message";
        const text = document.createElement("span");
        text.textContent = textbox.value;
        userMessage.append(text);
        messages.append(userMessage);
        if (mode !== "uncleared") textbox.value = "";

        if (mode === "delayed-duplicate" || mode === "direct-review-delayed-duplicate") {
          window.setTimeout(
            () => {
              const duplicate = userMessage.cloneNode(true);
              messages.append(duplicate);
            },
            mode === "direct-review-delayed-duplicate" ? 25 : 10,
          );
        }

        send.setAttribute("aria-label", "Sending message");
        send.textContent = "Sending message";
        send.hidden = true;

        if (mode === "direct-review" || mode === "direct-review-delayed-duplicate") {
          review.disabled = false;
          question.hidden = true;
          question.textContent = "";
          setPhase(
            "ready_for_review",
            "Your brief and team are ready. Review them before starting.",
          );
          return;
        }

        if (mode === "stale") return;
        setPhase("working", "Updating your brief…");
        skip.disabled = true;
        if (mode === "checking") {
          window.setTimeout(() => {
            skip.disabled = false;
            textbox.disabled = false;
            send.hidden = false;
            send.setAttribute("aria-label", "Send message");
            send.textContent = "Send message";
            setPhase("checking", "Checking planning progress…");
          }, 25);
          window.setTimeout(() => {
            fixture.index += 1;
            render();
          }, 250);
          return;
        }
        if (mode === "stuck-checking") {
          window.setTimeout(() => {
            skip.disabled = false;
            textbox.disabled = false;
            send.hidden = false;
            send.setAttribute("aria-label", "Send message");
            send.textContent = "Send message";
            setPhase("checking", "Checking planning progress…");
          }, 25);
          return;
        }
        window.setTimeout(() => {
          if (mode !== "repeat-question") fixture.index += 1;
          render();
        }, 250);
      });
    },
    {
      alert: input.alert ?? "",
      initialBusyDelayMs: input.initialBusyDelayMs ?? 0,
      mode: input.mode ?? "questions",
      questions: input.questions ?? [],
      ready: input.ready ?? false,
      reply: FACTORY_PLANNING_BEST_JUDGMENT_REPLY,
      sendButtonMode: input.sendButton ?? "present",
      unavailableMessage: input.unavailableMessage ?? "",
    },
  );
}

async function sentReplies(page: Page): Promise<string[]> {
  return await page.evaluate(
    () =>
      (
        window as typeof window & {
          __factoryPlanningFixture: { sent: string[] };
        }
      ).__factoryPlanningFixture.sent,
  );
}

async function decoyComposerValue(page: Page): Promise<string> {
  return await page.locator("#decoy-composer textarea").inputValue();
}

async function fixtureActivity(page: Page): Promise<{
  decoyClicks: number;
  enterAttempts: number;
}> {
  return await page.evaluate(() => {
    const fixture = (
      window as typeof window & {
        __factoryPlanningFixture: { decoyClicks: number; enterAttempts: number };
      }
    ).__factoryPlanningFixture;
    return { decoyClicks: fixture.decoyClicks, enterAttempts: fixture.enterAttempts };
  });
}

test("returns immediately when Review brief is already ready", async ({ page }) => {
  await installPlanningFixture(page, { ready: true });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 1_000,
    pollIntervalMs: 5,
  });

  expect(result.turns).toEqual([]);
  expect(result.questions).toEqual([]);
  expect(result.final.reviewEnabled).toBe(true);
  expect(await sentReplies(page)).toEqual([]);
  expect(await decoyComposerValue(page)).toBe("Stale global draft");
});

test("a zero-turn policy refuses needs_input without sending", async ({ page }) => {
  await installPlanningFixture(page, { questions: ["A question must not be answered"] });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
      maxTurns: 0,
    }),
  ).rejects.toThrow("exceeded the 0-question readiness bound");

  expect(await sentReplies(page)).toEqual([]);
  await expect(
    page
      .getByTestId("factory-planning")
      .getByRole("textbox", { name: "Message agent...", exact: true }),
  ).toHaveValue("");
  expect(await fixtureActivity(page)).toEqual({ decoyClicks: 0, enterAttempts: 0 });
});

test("answers three public planning questions before Review becomes ready", async ({ page }) => {
  const questions = [
    "Which audience should be prioritized?",
    "Should the first version deploy anywhere?",
    "Which interaction should define the product direction?",
  ];
  await installPlanningFixture(page, { questions });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 5_000,
    pollIntervalMs: 5,
  });

  expect(result.questions).toEqual(questions);
  expect(result.turns).toHaveLength(3);
  expect(result.turns.every((turn) => turn.reply === FACTORY_PLANNING_BEST_JUDGMENT_REPLY)).toBe(
    true,
  );
  expect(
    result.turns.map((turn) => ({
      preQuestion: turn.pre.question,
      preMessages: turn.pre.matchingUserMessages,
      postMessages: turn.post.matchingUserMessages,
    })),
  ).toEqual(
    questions.map((question, index) => ({
      preQuestion: question,
      preMessages: index,
      postMessages: index + 1,
    })),
  );
  expect(result.final.reviewEnabled).toBe(true);
  expect(await sentReplies(page)).toEqual(Array(3).fill(FACTORY_PLANNING_BEST_JUDGMENT_REPLY));
  expect(await decoyComposerValue(page)).toBe("Stale global draft");
  expect(await fixtureActivity(page)).toEqual({ decoyClicks: 0, enterAttempts: 0 });
});

test("waits through initial busy planning before replying to the owning Factory stream", async ({
  page,
}) => {
  await installPlanningFixture(page, {
    questions: ["Question published after the planner settles"],
    initialBusyDelayMs: 250,
  });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 1_000,
    pollIntervalMs: 5,
  });

  expect(result.questions).toEqual(["Question published after the planner settles"]);
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
  expect(await decoyComposerValue(page)).toBe("Stale global draft");
});

test("replies after settled planning even when no question header is available", async ({
  page,
}) => {
  await installPlanningFixture(page, { questions: [null] });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 1_000,
    pollIntervalMs: 5,
  });

  expect(result.questions).toEqual([null]);
  expect(result.turns[0]?.pre.question).toBeNull();
  expect(result.final.reviewEnabled).toBe(true);
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});

test("waits through post-send checking until Review becomes ready without a duplicate reply", async ({
  page,
}) => {
  await installPlanningFixture(page, { questions: [null], mode: "checking" });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 1_000,
    pollIntervalMs: 5,
  });

  expect(result.turns).toHaveLength(1);
  expect(result.final.phase).toBe("ready_for_review");
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});

test("waits for a fresh explicit second question and sends exactly twice", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["First question", "Fresh second question"],
    mode: "checking",
  });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 2_000,
    pollIntervalMs: 5,
  });

  expect(result.questions).toEqual(["First question", "Fresh second question"]);
  expect(await sentReplies(page)).toEqual(Array(2).fill(FACTORY_PLANNING_BEST_JUDGMENT_REPLY));
});

test("fails boundedly after one reply when planning remains in checking", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["One real question"],
    mode: "stuck-checking",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 150,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow(/did not settle|checking/);
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});

test("fails unavailable planning with its visible message and sends nothing", async ({ page }) => {
  await installPlanningFixture(page, { unavailableMessage: "Planner provider is unavailable." });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("Planner provider is unavailable.");
  expect(await sentReplies(page)).toEqual([]);
});

test("fails closed for an unknown planning phase marker", async ({ page }) => {
  await installPlanningFixture(page, { ready: true });
  await page.locator('[data-testid^="factory-planning-phase-"]').evaluate((element) => {
    element.setAttribute("data-testid", "factory-planning-phase-finished");
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("unknown phase marker");
  expect(await sentReplies(page)).toEqual([]);
});

test("fails closed for duplicate visible planning phase markers", async ({ page }) => {
  await installPlanningFixture(page, { ready: true });
  await page.locator('[data-testid^="factory-planning-phase-"]').evaluate((element) => {
    element.after(element.cloneNode(true));
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("exactly one visible planning phase marker; found 2");
  expect(await sentReplies(page)).toEqual([]);
});

test("rejects an unchanged explicit question after a processing cycle", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["This question must change after its answer"],
    mode: "repeat-question",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("repeated the unchanged question after reply 1");
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});

test("clears the draft and returns zero turns when readiness wins the send race", async ({
  page,
}) => {
  await installPlanningFixture(page, {
    questions: ["A question that is resolved concurrently"],
    mode: "race",
  });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 1_000,
    pollIntervalMs: 5,
  });

  expect(result.turns).toEqual([]);
  expect(result.final.reviewEnabled).toBe(true);
  expect(result.final.inputValue).toBe("");
  expect(await sentReplies(page)).toEqual([]);
});

test("accepts a direct Review transition after one scoped Send message click", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["A question completed directly by the reply"],
    mode: "direct-review",
  });

  const result = await resolveFactoryPlanningReadiness(page, {
    overallTimeoutMs: 1_000,
    pollIntervalMs: 5,
  });

  expect(result.turns).toHaveLength(1);
  expect(result.final.reviewEnabled).toBe(true);
  expect(result.final.matchingUserMessages).toBe(1);
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
  expect(await fixtureActivity(page)).toEqual({ decoyClicks: 0, enterAttempts: 0 });
});

test("rejects a delayed duplicate after a direct Review transition", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["A question that reaches Review before a delayed duplicate"],
    mode: "direct-review-delayed-duplicate",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 100,
    }),
  ).rejects.toThrow(/duplicated reply 1|post reply 1 has 2 exact replies/);
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
  expect(await fixtureActivity(page)).toEqual({ decoyClicks: 0, enterAttempts: 0 });
});

for (const input of [
  {
    sendButton: "missing" as const,
    error: "exactly one visible Send message button",
  },
  {
    sendButton: "ambiguous" as const,
    error: "exactly one visible Send message button",
  },
  {
    sendButton: "disabled" as const,
    error: "Send message button in the owning message-input-root to be enabled",
  },
]) {
  test(`fails closed for a ${input.sendButton} owning Send message button`, async ({ page }) => {
    await installPlanningFixture(page, {
      questions: ["Question with an invalid send boundary"],
      sendButton: input.sendButton,
    });

    await expect(
      resolveFactoryPlanningReadiness(page, {
        overallTimeoutMs: 1_000,
        pollIntervalMs: 5,
      }),
    ).rejects.toThrow(input.error);
    expect(await sentReplies(page)).toEqual([]);
    expect(await fixtureActivity(page)).toEqual({ decoyClicks: 0, enterAttempts: 0 });
  });
}

test("rejects a delayed duplicate before the planner settles", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["Question whose reply is duplicated"],
    mode: "delayed-duplicate",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow(/duplicated reply 1|settled reply 1 has 2 exact replies/);
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});

test("rejects an acknowledged reply when the owning composer does not clear", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["Question whose draft remains in the composer"],
    mode: "uncleared",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 150,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("did not acknowledge reply 1");
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});

test("fails immediately when planning exposes an alert", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["Should not be answered"],
    alert: "Planner failed to continue",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 1_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("Planner failed to continue");
  expect(await sentReplies(page)).toEqual([]);
});

test("stops at the ten-question public readiness bound", async ({ page }) => {
  const questions = Array.from({ length: 11 }, (_, index) => `Question ${index + 1}`);
  await installPlanningFixture(page, { questions });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 8_000,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("exceeded the 10-question readiness bound");
  expect(await sentReplies(page)).toEqual(Array(10).fill(FACTORY_PLANNING_BEST_JUDGMENT_REPLY));
});

test("rejects a submitted reply that produces no fresh processing transition", async ({ page }) => {
  await installPlanningFixture(page, {
    questions: ["Question that will remain stale"],
    mode: "stale",
  });

  await expect(
    resolveFactoryPlanningReadiness(page, {
      overallTimeoutMs: 150,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow("did not acknowledge reply 1");
  expect(await sentReplies(page)).toEqual([FACTORY_PLANNING_BEST_JUDGMENT_REPLY]);
});
