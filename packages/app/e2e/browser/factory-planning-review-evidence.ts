export interface FactoryPlanningReviewEvidenceInput {
  expectedTitle: string;
  expectedOriginalGoal: string;
  visibleTitle: string;
  visibleOutcome: string;
  visibleBrief: string;
  reviewedBrief: string;
  reviewedOriginalGoal: string;
}

export interface FactoryPlanningReviewEvidence {
  title: string;
  outcome: string;
  brief: string;
  visualDirection: string;
  constraints: string;
  assumptionsAndDelivery: string;
}

const LOCAL_DELIVERY_AUTHORITY =
  "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.";

export function normalizeFactoryReviewText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function factoryReviewBriefSection(brief: string, heading: string): string | null {
  const sections = factoryReviewBriefSections(brief, heading);
  return sections.length === 1 ? sections[0]! : null;
}

function factoryReviewBriefSections(brief: string, heading: string): string[] {
  const lines = visibleMarkdownLines(brief);
  const expected = heading.trim().toLowerCase();
  return lines.flatMap((line) => {
    if (!line.topLevel || headingLabel(line.text) !== expected) return [];
    const level = headingLevel(line.text);
    if (level === null) return [];
    const nextSection = lines.find((candidate) => {
      if (candidate.line <= line.line || !candidate.topLevel) return false;
      const nextLevel = headingLevel(candidate.text);
      return nextLevel !== null && nextLevel <= level;
    });
    const section = lines
      .filter(
        (candidate) =>
          candidate.line > line.line && (nextSection == null || candidate.line < nextSection.line),
      )
      .map((candidate) => candidate.text)
      .join("\n")
      .trim();
    return [section];
  });
}

export function validateFactoryPlanningReviewEvidence(
  input: FactoryPlanningReviewEvidenceInput,
): FactoryPlanningReviewEvidence {
  const expectedTitle = normalizeFactoryReviewText(input.expectedTitle);
  const expectedGoal = normalizeFactoryReviewText(input.expectedOriginalGoal);
  const title = normalizeFactoryReviewText(input.visibleTitle);
  const outcome = normalizeFactoryReviewText(input.visibleOutcome);
  const visibleBrief = normalizeFactoryReviewText(input.visibleBrief);
  const reviewedBrief = normalizeFactoryReviewText(input.reviewedBrief);
  const reviewedOriginalGoal = normalizeFactoryReviewText(input.reviewedOriginalGoal);

  requireEqual(title, expectedTitle, "visible approved title");
  requireEqual(reviewedOriginalGoal, expectedGoal, "reviewed original goal");
  requireEqual(outcome, expectedGoal, "visible approved outcome");
  requireEqual(visibleBrief, reviewedBrief, "visible approved brief");

  const outcomeSection = requireSection(input.reviewedBrief, "Outcome");
  requireEqual(normalizeFactoryReviewText(outcomeSection), expectedGoal, "Outcome section");

  const visualDirection = requireSection(input.reviewedBrief, "Experience and visual direction");
  const visibleVisualDirection = visibleTopLevelLines(visualDirection).join("\n");
  if (!noSuppliedDesignStatement(visibleVisualDirection)) {
    throw new Error(
      "Factory visual direction records that no brand or visual reference was supplied.",
    );
  }
  const directionChoice = validateFactoryPlanningDirectionChoice(visibleVisualDirection);
  requireOwnedProductSpecificSystem(
    visibleVisualDirection,
    directionChoice.options[directionChoice.selectedIndex].name,
    "visual direction requires a product-specific system",
  );
  requireGenericPresetRejection(visibleVisualDirection, directionChoice);
  requireMatch(
    visibleVisualDirection,
    /\b(?:research[^.\n]{0,80}proportionate|proportionate[^.\n]{0,80}research)\b/i,
    "visual direction keeps research proportionate",
  );

  const constraints = requireSection(input.reviewedBrief, "Constraints and source material");
  requireMatch(constraints, /\blocal\b/i, "constraints keep the product local");
  if (hasAffirmativeDeploymentContradiction(constraints)) {
    throw new Error("Factory constraints must not authorize deployment.");
  }

  const assumptionsAndDelivery = requireSection(input.reviewedBrief, "Assumptions and delivery");
  const deliveryAuthority = requireSection(assumptionsAndDelivery, "Delivery authority");
  requireEqual(
    normalizeFactoryReviewText(deliveryAuthority),
    LOCAL_DELIVERY_AUTHORITY,
    "Delivery authority section",
  );

  return {
    title,
    outcome,
    brief: visibleBrief,
    visualDirection: normalizeFactoryReviewText(visualDirection),
    constraints: normalizeFactoryReviewText(constraints),
    assumptionsAndDelivery: normalizeFactoryReviewText(assumptionsAndDelivery),
  };
}

function hasAffirmativeDeploymentContradiction(value: string): boolean {
  if (
    /\bdeployment\s+is\s+not\s+only\s+(?:approved|allowed|authorized|permitted|requested|required)\s+but\s+(?:also\s+)?(?:approved|allowed|authorized|permitted|requested|required)\b/i.test(
      value,
    )
  ) {
    return true;
  }
  const patterns = [
    {
      expression:
        /\bdeploy(?:\s+(?:the|this|our)\s+(?:app|application|product|site|service))?\s+(?:publicly|to\s+production)\b/gi,
      negativePrefix: /\b(?:not|never|don['’]t|doesn['’]t|didn['’]t)\s*$/i,
    },
    {
      expression:
        /\bdeployment\s+is\s+(?:approved|allowed|authorized|permitted|requested|required)\b/gi,
      negativePrefix: /\bno\s*$/i,
    },
    {
      expression:
        /\b(?:public|production)\s+deployment\s+(?:is\s+)?(?:approved|allowed|authorized|permitted|requested|required)\b/gi,
      negativePrefix: /\bno\s*$/i,
    },
    {
      expression:
        /\b(?:approve(?:s|d)?|allow(?:s|ed)?|authorize(?:s|d)?|permit(?:s|ted)?|request(?:s|ed)?|require(?:s|d)?)\s+(?:public\s+|production\s+)?deployment\b/gi,
      negativePrefix: /\b(?:not|never|don['’]t|doesn['’]t|didn['’]t)\s*$/i,
    },
  ];
  return patterns.some(({ expression, negativePrefix }) =>
    [...value.matchAll(expression)].some((match) => {
      const prefix = value.slice(0, match.index);
      return !negativePrefix.test(prefix);
    }),
  );
}

export interface FactoryPlanningDirectionChoice {
  options: readonly [DirectionOption, DirectionOption];
  selectedIndex: 0 | 1;
}

export function validateFactoryPlanningDirectionChoice(
  visualDirection: string,
): FactoryPlanningDirectionChoice {
  requireMatch(
    visualDirection,
    /\b(?:teacher|music)\b|\baudience-?\s*(?:and|&)\s*job-grounded\b/i,
    "visual direction is grounded in the target user",
  );
  requireMatch(visualDirection, /\blesson\b/i, "visual direction is grounded in the target job");
  return requireConcreteDirectionChoice(visualDirection);
}

function headingLevel(line: string): number | null {
  const match = /^(#{1,6})\s+/.exec(line.trim());
  return match?.[1]?.length ?? null;
}

function headingLabel(line: string): string | null {
  const trimmed = line.trim();
  const level = headingLevel(trimmed);
  return level === null ? null : trimmed.slice(level).trim().toLowerCase();
}

function noSuppliedDesignStatement(value: string): boolean {
  return (
    /\bno\s+(?:existing\s+)?(?:design\s+system|brand|visual\s+direction|visual\s+reference)\b[^.!?\n]{0,160}\b(?:supplied|provided)\b/i.test(
      value,
    ) ||
    /\bno\s+(?:existing\s+brand|supplied\s+(?:visual\s+)?reference|visual\s+direction)\b/i.test(
      value,
    )
  );
}

function requireSection(brief: string, heading: string): string {
  const sections = factoryReviewBriefSections(brief, heading);
  if (sections.length !== 1) {
    throw new Error(
      "Factory approved brief requires exactly one " +
        heading +
        " section; found " +
        String(sections.length) +
        ".",
    );
  }
  const section = sections[0]!;
  if (!section) {
    throw new Error("Factory approved brief has an empty " + heading + " section.");
  }
  return section;
}

function requireEqual(actual: string, expected: string, label: string): void {
  if (actual !== expected) {
    throw new Error(
      "Factory " +
        label +
        " mismatch: expected " +
        JSON.stringify(expected) +
        ", received " +
        JSON.stringify(actual) +
        ".",
    );
  }
}

function requireMatch(value: string, pattern: RegExp, label: string): void {
  if (!pattern.test(value)) throw new Error("Factory " + label + ".");
}

export interface DirectionOption {
  name: string;
  tradeoff: string;
}

function requireConcreteDirectionChoice(visualDirection: string): FactoryPlanningDirectionChoice {
  const structured = parseStructuredDirectionDecision(visualDirection);
  if (structured) return structured;
  requireMatch(
    visualDirection,
    /\b(?:compare|compares|compared|considered)\b[^.\n]{0,180}\btwo\b[^.\n]{0,120}\b(?:directions?|approaches?)\b/i,
    "visual direction compares two directions",
  );
  const options = parseDirectionOptions(visualDirection);
  if (!options) {
    throw new Error(
      "Factory approved visual direction must name two concrete alternatives with separate tradeoffs.",
    );
  }
  const [first, second] = options;
  const firstName = normalizeFactoryReviewText(first.name);
  const firstTradeoff = first.tradeoff;
  const secondName = normalizeFactoryReviewText(second.name);
  const secondTradeoff = second.tradeoff;
  if (!firstName || !secondName) {
    throw new Error("Factory approved visual direction alternatives must be distinct and named.");
  }
  const firstMotifs = motifTokens(firstName);
  const secondMotifs = motifTokens(secondName);
  if (firstMotifs.length === 0 || secondMotifs.length === 0) {
    throw new Error(
      "Factory approved visual direction alternatives must each name a concrete visual motif.",
    );
  }
  const firstIdentity = identityTokens(firstName);
  const secondIdentity = identityTokens(secondName);
  if (tokenSignature(firstIdentity) === tokenSignature(secondIdentity)) {
    throw new Error("Factory approved visual direction alternatives must be distinct and named.");
  }
  if (!hasAffirmativeTradeoff(firstTradeoff) || !hasAffirmativeTradeoff(secondTradeoff)) {
    throw new Error(
      "Factory approved visual direction must attach a tradeoff to each named alternative.",
    );
  }
  const selection = parseDirectionSelection(visualDirection, [firstIdentity, secondIdentity]);
  if (!selection) {
    throw new Error("Factory approved visual direction must select one named alternative.");
  }
  const selectedTokens = identityTokens(selection.primary);
  if (selectedTokens.length < 2) {
    throw new Error(
      "Factory approved visual direction selection must name a concrete offered motif.",
    );
  }
  const matchingOptions = [firstIdentity, secondIdentity].filter((tokens) =>
    selectedTokens.every((token) => tokens.includes(token)),
  );
  if (matchingOptions.length !== 1) {
    throw new Error(
      "Factory approved visual direction selection must identify exactly one offered alternative.",
    );
  }
  const selectedIndex = [firstIdentity, secondIdentity].findIndex((tokens) =>
    selectedTokens.every((token) => tokens.includes(token)),
  );
  requireValidSecondaryInfluence(selection.secondary, selectedIndex as 0 | 1, [
    firstIdentity,
    secondIdentity,
  ]);
  return { options, selectedIndex: selectedIndex as 0 | 1 };
}

const STRUCTURED_DIRECTION_LABELS = [
  "Direction A",
  "Direction A fit",
  "Direction A tradeoff",
  "Direction B",
  "Direction B fit",
  "Direction B tradeoff",
  "Selected direction",
  "Selection reason",
  "Product system",
  "System axis 1",
  "System axis 2",
  "Generic inheritance",
  "Research scope",
] as const;
const STRUCTURED_DIRECTION_VALUE_LIMIT = 500;

type StructuredDirectionLabel = (typeof STRUCTURED_DIRECTION_LABELS)[number];

function parseStructuredDirectionDecision(
  visualDirection: string,
): FactoryPlanningDirectionChoice | null {
  const values = structuredDirectionValues(visualDirection);
  if (!values) return null;
  const options: [DirectionOption, DirectionOption] = [
    {
      name: values.get("Direction A")!,
      tradeoff: values.get("Direction A tradeoff")!,
    },
    {
      name: values.get("Direction B")!,
      tradeoff: values.get("Direction B tradeoff")!,
    },
  ];
  const identities: [string[], string[]] = [
    structuredDirectionIdentityTokens(options[0].name),
    structuredDirectionIdentityTokens(options[1].name),
  ];
  validateStructuredOptions(options, identities);
  validateStructuredSupport(values, options, identities);
  const selectedIndex = structuredSelectedIndex(visualDirection, values, identities);
  validateStructuredProductSystem(values, options[selectedIndex].name);
  if (proseClauses(visualDirection).some(hasAffirmativeGenericAdoption)) {
    throw new Error("Factory visual direction rejects an inherited generic preset.");
  }
  return { options, selectedIndex };
}

function structuredDirectionValues(
  visualDirection: string,
): Map<StructuredDirectionLabel, string> | null {
  const values = new Map<string, string>();
  const matchedLabels: string[] = [];
  for (const line of visibleTopLevelLines(visualDirection)) {
    const match = /^([A-Za-z0-9 ]+):\s*(.+)$/.exec(line);
    if (!match || !STRUCTURED_DIRECTION_LABELS.includes(match[1] as StructuredDirectionLabel)) {
      continue;
    }
    if (values.has(match[1]!)) {
      throw new Error(`Factory approved visual direction repeats ${match[1]}.`);
    }
    matchedLabels.push(match[1]!);
    values.set(match[1]!, normalizeFactoryReviewText(match[2] ?? ""));
  }
  if (matchedLabels.length === 0) return null;
  const missingLabel = STRUCTURED_DIRECTION_LABELS.find((label) => !values.get(label));
  if (missingLabel) {
    throw new Error(`Factory approved visual direction is missing ${missingLabel}.`);
  }
  if (matchedLabels.some((label, index) => label !== STRUCTURED_DIRECTION_LABELS[index])) {
    throw new Error("Factory approved visual direction design decision fields are out of order.");
  }
  for (const label of STRUCTURED_DIRECTION_LABELS) {
    const value = values.get(label)!;
    if (value.length > STRUCTURED_DIRECTION_VALUE_LIMIT) {
      throw new Error(`Factory approved visual direction ${label} exceeds 500 characters.`);
    }
    if (structuredPlaceholder(value)) {
      throw new Error(`Factory approved visual direction ${label} is a placeholder.`);
    }
  }
  return values as Map<StructuredDirectionLabel, string>;
}

function validateStructuredOptions(
  options: readonly [DirectionOption, DirectionOption],
  identities: readonly [string[], string[]],
): void {
  if (
    identities[0].length === 0 ||
    identities[1].length === 0 ||
    motifTokens(options[0].name).length === 0 ||
    motifTokens(options[1].name).length === 0 ||
    tokenSignature(identities[0]) === tokenSignature(identities[1])
  ) {
    throw new Error("Factory approved visual direction alternatives must be distinct and named.");
  }
}

function validateStructuredSupport(
  values: ReadonlyMap<StructuredDirectionLabel, string>,
  options: readonly [DirectionOption, DirectionOption],
  identities: readonly [string[], string[]],
): void {
  for (const [label, value] of [
    ["Direction A fit", values.get("Direction A fit")!],
    ["Direction B fit", values.get("Direction B fit")!],
    ["Selection reason", values.get("Selection reason")!],
  ] as const) {
    if (!structuredSubstantive(value)) {
      throw new Error(`Factory approved visual direction has no substantive ${label}.`);
    }
  }
  for (const [label, value, identity] of [
    ["Direction A fit", values.get("Direction A fit")!, identities[0]],
    ["Direction B fit", values.get("Direction B fit")!, identities[1]],
  ] as const) {
    const fitIdentity = structuredDirectionIdentityTokens(value);
    if (
      !identity.some((token) => fitIdentity.includes(token)) ||
      /\b(?:does\s+not|doesn't|cannot|can't)\s+(?:fit|support|serve|suit)\b/i.test(value) ||
      /\b(?:should|must)\s+be\s+avoided\b/i.test(value)
    ) {
      throw new Error(`Factory approved visual direction ${label} must identify its alternative.`);
    }
  }
  for (const [label, value, identity] of [
    ["Direction A tradeoff", options[0].tradeoff, identities[0]],
    ["Direction B tradeoff", options[1].tradeoff, identities[1]],
  ] as const) {
    const consequence = /^Risk\s*[—-]\s*(.+)$/i.exec(value)?.[1];
    if (
      !consequence ||
      !structuredSubstantive(consequence) ||
      structuredNegatesTradeoff(consequence) ||
      !identity.some((token) => structuredDirectionIdentityTokens(consequence).includes(token))
    ) {
      throw new Error(`Factory approved visual direction has no affirmative ${label}.`);
    }
  }
}

function structuredSelectedIndex(
  visualDirection: string,
  values: ReadonlyMap<StructuredDirectionLabel, string>,
  identities: readonly [string[], string[]],
): 0 | 1 {
  if (hasSymmetricDecisionLanguage(visualDirection, identities)) {
    throw new Error("Factory approved visual direction must select one named alternative.");
  }
  const selected = values.get("Selected direction")!;
  if (!/^[AB]$/i.test(selected)) {
    throw new Error("Factory approved visual direction must select exactly Direction A or B.");
  }
  const selectedIndex = selected.toUpperCase() === "A" ? 0 : 1;
  const selectedIdentity = identities[selectedIndex];
  const otherIdentity = identities[selectedIndex === 0 ? 1 : 0];
  const reason = values.get("Selection reason")!;
  if (!structuredReasonNamesSelectedIdentity(reason, selectedIdentity, otherIdentity)) {
    throw new Error(
      "Factory approved visual direction selection reason must identify the selected alternative.",
    );
  }
  if (structuredReasonPrefersOther(reason, selectedIdentity, otherIdentity)) {
    throw new Error(
      "Factory approved visual direction selection reason must not prefer the unselected alternative.",
    );
  }
  if (!structuredSubstantive(reason)) {
    throw new Error("Factory approved visual direction selection reason must be substantive.");
  }
  requireMatch(
    reason,
    /\b(?:audience|job|teacher|lesson|user|workflow|task|note|ready|readiness)\b/i,
    "visual direction selection reason is grounded in the target user or job",
  );
  return selectedIndex;
}

function validateStructuredProductSystem(
  values: ReadonlyMap<StructuredDirectionLabel, string>,
  selectedDirectionName: string,
): void {
  const productSystem = values.get("Product system")!;
  const productSpecificSystem = ownedProductSpecificSystem(productSystem, selectedDirectionName);
  if (!productSpecificSystem) {
    throw new Error(
      "Factory visual direction product system must use the bare phrase, visual phrase, or full selected direction name.",
    );
  }
  const constructionPrefix = productSystem.slice(0, productSpecificSystem.index);
  if (
    !/^(?:Build|Create|Develop)\b/.test(productSystem) ||
    /\b(?:no|not|never|without|avoid(?:ing)?|except(?:ing)?|exclud(?:e|ing))\b/i.test(
      constructionPrefix,
    ) ||
    !proseClauses(productSystem).some((clause) =>
      hasAffirmativeProductSpecificConstruction(clause, selectedDirectionName),
    )
  ) {
    throw new Error("Factory visual direction affirmatively constructs a product-specific system.");
  }
  const axis1 = structuredSystemAxis("System axis 1", values.get("System axis 1")!);
  const axis2 = structuredSystemAxis("System axis 2", values.get("System axis 2")!);
  if (axis1.axis === axis2.axis) {
    throw new Error(
      "Factory approved visual direction system axes must use distinct canonical names.",
    );
  }
  if (normalizedSystemDecision(axis1.decision) === normalizedSystemDecision(axis2.decision)) {
    throw new Error(
      "Factory approved visual direction system axes must record distinct decisions.",
    );
  }
  const genericInheritance = values.get("Generic inheritance")!;
  const genericRationale = /^Reject\s*[—-]\s*do not\s+(.+)$/i.exec(genericInheritance)?.[1];
  if (
    !genericRationale ||
    !structuredSubstantive(genericRationale) ||
    !/(?:\bgeneric\b[^.!?]{0,80}\b(?:preset|template|theme|design\s+system)\b|\b(?:Factory|OpenFactory|Quiet Factory)\b)/i.test(
      genericRationale,
    )
  ) {
    throw new Error(
      "Factory visual direction generic inheritance must use Reject — do not and name generic or Factory identity inheritance.",
    );
  }
  const researchScope = values.get("Research scope")!;
  const researchRationale = /^Proportionate\s*[—-]\s*(.+)$/i.exec(researchScope)?.[1];
  if (
    /<[^>]+>/.test(researchScope) ||
    !researchRationale ||
    structuredPlaceholder(researchRationale) ||
    !structuredSubstantive(researchRationale) ||
    !hasBoundedResearchGrounding(researchRationale)
  ) {
    throw new Error("Factory visual direction records a bounded proportionate research scope.");
  }
}

function structuredPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return (
    /^<[^>]+>$/.test(trimmed) ||
    /^(?:tbd|todo|pending|none|n\/?a|unknown|not yet defined|to (?:clarify|define|finalize|determine))(?:\b|[.!?])/i.test(
      trimmed,
    )
  );
}

function structuredSubstantive(value: string): boolean {
  return wordTokens(value).filter((token) => token.length > 1).length >= 6;
}

function structuredDirectionIdentityTokens(value: string): string[] {
  const ignored = new Set([
    "a",
    "an",
    "approach",
    "b",
    "concept",
    "default",
    "design",
    "direction",
    "generic",
    "one",
    "option",
    "style",
    "the",
    "two",
    "visual",
  ]);
  return wordTokens(value).filter((token) => token.length >= 3 && !ignored.has(token));
}

function structuredReasonNamesSelectedIdentity(
  value: string,
  selectedTokens: readonly string[],
  otherTokens: readonly string[],
): boolean {
  const reasonTokens = wordTokens(value);
  const normalizedReason = reasonTokens.join(" ");
  const normalizedSelected = selectedTokens.join(" ");
  if (normalizedSelected && normalizedReason.includes(normalizedSelected)) return true;
  const other = new Set(otherTokens);
  return selectedTokens.some((token) => !other.has(token) && reasonTokens.includes(token));
}

function structuredReasonPrefersOther(
  value: string,
  _selectedTokens: readonly string[],
  otherTokens: readonly string[],
): boolean {
  const normalizedReason = wordTokens(value).join(" ");
  const normalizedOther = otherTokens.join(" ");
  if (!normalizedOther) return false;
  const otherIndex = normalizedReason.indexOf(normalizedOther);
  if (otherIndex < 0) return false;
  const before = normalizedReason.slice(Math.max(0, otherIndex - 32), otherIndex);
  const after = normalizedReason.slice(otherIndex + normalizedOther.length, otherIndex + 96);
  return (
    /\b(?:prefer|choose|select)(?:s|ed)?\s+(?:the\s+)?$/i.test(before) ||
    /^\s+(?:(?:is|would\s+be)\s+)?(?:(?:clearly|materially|far|much|decisively)\s+){0,2}(?:the\s+)?(?:better|best|preferred|superior|stronger)\b/i.test(
      after,
    )
  );
}

function structuredNegatesTradeoff(value: string): boolean {
  return (
    /^(?:none|nothing|n\/?a|tbd|todo|pending)\b/i.test(value) ||
    /\b(?:no|not)\s+(?:[\p{L}\p{N}-]+\s+){0,3}(?:risk|downside|limitation|trade-?off)\b/iu.test(
      value,
    ) ||
    /\b(?:risk|downside|limitation|trade-?off)\s+of\s+(?:none|nothing)\b/i.test(value)
  );
}

const STRUCTURED_SYSTEM_AXES = new Set([
  "composition",
  "density",
  "typography",
  "color",
  "status",
  "components",
  "interaction",
  "responsive",
  "accessibility",
]);

function structuredSystemAxis(
  label: "System axis 1" | "System axis 2",
  value: string,
): { axis: string; decision: string } {
  const match = /^([a-z]+)\s+(?:—|-)\s+(.+)$/.exec(value);
  if (!match || !STRUCTURED_SYSTEM_AXES.has(match[1]!)) {
    throw new Error(
      `Factory approved visual direction ${label} must use an exact canonical axis and concrete decision.`,
    );
  }
  const decision = match[2]!.trim();
  if (
    structuredPlaceholder(decision) ||
    !structuredSubstantive(decision) ||
    copiedStructuredSystemAxisList(decision)
  ) {
    throw new Error(
      `Factory approved visual direction ${label} must record a substantive concrete decision.`,
    );
  }
  return { axis: match[1]!, decision };
}

function copiedStructuredSystemAxisList(value: string): boolean {
  const tokens = wordTokens(value);
  const tokenSet = new Set(tokens);
  return (
    [...STRUCTURED_SYSTEM_AXES].every((axis) => tokenSet.has(axis)) ||
    (tokens.length > 0 &&
      tokens.every(
        (token) => STRUCTURED_SYSTEM_AXES.has(token) || token === "and" || token === "or",
      ))
  );
}

function normalizedSystemDecision(value: string): string {
  return wordTokens(value.normalize("NFKC")).join(" ");
}

function wordTokens(value: string): string[] {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function hasBoundedResearchGrounding(value: string): boolean {
  if (
    /\b(?:unlimited|unbounded)\b/i.test(value) ||
    /\bas\s+(?:much|many)\s+(?:external\s+)?(?:research|references?|evidence)\s+as\s+possible\b/i.test(
      value,
    ) ||
    /\b(?:before|ahead\s+of|rather\s+than)\s+(?:considering|understanding|grounding\s+in)\b[^.!?]{0,50}\b(?:audience|job|workflow|task)\b/i.test(
      value,
    ) ||
    /\b(?:ignore|ignoring|regardless\s+of)\b[^.!?]{0,40}\b(?:audience|job|workflow|task)\b/i.test(
      value,
    )
  ) {
    return false;
  }
  return (
    /\b(?:audience|user|users|customer|customers|teacher|teachers|job|jobs|workflow|task|tasks|journey|problem)\b/i.test(
      value,
    ) ||
    /\b(?:no|without)\s+(?:external\s+)?(?:reference|references|research)\b/i.test(value) ||
    /\b(?:external\s+)?(?:reference|references|research)\s+(?:is|are)\s+(?:not needed|unavailable)\b/i.test(
      value,
    ) ||
    /\bsupplied\s+(?:evidence|references?|research)\b/i.test(value) ||
    /\bevidence\s+gap\b/i.test(value)
  );
}

interface VisibleMarkdownLine {
  line: number;
  text: string;
  topLevel: boolean;
}

function visibleTopLevelLines(markdown: string): string[] {
  return visibleMarkdownLines(markdown)
    .filter((line) => line.topLevel)
    .map((line) => line.text);
}

function visibleMarkdownLines(markdown: string): VisibleMarkdownLine[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const visible: VisibleMarkdownLine[] = [];
  let fence: { marker: "`" | "~"; length: number } | null = null;
  let inComment = false;
  for (const [index, rawLine] of lines.entries()) {
    if (fence) {
      const fenceMatch = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(rawLine);
      if (
        fenceMatch &&
        fenceMatch[2]![0] === fence.marker &&
        fenceMatch[2]!.length >= fence.length &&
        fenceMatch[3]!.trim() === ""
      ) {
        fence = null;
      }
      continue;
    }
    const commentResult = stripHtmlComments(rawLine, inComment);
    inComment = commentResult.inComment;
    const withoutComments = commentResult.text;
    const fenceMatch = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(withoutComments);
    if (fenceMatch) {
      fence = {
        marker: fenceMatch[2]![0] as "`" | "~",
        length: fenceMatch[2]!.length,
      };
      continue;
    }
    if (/^(?: {4}|\t)/.test(withoutComments)) continue;
    const text = withoutComments.trimEnd();
    if (!text.trim()) continue;
    visible.push({ line: index, text, topLevel: text === text.trimStart() });
  }
  return visible;
}

function stripHtmlComments(
  line: string,
  initialInComment: boolean,
): { text: string; inComment: boolean } {
  let rest = line;
  let result = "";
  let inComment = initialInComment;
  while (rest) {
    if (inComment) {
      const end = rest.indexOf("-->");
      if (end < 0) return { text: result, inComment };
      inComment = false;
      rest = rest.slice(end + 3);
      continue;
    }
    const start = rest.indexOf("<!--");
    if (start < 0) return { text: result + rest, inComment };
    result += rest.slice(0, start);
    inComment = true;
    rest = rest.slice(start + 4);
  }
  return { text: result, inComment };
}

function parseDirectionOptions(visualDirection: string): [DirectionOption, DirectionOption] | null {
  const parenthesized =
    /:\s*([^()\n]{3,180})\s*\(([^)]{3,260})\)\s+and\s+([^()\n]{3,180})\s*\(([^)]{3,260})\)/i.exec(
      visualDirection,
    );
  if (parenthesized) {
    return [
      { name: parenthesized[1] ?? "", tradeoff: parenthesized[2] ?? "" },
      { name: parenthesized[3] ?? "", tradeoff: parenthesized[4] ?? "" },
    ];
  }

  const markers = [...visualDirection.matchAll(/\(([12])\)/g)].map((match) => match[1]);
  if (markers.length !== 2 || markers[0] !== "1" || markers[1] !== "2") return null;
  const numbered =
    /:\s*\(1\)\s*([^,;\n]{3,120}),\s*([^;\n]{3,320});\s*\(2\)\s*([^,;\n]{3,120}),\s*([^.;\n]{3,320})(?:\.|\n|$)/i.exec(
      visualDirection,
    );
  if (!numbered) return null;
  return [
    { name: numbered[1] ?? "", tradeoff: numbered[2] ?? "" },
    { name: numbered[3] ?? "", tradeoff: numbered[4] ?? "" },
  ];
}

interface DirectionSelection {
  primary: string;
  secondary: string | null;
}

function parseDirectionSelection(
  visualDirection: string,
  optionIdentities: readonly [string[], string[]],
): DirectionSelection | null {
  const asymmetric =
    /\b(?:use|choose|select(?:ed)?|start(?:ing)? with)\s+(?:the\s+)?([^.:;\n]{3,120}?)\s+(?:foundation|base)\b(?:\s+with\s+([^.:;\n]{1,120}))?/i.exec(
      visualDirection,
    );
  const ordinary =
    /\b(?:use|choose|select(?:ed)?|start(?:ing)? with)\s+(?:the\s+)?([^.\n]{3,120}?)(?:\s+direction|\s+approach|\s+system)\b/i.exec(
      visualDirection,
    );
  const selection = asymmetric ?? ordinary;
  const selectionSentence = selection ? sentenceFrom(visualDirection, selection.index) : "";
  if (
    !selection ||
    hasSymmetricDecisionLanguage(visualDirection, optionIdentities) ||
    /\band\b[^.:;\n]{0,100}\b(?:direction|approach|system|foundation|base)\b/i.test(
      selectionSentence,
    )
  ) {
    return null;
  }
  return {
    primary: normalizeFactoryReviewText(selection[1] ?? ""),
    secondary: asymmetric ? normalizeFactoryReviewText(asymmetric[2] ?? "") || null : null,
  };
}

function sentenceFrom(value: string, start: number): string {
  const remainder = value.slice(start);
  const end = remainder.search(/[.!?](?:\s|$)/);
  return end === -1 ? remainder : remainder.slice(0, end + 1);
}

function requireValidSecondaryInfluence(
  secondary: string | null,
  selectedIndex: 0 | 1,
  optionIdentities: readonly [string[], string[]],
): void {
  if (!secondary) return;
  if (/\b(?:factory|openfactory|quiet[- ]factory|theme|preset)\b/i.test(secondary)) {
    throw new Error(
      "Factory approved visual direction secondary influence must not inherit Factory identity or a preset.",
    );
  }
  const concreteTokens = filteredTokens(secondary, SECONDARY_INFLUENCE_IGNORED_TOKENS);
  if (concreteTokens.length === 0) return;
  const otherIdentity = optionIdentities[selectedIndex === 0 ? 1 : 0];
  if (!concreteTokens.every((token) => otherIdentity.includes(token))) {
    throw new Error(
      "Factory approved visual direction secondary influence must identify the other offered alternative.",
    );
  }
}

function requireGenericPresetRejection(
  visualDirection: string,
  choice: FactoryPlanningDirectionChoice,
): void {
  const clauses = proseClauses(visualDirection);
  if (clauses.some(hasAffirmativeGenericAdoption)) {
    throw new Error("Factory visual direction rejects an inherited generic preset.");
  }
  const structuredRejection = visibleTopLevelLines(visualDirection).some((line) => {
    const payload = /^Generic inheritance:\s*Reject\s*[—-]\s*(.+)$/i.exec(line)?.[1];
    return Boolean(
      payload &&
      /^(?:do not|never|avoid|exclude|prohibit|without)\b[^.]{0,180}\b(?:generic|preset|template|theme|factory|openfactory)\b/i.test(
        payload,
      ),
    );
  });
  const direct = structuredRejection || clauses.some(hasExplicitGenericPresetRejection);
  const genericRisk =
    /\b(?:risk|downside|limitation|trade-?off)\b[^.;\n]{0,100}\bgeneric\b[^.;\n]{0,40}\b(?:dashboard|preset|template)\b/i;
  const selectedTradeoff = choice.options[choice.selectedIndex].tradeoff;
  const unselectedTradeoff = choice.options[choice.selectedIndex === 0 ? 1 : 0].tradeoff;
  const indirect =
    clauses.some((clause) =>
      hasAffirmativeProductSpecificConstruction(clause, choice.options[choice.selectedIndex].name),
    ) &&
    !genericRisk.test(selectedTradeoff) &&
    genericRisk.test(unselectedTradeoff);
  if (!direct && !indirect) {
    throw new Error("Factory visual direction rejects an inherited generic preset.");
  }
}

function proseClauses(value: string): string[] {
  return value
    .split(/(?:[.!?;:]|,\s*(?=(?:but|however|yet)\b))/i)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function hasAffirmativeGenericAdoption(clause: string): boolean {
  if (
    /\b(?:generic(?:\s+[a-z-]+){0,2}\s+(?:preset|template|theme|design system|dashboard)|(?:openfactory|factory|quiet[- ]factory)(?:\s+(?:identity|theme|preset|template|design system))?)\b\s+(?:will|would|should|must|can|could|is|are)\s+(?:still\s+)?(?:be\s+)?(?:used|applied|adopted|inherited|copied|reused)\b/i.test(
      clause,
    )
  ) {
    return true;
  }
  const adoption =
    /\b(apply|applies|applying|use|uses|using|adopt|adopts|adopting|inherit|inherits|inheriting|copy|copies|copying|reuse|reuses|reusing)\s+(?:a\s+|the\s+)?(?:generic(?:\s+[a-z-]+){0,2}\s+(?:preset|template|theme|design system|dashboard)|(?:openfactory|factory|quiet[- ]factory)(?:\s+(?:identity|theme|preset|template|design system))?)\b/gi;
  for (const match of clause.matchAll(adoption)) {
    const actionIndex = match.index ?? 0;
    const prefix = clause.slice(0, actionIndex).trimEnd();
    if (!actionIsNegated(clause, actionIndex, match[1] ?? "") && !actionIsAnAdverseRisk(prefix)) {
      return true;
    }
  }
  return false;
}

function actionIsNegated(clause: string, actionIndex: number, action: string): boolean {
  const prefix = clause.slice(0, actionIndex).trimEnd();
  if (/\b(?:do not|don't|never|not)\s+avoid(?:s|ed|ing)?\s*$/i.test(prefix)) {
    return false;
  }
  if (/\b(?:do not|don't|never|not|avoid(?:s|ed|ing)?|without|rather than)\s*$/i.test(prefix)) {
    return true;
  }

  const coordination = /(?:\b(and|or|nor)\s*|,)$/i.exec(prefix);
  if (!coordination) return false;
  const beforeCoordination = prefix.slice(0, coordination.index).trimEnd();
  if (
    /^(?:or|nor)$/i.test(coordination[1] ?? "") &&
    /\b(?:do not|don't|never)\s+[a-z-]+\b/i.test(beforeCoordination)
  ) {
    return true;
  }
  return (
    action.toLowerCase().endsWith("ing") &&
    /\b(?:avoid(?:s|ed|ing)?|without|rather than)\s+[a-z-]+ing\b/i.test(beforeCoordination)
  );
}

function actionIsAnAdverseRisk(prefix: string): boolean {
  return /\b(?:risk|downside|limitation|trade-?off)\b(?:\s+(?:is|of|that))?\s*$/i.test(prefix);
}

function hasExplicitGenericPresetRejection(clause: string): boolean {
  return (
    /\b(?:rather than|not|avoid(?:ing)?)\b[^,]{0,120}\bgeneric(?:\s+[a-z-]+){0,2}\s+preset\b/i.test(
      clause,
    ) ||
    /\bwithout\s+(?:relying on\s+)?(?:a\s+)?generic(?:\s+[a-z-]+){0,2}\s+preset\b/i.test(clause)
  );
}

function hasAffirmativeProductSpecificConstruction(
  clause: string,
  selectedDirectionName: string,
): boolean {
  const ownership = ownedProductSpecificSystem(clause, selectedDirectionName);
  if (!ownership) return false;
  const construction =
    /\b(build|builds|building|built|create|creates|created|creating|develop|develops|developed|developing|derive|derives|derived|deriving)\b/gi;
  for (const match of clause.matchAll(construction)) {
    const actionIndex = match.index ?? 0;
    const actionEnd = actionIndex + match[0].length;
    if (
      actionEnd <= ownership.index &&
      ownership.index - actionEnd <= 120 &&
      !actionIsNegated(clause, actionIndex, match[1] ?? "")
    ) {
      return true;
    }
  }
  return false;
}

function requireOwnedProductSpecificSystem(
  value: string,
  selectedDirectionName: string,
  label: string,
): void {
  if (!ownedProductSpecificSystem(value, selectedDirectionName)) {
    throw new Error(`Factory ${label}.`);
  }
}

function ownedProductSpecificSystem(
  value: string,
  selectedDirectionName: string,
): { index: number } | null {
  const occurrences = [...value.matchAll(PRODUCT_SPECIFIC_SYSTEM_PATTERN)];
  if (occurrences.length === 0) return null;
  const selectedName = wordTokens(selectedDirectionName);
  const selectedNameIsReserved = selectedName.some((token) =>
    RESERVED_PRODUCT_SYSTEM_MODIFIERS.has(token),
  );
  const accepted = occurrences.every((occurrence) => {
    const modifier = wordTokens(occurrence[1] ?? "");
    return (
      modifier.length === 0 ||
      (modifier.length === 1 && modifier[0] === "visual") ||
      (!selectedNameIsReserved &&
        modifier.length === selectedName.length &&
        modifier.every((token, index) => token === selectedName[index]))
    );
  });
  return accepted ? { index: occurrences[0]!.index! } : null;
}

const PRODUCT_SPECIFIC_SYSTEM_PATTERN =
  /\bproduct-specific(?:\s+((?:(?!product-specific\b)[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)(?:\s+(?!product-specific\b)[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)*?))?\s+system\b/giu;
const RESERVED_PRODUCT_SYSTEM_MODIFIERS = new Set([
  "factory",
  "generic",
  "openfactory",
  "preset",
  "template",
  "theme",
]);

function hasAffirmativeTradeoff(value: string): boolean {
  const tradeoff = /\b(risk|downside|limitation|trade-?off)\b\s*(?:of|that|is|:)\s+([^,.;\n]+)/gi;
  for (const match of value.matchAll(tradeoff)) {
    const prefix = value.slice(0, match.index).trimEnd();
    if (/\b(?:no(?:\s+[a-z-]+){0,3}|not(?:\s+at)?|without)\s*$/i.test(prefix)) continue;
    const consequence = normalizeFactoryReviewText(match[2] ?? "");
    if (
      !consequence ||
      /^(?:none|nothing|n\/?a|tbd|todo|pending)\b|^no\s+(?:risk|downside|limitation|trade-?off)\b/i.test(
        consequence,
      )
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function hasSymmetricDecisionLanguage(
  value: string,
  optionIdentities: readonly [string[], string[]],
): boolean {
  return proseClauses(value).some((clause) => {
    const decision =
      /^(?:then\s+)?(?:(?:(?:we|the (?:team|design|product)|this (?:design|direction|system))\s+(?:will|would|should|can|could|must)\s+)?(?:blend|combine|merge|mix)\b|(?:make|choose|select|use)\b.{0,60}\b(?:blend|hybrid)\b)/i.test(
        clause,
      );
    if (!decision) return false;
    const explicitSymmetry =
      /\b(?:equal|equally|options?|directions?|approaches?)\b|\bwith\s+the\s+other\b/i.test(clause);
    const clauseTokens = identityTokens(clause);
    const [firstIdentity, secondIdentity] = optionIdentities;
    const firstSpecific = firstIdentity.filter((token) => !secondIdentity.includes(token));
    const secondSpecific = secondIdentity.filter((token) => !firstIdentity.includes(token));
    const namesBothOptions =
      firstSpecific.some((token) => clauseTokens.includes(token)) &&
      secondSpecific.some((token) => clauseTokens.includes(token));
    return explicitSymmetry || namesBothOptions;
  });
}

function motifTokens(value: string): string[] {
  return filteredTokens(value, new Set([...IDENTITY_IGNORED_TOKENS, "lesson", "music", "status"]));
}

function identityTokens(value: string): string[] {
  return filteredTokens(value, IDENTITY_IGNORED_TOKENS);
}

const IDENTITY_IGNORED_TOKENS = new Set([
  "annotated",
  "approach",
  "audience",
  "clear",
  "design",
  "direction",
  "familiar",
  "fast",
  "feel",
  "from",
  "personal",
  "restrained",
  "system",
  "teacher",
  "teachers",
  "that",
  "this",
  "user",
  "users",
  "visual",
  "warm",
  "with",
]);

const SECONDARY_INFLUENCE_IGNORED_TOKENS = new Set([
  ...IDENTITY_IGNORED_TOKENS,
  "clarity",
  "echo",
  "influence",
  "touch",
  "warmth",
]);

function filteredTokens(value: string, ignored: ReadonlySet<string>): string[] {
  return (
    value
      .toLowerCase()
      .replace(/-/g, " ")
      .match(/[a-z0-9]+/g)
      ?.filter((token) => token.length >= 4 && !ignored.has(token)) ?? []
  );
}

function tokenSignature(tokens: string[]): string {
  return [...new Set(tokens)].sort().join(" ");
}
