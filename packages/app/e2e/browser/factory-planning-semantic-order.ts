const RESPONSIVE_FACTORY_PLANNING_CHROME = new Set([
  "workspace-overlay-scrollbar",
  "workspace-overlay-scrollbar-grab",
  "workspace-overlay-scrollbar-thumb",
  "agent-thinking-selector",
  "mode-control",
]);
const RESPONSIVE_AGENT_FEATURE_PREFIX = "agent-feature-";

const REQUIRED_COMPACT_FACTORY_AGENT_CONTROLS = [
  "agent-controls-thinking",
  "mode-control",
] as const;
const FAST_MODE_FEATURE_ID = "fast_mode";

export interface FactoryPlanningSemanticToken {
  token: string;
  source: "data-testid" | "aria-label" | "text";
  composerOwned: boolean;
}

export type FactoryPlannerFeatureCapability =
  | { id: string; type: "toggle"; value: boolean }
  | { id: string; type: "select"; value: string | null };

export interface CompactFactoryAgentControlInventory {
  controlIds: string[];
  featureControlIds: string[];
}

export function collectFactoryPlanningSemanticOrder(
  planningRoot: HTMLElement,
): FactoryPlanningSemanticToken[] {
  const messageInputs = [
    ...planningRoot.querySelectorAll('[data-testid="message-input-root"]'),
  ].filter((element): element is HTMLElement => element instanceof HTMLElement);
  const chatScrolls = [
    ...planningRoot.querySelectorAll('[data-testid="agent-chat-scroll"]'),
  ].filter((element): element is HTMLElement => element instanceof HTMLElement);
  let composerBoundary: HTMLElement | null = null;
  if (messageInputs.length === 1 && chatScrolls.length === 1) {
    let candidate = messageInputs[0]?.parentElement ?? null;
    while (candidate && candidate !== planningRoot && !candidate.contains(chatScrolls[0])) {
      candidate = candidate.parentElement;
    }
    if (candidate && candidate !== planningRoot) composerBoundary = candidate;
  }
  return [
    ...planningRoot.querySelectorAll(
      '[data-testid], [aria-label], button, input, textarea, [role="button"]',
    ),
  ].flatMap((element): FactoryPlanningSemanticToken[] => {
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
    const testId = element.getAttribute("data-testid")?.trim();
    const ariaLabel = element.getAttribute("aria-label")?.trim();
    const text = (
      (element instanceof HTMLElement ? element.innerText : undefined) ??
      element.textContent ??
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
    const token = testId || ariaLabel || text;
    if (!token) return [];
    let source: FactoryPlanningSemanticToken["source"] = "text";
    if (testId) source = "data-testid";
    else if (ariaLabel) source = "aria-label";
    return [
      {
        token,
        source,
        composerOwned: Boolean(composerBoundary?.contains(element)),
      },
    ];
  });
}

export function factoryPlannerFeatureControlIds(
  advertisedFeatures: readonly FactoryPlannerFeatureCapability[] | undefined,
): string[] {
  if (!advertisedFeatures) {
    throw new Error("Factory agent controls require an independent planner feature snapshot");
  }
  const featureIds = advertisedFeatures.map((feature) => feature.id);
  if (featureIds.some((featureId) => featureId.length === 0)) {
    throw new Error("Factory planner feature IDs must be nonempty");
  }
  if (new Set(featureIds).size !== featureIds.length) {
    throw new Error("Factory planner feature snapshot contains duplicate feature IDs");
  }
  const fastMode = advertisedFeatures.find((feature) => feature.id === FAST_MODE_FEATURE_ID);
  if (fastMode && (fastMode.type !== "toggle" || fastMode.value !== true)) {
    throw new Error("Factory planner advertises Fast mode but it is not an enabled toggle");
  }
  return featureIds.map((featureId) => `${RESPONSIVE_AGENT_FEATURE_PREFIX}${featureId}`);
}

export function compactFactoryAgentControlInventory(
  renderedControlIds: readonly string[],
  advertisedFeatures: readonly FactoryPlannerFeatureCapability[] | undefined,
): CompactFactoryAgentControlInventory {
  const featureControlIds = factoryPlannerFeatureControlIds(advertisedFeatures);
  const expected = [...REQUIRED_COMPACT_FACTORY_AGENT_CONTROLS, ...featureControlIds];
  if (
    renderedControlIds.length !== expected.length ||
    renderedControlIds.some((controlId, index) => controlId !== expected[index])
  ) {
    throw new Error(
      `Factory compact controls must match the planner feature snapshot after Thinking then Mode; expected ${JSON.stringify(expected)}, received ${JSON.stringify(renderedControlIds)}`,
    );
  }
  return { controlIds: expected, featureControlIds };
}

export function factoryPlanningSemanticCore(
  semanticOrder: readonly FactoryPlanningSemanticToken[],
): FactoryPlanningSemanticToken[] {
  const core = semanticOrder.filter(
    ({ token, source, composerOwned }) =>
      !(
        source === "data-testid" &&
        composerOwned &&
        (RESPONSIVE_FACTORY_PLANNING_CHROME.has(token) ||
          token.startsWith(RESPONSIVE_AGENT_FEATURE_PREFIX))
      ),
  );
  if (core.length === 0) {
    throw new Error("Factory planning semantic core is empty");
  }
  return core;
}
