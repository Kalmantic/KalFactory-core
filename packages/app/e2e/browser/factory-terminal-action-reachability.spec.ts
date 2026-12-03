import { expect, test } from "@playwright/test";
import { compactFactoryTerminalActionReachability } from "./factory-terminal-action-reachability";

const LONG_DECISION_QUESTION = [
  "The independent Checker rejected the generated product after the bounded repair limit.",
  "The full requirement-backed finding must stay readable so the operator can choose the next public action without losing evidence.",
  "Choose whether to start a linked repair run or retain this rejection for the next iteration.",
].join("\n\n");

const LONG_DECISION_BODY = [
  "The rejected run cannot be accepted or silently retried as completed work.",
  "Starting a repair run preserves the failed capture and opens a bounded follow-up with a different implementation approach.",
  "Deferring keeps the independent rejection and its complete finding available for later review.",
].join("\n\n");

async function mountFloor(
  page: import("@playwright/test").Page,
  options: {
    actionOutsideWatchScroll?: boolean;
    ambiguousOwner?: boolean;
    composerHeight?: number;
    duplicateWatchScroll?: boolean;
    missingAnchor?: boolean;
    missingWatchScroll?: boolean;
    moveComposerOnScroll?: boolean;
    scrollOuterRoot?: boolean;
    zeroHeightWatchScroll?: boolean;
  } = {},
): Promise<void> {
  const anchor = options.missingAnchor
    ? '<span data-testid="not-a-watch-job">Final job</span>'
    : '<span data-testid="factory-watch-job-final">Final job</span>';
  const finalAction = options.ambiguousOwner
    ? `<div role="button" aria-label="Outer inspect"><div role="button" aria-label="Inspect final Watch job">${anchor}</div></div>`
    : `<div role="button" aria-label="Inspect final Watch job" class="watch-action">${anchor}</div>`;
  const watchScrollTestId = options.missingWatchScroll ? "" : ' data-testid="factory-watch-scroll"';
  const actionInsideWatchScroll = options.actionOutsideWatchScroll ? "" : finalAction;
  const actionOutsideWatchScroll = options.actionOutsideWatchScroll ? finalAction : "";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(`
    <style>
      html, body { height: 100%; margin: 0; overflow: hidden; }
      body { font-family: sans-serif; font-size: 21px; line-height: 30px; }
      #shell { height: 844px; overflow: hidden; position: relative; }
      #factory-body { height: 844px; overflow: hidden; position: relative; }
      #factory-scroll { height: ${options.zeroHeightWatchScroll ? 0 : 760}px; overflow-y: auto; }
      #factory-decision { padding: 16px; }
      #factory-decision-question, #factory-decision-body { white-space: pre-wrap; }
      #factory-decision-options { display: flex; flex-wrap: wrap; gap: 8px; }
      #watch-intro, #watch-toolbar { min-height: 48px; }
      .spacer { height: 920px; }
      .watch-action, [role="button"] { min-height: 64px; }
      .after { height: 260px; }
      #factory-composer {
        background: white;
        bottom: 0;
        height: ${options.composerHeight ?? 84}px;
        left: 0;
        position: absolute;
        right: 0;
        z-index: 20;
      }
      #activity-toast { position: absolute; right: 8px; top: 8px; z-index: 30; }
      #late-decoy { position: absolute; right: 8px; top: 48px; z-index: 30; }
    </style>
    <main id="shell">
      <section id="factory-body">
        <div id="factory-scroll"${watchScrollTestId}>
          <section id="factory-decision" aria-label="Factory decision">
            <div data-testid="factory-decision-question" id="factory-decision-question">${LONG_DECISION_QUESTION}</div>
            <div data-testid="factory-decision-body" id="factory-decision-body">${LONG_DECISION_BODY}</div>
            <p data-testid="factory-decision-unavailable">Provider retry is unavailable for this retained run.</p>
            <div id="factory-decision-options" role="group" aria-label="Factory decision options">
              <button aria-label="Start a repair run" onclick="document.getElementById('decision-activation').textContent='new_run'">Start a repair run</button>
              <button aria-label="Defer to next iteration" onclick="document.getElementById('decision-activation').textContent='stop'">Defer to next iteration</button>
            </div>
            <output id="decision-activation" aria-label="Selected Factory decision"></output>
          </section>
          <div id="watch-intro">Factory terminal intro</div>
          <div id="watch-toolbar" role="toolbar" aria-label="Watch controls">Watch</div>
          <div role="button" aria-label="Inspect earlier Watch job">
            <span data-testid="${options.missingAnchor ? "not-a-watch-job-earlier" : "factory-watch-job-earlier"}">Earlier job</span>
          </div>
          <div class="spacer"></div>
          ${actionInsideWatchScroll}
          <div class="after"></div>
        </div>
        ${actionOutsideWatchScroll}
        ${options.duplicateWatchScroll ? '<div data-testid="factory-watch-scroll" style="height: 24px; overflow-y: auto">Duplicate Watch viewport</div>' : ""}
        <button id="late-decoy">Later DOM decoy</button>
        <button id="activity-toast">Dismiss Factory needs your decision</button>
      </section>
      <section id="factory-composer">
        <textarea aria-label="Factory composer">Keep this draft untouched.</textarea>
      </section>
    </main>
  `);
  if (options.moveComposerOnScroll) {
    await page.locator("#factory-scroll").evaluate((element) => {
      element.addEventListener(
        "scroll",
        () => {
          const composer = document.querySelector<HTMLElement>("#factory-composer");
          if (composer) composer.style.transform = "translateY(-24px)";
        },
        { once: true },
      );
    });
  }
  if (options.scrollOuterRoot) {
    await page.locator("#shell").evaluate((shell) => {
      const spacer = document.createElement("div");
      spacer.style.height = "24px";
      shell.appendChild(spacer);
      document.querySelector("#factory-scroll")?.addEventListener(
        "scroll",
        () => {
          shell.scrollTop = 24;
        },
        { once: true },
      );
    });
  }
}

function floor(page: import("@playwright/test").Page) {
  return {
    body: page.locator("#factory-body"),
    composer: page.locator("#factory-composer"),
  };
}

test("selects and reaches the final stable Watch action instead of later transient controls", async ({
  page,
}) => {
  await mountFloor(page);
  const watchScroll = page.getByTestId("factory-watch-scroll");
  const decisionQuestion = page.getByTestId("factory-decision-question");
  const decisionBody = page.getByTestId("factory-decision-body");
  const unavailable = page.getByTestId("factory-decision-unavailable");
  const repair = page.getByRole("button", { name: "Start a repair run" });
  const defer = page.getByRole("button", { name: "Defer to next iteration" });
  const intro = page.locator("#watch-intro");
  const toolbar = page.getByRole("toolbar", { name: "Watch controls" });

  expect(await decisionQuestion.textContent()).toBe(LONG_DECISION_QUESTION);
  expect(await decisionBody.textContent()).toBe(LONG_DECISION_BODY);
  await expect(unavailable).toHaveText("Provider retry is unavailable for this retained run.");
  for (const element of [
    decisionQuestion,
    decisionBody,
    unavailable,
    repair,
    defer,
    intro,
    toolbar,
  ]) {
    expect(
      await element.locator('xpath=ancestor::*[@data-testid="factory-watch-scroll"]').count(),
    ).toBe(1);
  }
  expect(
    await page.evaluate(() => {
      const decision = document.querySelector("#factory-decision");
      const watchIntro = document.querySelector("#watch-intro");
      return Boolean(
        decision &&
        watchIntro &&
        decision.compareDocumentPosition(watchIntro) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }),
  ).toBe(true);

  await watchScroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const decisionScrollStart = await watchScroll.evaluate((element) => element.scrollTop);
  expect(decisionScrollStart).toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  await expect(repair).toBeFocused();
  expect(await watchScroll.evaluate((element) => element.scrollTop)).toBeLessThan(
    decisionScrollStart,
  );
  await expect(repair).toBeInViewport();
  await repair.click();
  await expect(page.locator("#decision-activation")).toHaveText("new_run");
  await page.keyboard.press("Tab");
  await expect(defer).toBeFocused();
  await expect(defer).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.locator("#decision-activation")).toHaveText("stop");

  const result = await compactFactoryTerminalActionReachability({ page, ...floor(page) });

  expect(result.anchorTestId).toBe("factory-watch-job-final");
  expect(result.owningActionLabel).toBe("Inspect final Watch job");
  expect(result.innerScrollTop).toBeGreaterThan(0);
  expect(result.watchScroll.before).toMatchObject({
    testId: "factory-watch-scroll",
    clientHeight: 760,
    scrollTop: 0,
  });
  expect(result.watchScroll.before.scrollHeight).toBeGreaterThan(
    result.watchScroll.before.clientHeight,
  );
  expect(result.watchScroll.after.scrollTop).toBe(result.innerScrollTop);
  expect(result.documentScrollTop).toBe(0);
  expect(result.initiallyBelowFold).toBe(true);
  expect(result.composerStayedFixed).toBe(true);
  expect(result.outerScrollDisplacements).toEqual([]);
  expect(result.composer).toEqual(result.initialComposer);
  expect(result.clearsComposer).toBe(true);
  expect(result.hitTestable).toBe(true);
  await expect(page.locator("#activity-toast")).toHaveText("Dismiss Factory needs your decision");
  await expect(page.locator("#late-decoy")).toHaveText("Later DOM decoy");
  await expect(page.getByRole("textbox", { name: "Factory composer" })).toHaveValue(
    "Keep this draft untouched.",
  );
  expect(await page.locator("#factory-scroll").evaluate((element) => element.scrollTop)).toBe(
    result.innerScrollTop,
  );
  expect(await page.locator("#shell").evaluate((element) => element.scrollTop)).toBe(0);
});

test("fails closed when the Factory Watch scroll owner is missing", async ({ page }) => {
  await mountFloor(page, { missingWatchScroll: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /exactly one visible Factory Watch scroll owner; found 0/i,
  );
});

test("fails closed when the Factory Watch scroll owner is duplicated", async ({ page }) => {
  await mountFloor(page, { duplicateWatchScroll: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /exactly one visible Factory Watch scroll owner; found 2/i,
  );
});

test("fails closed when the Factory Watch viewport has zero height", async ({ page }) => {
  await mountFloor(page, { zeroHeightWatchScroll: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /Factory Watch viewport has zero height/i,
  );
});

test("fails closed when the selected Watch action belongs to a different region", async ({
  page,
}) => {
  await mountFloor(page, { actionOutsideWatchScroll: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /Watch action must belong to the Factory Watch scroll owner; found 0/i,
  );
});

test("fails closed when the stable Watch anchor is missing", async ({ page }) => {
  await mountFloor(page, { missingAnchor: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /requires a visible Factory Watch job anchor/i,
  );
});

test("fails closed when the Watch anchor has ambiguous button ownership", async ({ page }) => {
  await mountFloor(page, { ambiguousOwner: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /requires exactly one owning Watch action; found 2/i,
  );
});

test("rejects a stable Watch action that remains occluded by the composer", async ({ page }) => {
  await mountFloor(page, { composerHeight: 600 });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /remains occluded by the composer/i,
  );
  await expect(page.getByRole("textbox", { name: "Factory composer" })).toHaveValue(
    "Keep this draft untouched.",
  );
});

test("rejects scrolling that moves the host composer", async ({ page }) => {
  await mountFloor(page, { moveComposerOnScroll: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /moved the composer while scrolling/i,
  );
  await expect(page.getByRole("textbox", { name: "Factory composer" })).toHaveValue(
    "Keep this draft untouched.",
  );
});

test("rejects scrolling outside the Factory content even when the document root stays fixed", async ({
  page,
}) => {
  await mountFloor(page, { scrollOuterRoot: true });
  await expect(compactFactoryTerminalActionReachability({ page, ...floor(page) })).rejects.toThrow(
    /scrolled outside the Factory content/i,
  );
  expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);
});
