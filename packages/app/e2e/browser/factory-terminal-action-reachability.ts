import type { Locator, Page } from "@playwright/test";

interface FactoryOuterScrollOffset {
  depth: number;
  tag: string;
  id: string | null;
  testId: string | null;
  scrollLeft: number;
  scrollTop: number;
}

interface FactoryOuterScrollDisplacement {
  anchor: Pick<FactoryOuterScrollOffset, "depth" | "tag" | "id" | "testId">;
  before: Pick<FactoryOuterScrollOffset, "scrollLeft" | "scrollTop">;
  after: Pick<FactoryOuterScrollOffset, "scrollLeft" | "scrollTop">;
}

export interface FactoryTerminalActionReachability {
  anchorTestId: string;
  owningActionLabel: string;
  initiallyBelowFold: boolean;
  composerStayedFixed: boolean;
  outerScrollDisplacements: FactoryOuterScrollDisplacement[];
  clearsComposer: boolean;
  hitTestable: boolean;
  innerScrollTop: number;
  documentScrollTop: number;
  watchScroll: {
    before: FactoryWatchScrollMetrics;
    after: FactoryWatchScrollMetrics;
  };
  action: { x: number; y: number; width: number; height: number };
  initialComposer: { x: number; y: number; width: number; height: number };
  composer: { x: number; y: number; width: number; height: number };
}

export interface FactoryWatchScrollMetrics {
  testId: "factory-watch-scroll";
  x: number;
  y: number;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollLeft: number;
  scrollTop: number;
}

function sameBox(
  before: { x: number; y: number; width: number; height: number },
  after: { x: number; y: number; width: number; height: number },
): boolean {
  return (["x", "y", "width", "height"] as const).every(
    (key) => Math.abs(before[key] - after[key]) <= 1,
  );
}

async function outerScrollOffsets(body: Locator): Promise<FactoryOuterScrollOffset[]> {
  return await body.evaluate((element) => {
    const offsets: FactoryOuterScrollOffset[] = [];
    let current: Element | null = element;
    let depth = 0;
    while (current) {
      if (current instanceof HTMLElement) {
        offsets.push({
          depth,
          tag: current.tagName.toLowerCase(),
          id: current.id || null,
          testId: current.getAttribute("data-testid"),
          scrollLeft: current.scrollLeft,
          scrollTop: current.scrollTop,
        });
      }
      current = current.parentElement;
      depth += 1;
    }
    return offsets;
  });
}

function outerScrollDisplacements(
  before: FactoryOuterScrollOffset[],
  after: FactoryOuterScrollOffset[],
): FactoryOuterScrollDisplacement[] {
  if (before.length !== after.length) {
    throw new Error(
      `TC-128 compact Watch action changed the Factory ancestor chain while scrolling: ${String(before.length)} -> ${String(after.length)}.`,
    );
  }
  return before.flatMap((previous, index) => {
    const current = after[index];
    if (
      !current ||
      previous.depth !== current.depth ||
      previous.tag !== current.tag ||
      previous.id !== current.id ||
      previous.testId !== current.testId
    ) {
      throw new Error(
        `TC-128 compact Watch action replaced a Factory ancestor while scrolling at depth ${String(index)}.`,
      );
    }
    if (
      Math.abs(previous.scrollLeft - current.scrollLeft) <= 1 &&
      Math.abs(previous.scrollTop - current.scrollTop) <= 1
    ) {
      return [];
    }
    return [
      {
        anchor: {
          depth: previous.depth,
          tag: previous.tag,
          id: previous.id,
          testId: previous.testId,
        },
        before: { scrollLeft: previous.scrollLeft, scrollTop: previous.scrollTop },
        after: { scrollLeft: current.scrollLeft, scrollTop: current.scrollTop },
      },
    ];
  });
}

async function waitForLayoutPaint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function visibleWatchAnchor(body: Locator): Promise<Locator> {
  const anchors = body.locator('[data-testid^="factory-watch-job-"]').filter({ visible: true });
  const count = await anchors.count();
  if (count === 0) {
    throw new Error("TC-128 compact reachability requires a visible Factory Watch job anchor.");
  }
  return anchors.nth(count - 1);
}

async function uniqueOwningAction(anchor: Locator): Promise<Locator> {
  const owners = anchor.locator('xpath=ancestor-or-self::*[@role="button"]');
  const count = await owners.count();
  if (count !== 1) {
    throw new Error(
      `TC-128 compact reachability requires exactly one owning Watch action; found ${count}.`,
    );
  }
  const owner = owners.first();
  if (!(await owner.isVisible())) {
    throw new Error("TC-128 compact reachability owning Watch action is not visible.");
  }
  return owner;
}

async function watchScrollMetrics(owner: Locator): Promise<FactoryWatchScrollMetrics> {
  return await owner.evaluate((element) => {
    if (!(element instanceof HTMLElement)) {
      throw new Error("TC-128 compact Watch scroll owner is not an HTMLElement.");
    }
    const bounds = element.getBoundingClientRect();
    return {
      testId: "factory-watch-scroll" as const,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      clientWidth: element.clientWidth,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      scrollHeight: element.scrollHeight,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
    };
  });
}

async function uniqueVisibleWatchScroll(body: Locator): Promise<{
  owner: Locator;
  metrics: FactoryWatchScrollMetrics;
}> {
  const owners = body.locator('[data-testid="factory-watch-scroll"]');
  const visibleOwners = owners.filter({ visible: true });
  const [count, visibleCount] = await Promise.all([owners.count(), visibleOwners.count()]);
  if (visibleCount !== 1) {
    if (count === 1) {
      const metrics = await watchScrollMetrics(owners.first());
      if (metrics.clientHeight <= 0 || metrics.height <= 0) {
        throw new Error(
          `TC-128 compact Factory Watch viewport has zero height: ${JSON.stringify(metrics)}.`,
        );
      }
    }
    throw new Error(
      `TC-128 compact reachability requires exactly one visible Factory Watch scroll owner; found ${visibleCount}.`,
    );
  }
  const owner = visibleOwners.first();
  const metrics = await watchScrollMetrics(owner);
  if (metrics.clientHeight <= 0 || metrics.height <= 0) {
    throw new Error(
      `TC-128 compact Factory Watch viewport has zero height: ${JSON.stringify(metrics)}.`,
    );
  }
  if (!(await owner.isVisible())) {
    throw new Error("TC-128 compact Factory Watch scroll owner is not visible.");
  }
  return { owner, metrics };
}

async function requireActionInsideWatchScroll(action: Locator): Promise<void> {
  const owners = action.locator('xpath=ancestor::*[@data-testid="factory-watch-scroll"]');
  const count = await owners.count();
  if (count !== 1) {
    throw new Error(
      `TC-128 compact Watch action must belong to the Factory Watch scroll owner; found ${count} owning scroll regions.`,
    );
  }
  if (!(await owners.first().isVisible())) {
    throw new Error(
      "TC-128 compact Watch action does not belong to the visible Factory Watch scroll owner.",
    );
  }
}

function requireValidReachability(
  result: FactoryTerminalActionReachability,
  initialDocumentScrollTop: number,
): void {
  if (!result.owningActionLabel) {
    throw new Error("TC-128 compact reachability owning Watch action has no label.");
  }
  if (!result.initiallyBelowFold) {
    throw new Error("TC-128 compact Watch action was not initially below the composer fold.");
  }
  if (result.innerScrollTop <= 0) {
    throw new Error("TC-128 compact Watch action did not scroll its inner Factory content.");
  }
  if (result.documentScrollTop !== initialDocumentScrollTop) {
    throw new Error("TC-128 compact Watch action scrolled the document root.");
  }
  if (result.outerScrollDisplacements.length > 0) {
    throw new Error(
      `TC-128 compact Watch action scrolled outside the Factory content: ${JSON.stringify(result.outerScrollDisplacements)}.`,
    );
  }
  if (!result.composerStayedFixed) {
    throw new Error(
      `TC-128 compact Watch action moved the composer while scrolling: ${JSON.stringify(result.initialComposer)} -> ${JSON.stringify(result.composer)}.`,
    );
  }
  if (!result.clearsComposer) {
    throw new Error("TC-128 compact Watch action remains occluded by the composer.");
  }
  if (!result.hitTestable) {
    throw new Error("TC-128 compact Watch action is not hit-testable at both required points.");
  }
}

export async function compactFactoryTerminalActionReachability(input: {
  page: Page;
  body: Locator;
  composer: Locator;
}): Promise<FactoryTerminalActionReachability> {
  if (!(await input.body.isVisible()) || !(await input.composer.isVisible())) {
    throw new Error("TC-128 compact reachability requires visible Factory body and composer.");
  }
  await input.body.evaluate((element) => {
    for (const candidate of [element, ...element.querySelectorAll("*")]) {
      if (candidate instanceof HTMLElement && candidate.scrollHeight > candidate.clientHeight + 1) {
        candidate.scrollTop = 0;
      }
    }
  });
  await waitForLayoutPaint(input.page);
  const initialWatchScroll = await uniqueVisibleWatchScroll(input.body);
  if (Math.abs(initialWatchScroll.metrics.scrollTop) > 1) {
    throw new Error(
      `TC-128 compact Factory Watch viewport did not reset before reachability evidence: ${JSON.stringify(initialWatchScroll.metrics)}.`,
    );
  }
  const documentScrollTop = await input.page.evaluate(
    () => document.scrollingElement?.scrollTop ?? 0,
  );
  const initialOuterScrollOffsets = await outerScrollOffsets(input.body);
  const anchor = await visibleWatchAnchor(input.body);
  const anchorTestId = (await anchor.getAttribute("data-testid"))?.trim() ?? "";
  if (!anchorTestId.startsWith("factory-watch-job-")) {
    throw new Error("TC-128 compact reachability Watch anchor has no stable test ID.");
  }
  const action = await uniqueOwningAction(anchor);
  await requireActionInsideWatchScroll(action);
  const [initialActionBox, initialComposerBox] = await Promise.all([
    action.boundingBox(),
    input.composer.boundingBox(),
  ]);
  if (!initialActionBox || !initialComposerBox) {
    throw new Error("TC-128 Watch action or composer has no initial layout box.");
  }
  const initiallyBelowFold =
    initialActionBox.y + initialActionBox.height > initialComposerBox.y + 1;

  await action.scrollIntoViewIfNeeded();
  await waitForLayoutPaint(input.page);

  const [actionBox, composerBox] = await Promise.all([
    action.boundingBox(),
    input.composer.boundingBox(),
  ]);
  if (!actionBox || !composerBox) {
    throw new Error("TC-128 Watch action or composer has no reachable layout box.");
  }
  const finalWatchScroll = await uniqueVisibleWatchScroll(input.body);
  await requireActionInsideWatchScroll(action);
  const [finalWatchScrollMetrics, hitTestable, finalOuterScrollOffsets] = await Promise.all([
    watchScrollMetrics(finalWatchScroll.owner),
    action.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [
        [bounds.left + bounds.width / 2, bounds.top + bounds.height / 2],
        [bounds.left + bounds.width / 2, bounds.bottom - 1],
      ].every(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return hit === element || (hit instanceof Node && element.contains(hit));
      });
    }),
    outerScrollOffsets(input.body),
  ]);
  const finalDocumentScrollTop = await input.page.evaluate(
    () => document.scrollingElement?.scrollTop ?? 0,
  );
  const owningActionLabel =
    (await action.getAttribute("aria-label"))?.trim() ||
    (await action.innerText()).replace(/\s+/g, " ").trim();
  const displacedOuterScroll = outerScrollDisplacements(
    initialOuterScrollOffsets,
    finalOuterScrollOffsets,
  );
  const result: FactoryTerminalActionReachability = {
    anchorTestId,
    owningActionLabel,
    initiallyBelowFold,
    composerStayedFixed: sameBox(initialComposerBox, composerBox),
    outerScrollDisplacements: displacedOuterScroll,
    clearsComposer: actionBox.y + actionBox.height <= composerBox.y + 1,
    hitTestable,
    innerScrollTop: finalWatchScrollMetrics.scrollTop,
    documentScrollTop: finalDocumentScrollTop,
    watchScroll: {
      before: initialWatchScroll.metrics,
      after: finalWatchScrollMetrics,
    },
    action: actionBox,
    initialComposer: initialComposerBox,
    composer: composerBox,
  };
  requireValidReachability(result, documentScrollTop);
  return result;
}
