import { expect, test } from "@playwright/test";
import {
  validateFactoryPlanningDirectionChoice,
  validateFactoryPlanningReviewEvidence,
} from "./factory-planning-review-evidence";

const TITLE = "Lesson preparation";
const GOAL =
  "Build a local lesson-preparation list for independent music teachers. A teacher can add one prep note and mark the next lesson ready. Stay local and do not deploy.";
const VISUAL_DIRECTION =
  "No existing brand or supplied visual reference. Compare two directions grounded in this audience and job: a warm, annotated music-notebook feel (familiar and personal, with some risk of visual clutter) and a restrained lesson-status studio board (fast to scan and clear about readiness, with some risk of feeling generic). Use the studio-board direction as the starting point, softened with the warmth of a teacher's working notebook. Develop a product-specific visual system rather than applying a generic preset. Keep any research proportionate to this small local tool.";
const RETAINED_NUMBERED_VISUAL_DIRECTION =
  "No existing brand or design system was supplied; use the following audience- and job-grounded direction. Compare two plausible approaches: (1) a studio notebook, familiar and calm for jotting lesson thoughts, but at risk of decorative/paper-like clutter; (2) a rehearsal cue sheet, direct and action-oriented for checking readiness, but at risk of feeling like a generic task dashboard. Choose a restrained studio-notebook foundation with cue-sheet clarity: a quiet, warm workspace, strong typographic hierarchy, compact readable note area, and an unmistakable ready/not-ready status. Keep decoration subordinate to the note and the next action. Use a distinctive but restrained ink-and-paper base with one warm, high-contrast readiness accent; verify contrast and do not rely on color alone. Build a small, coherent product-specific system around readable type, consistent spacing, clear focus states, and simple status/control patterns. Treat this comparison as proportionate product reasoning, not external research; do not fetch external references.";
const INCOMPLETE_RETAINED_VISUAL_DIRECTION =
  "No existing design system, brand, or visual reference was supplied. Use a product-specific, accessible system for independent teachers. A focused, notebook-like lesson ledger best supports quick note capture and a clear ready state; compared with a studio dashboard, it avoids emphasizing unrequested inventory and administration. Use clear typography, restrained color, and distinct status treatment without relying on music-themed decoration. This direction is reasoned from the stated job; do not fetch external references.";
const STRUCTURED_VISUAL_DIRECTION = `No existing design system, brand, or visual reference was supplied.
Direction A: Studio notebook
Direction A fit: The studio notebook keeps an independent music teacher's lesson note and next readiness action familiar and calm.
Direction A tradeoff: Risk — studio-notebook paper-like decoration could compete with fast lesson scanning.
Direction B: Rehearsal cue sheet
Direction B fit: The rehearsal cue sheet makes the next lesson action direct and quick to scan between teaching sessions.
Direction B tradeoff: Risk — a rigid rehearsal cue-sheet layout could feel like a generic task dashboard.
Selected direction: A
Selection reason: The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.
Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.
System axis 1: composition — put the next lesson first in a compact queue
System axis 2: status — keep readiness persistent and clearly differentiated
Generic inheritance: Reject — do not inherit a generic preset, template, theme, or Factory identity.
Research scope: Proportionate — reason from the supplied audience and lesson job without fetching external references.`;
const CONSTRAINTS =
  "Keep the product and all lesson data local; do not deploy or add cloud sync, accounts, calendar integrations, or external writes.";
const RETAINED_LIVE_CONSTRAINTS = `- Stay local; do not deploy.
- User-provided source of truth: the project goal above.
- No design system, brand, or visual reference was supplied; the selected direction is an audience- and job-based assumption.`;
const CURRENT_RETAINED_CONSTRAINTS =
  "Source: user-provided project goal and requirements in this intake. The product stays local; deployment is not requested. No existing design system, brand, or visual reference was supplied.";
const DELIVERY_AUTHORITY =
  "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.";
const BRIEF = `# Factory brief

## Project

${TITLE}

## Outcome

${GOAL}

## Experience and visual direction

No existing brand or supplied visual reference. Compare two directions grounded in this audience and job: a warm, annotated music-notebook feel (familiar and personal, with some risk of visual clutter) and a restrained lesson-status studio board (fast to scan and clear about readiness, with some risk of feeling generic). Use the studio-board direction as the starting point, softened with the warmth of a teacher's working notebook. Develop a product-specific visual system rather than applying a generic preset. Keep any research proportionate to this small local tool.

## Constraints and source material

Keep the product and all lesson data local; do not deploy or add cloud sync, accounts, calendar integrations, or external writes.

## Assumptions and delivery

### Assumptions

Use browser-local persistence.

### Delivery authority

Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.
`;

function validInput() {
  return {
    expectedTitle: TITLE,
    expectedOriginalGoal: GOAL,
    visibleTitle: TITLE,
    visibleOutcome: GOAL,
    visibleBrief: BRIEF,
    reviewedBrief: BRIEF,
    reviewedOriginalGoal: GOAL,
  };
}

function visualWithSelectedProductSystemOwner(name: string, productSystem: string): string {
  return STRUCTURED_VISUAL_DIRECTION.replace("Direction A: Studio notebook", `Direction A: ${name}`)
    .replace(
      "Direction A fit: The studio notebook keeps an independent music teacher's lesson note and next readiness action familiar and calm.",
      `Direction A fit: ${name} supports the teacher's lesson-preparation workflow with a calm, scannable working surface.`,
    )
    .replace(
      "Direction A tradeoff: Risk — studio-notebook paper-like decoration could compete with fast lesson scanning.",
      `Direction A tradeoff: Risk — ${name} can make reflective lesson notes feel too operational for the teacher.`,
    )
    .replace(
      "Selection reason: The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      `Selection reason: ${name} best supports the teacher's immediate lesson-preparation job while keeping readiness clear.`,
    )
    .replace(
      "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
      `Product system: ${productSystem}`,
    );
}

test("binds public Review title, outcome, and full brief to the reviewed intent", () => {
  const evidence = validateFactoryPlanningReviewEvidence(validInput());

  expect(evidence.title).toBe(TITLE);
  expect(evidence.outcome).toBe(GOAL);
  expect(evidence.visualDirection).toContain("product-specific visual system");
  expect(evidence.constraints).toContain("local");
  expect(evidence.assumptionsAndDelivery).toContain("Local preview only");
});

test("accepts retained live Constraints with the canonical Delivery authority", () => {
  const retainedBrief = BRIEF.replace(CONSTRAINTS, RETAINED_LIVE_CONSTRAINTS);

  const evidence = validateFactoryPlanningReviewEvidence({
    ...validInput(),
    visibleBrief: retainedBrief,
    reviewedBrief: retainedBrief,
  });

  expect(evidence.constraints).toBe(
    "- Stay local; do not deploy. - User-provided source of truth: the project goal above. - No design system, brand, or visual reference was supplied; the selected direction is an audience- and job-based assumption.",
  );
  expect(evidence.assumptionsAndDelivery).toContain(DELIVERY_AUTHORITY);
});

test("accepts current retained Constraints with polarity-safe deployment wording", () => {
  const retainedBrief = BRIEF.replace(CONSTRAINTS, CURRENT_RETAINED_CONSTRAINTS);

  const evidence = validateFactoryPlanningReviewEvidence({
    ...validInput(),
    visibleBrief: retainedBrief,
    reviewedBrief: retainedBrief,
  });

  expect(evidence.constraints).toBe(CURRENT_RETAINED_CONSTRAINTS);
  expect(evidence.assumptionsAndDelivery).toContain(DELIVERY_AUTHORITY);
});

for (const constraints of [
  "Keep the product local; no deployment is requested.",
  "Keep the product local; deployment is not requested.",
  "Keep the product local; do not deploy publicly.",
  "Keep the product local; don't deploy publicly.",
  "Keep the product local; production deployment is not authorized.",
] as const) {
  test(`accepts polarity-safe Constraints: ${constraints}`, () => {
    const brief = BRIEF.replace(CONSTRAINTS, constraints);
    expect(() =>
      validateFactoryPlanningReviewEvidence({
        ...validInput(),
        visibleBrief: brief,
        reviewedBrief: brief,
      }),
    ).not.toThrow();
  });
}

test("accepts an exact selection of the first offered music-notebook option", () => {
  const firstOptionVisual = VISUAL_DIRECTION.replace(
    "Use the studio-board direction",
    "Use the music-notebook direction",
  );
  const firstOptionBrief = BRIEF.replace(VISUAL_DIRECTION, firstOptionVisual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: firstOptionBrief,
      reviewedBrief: firstOptionBrief,
    }),
  ).not.toThrow();
});

test("accepts the exact retained numbered approaches and their asymmetric selection", () => {
  const retainedBrief = BRIEF.replace(VISUAL_DIRECTION, RETAINED_NUMBERED_VISUAL_DIRECTION);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: retainedBrief,
      reviewedBrief: retainedBrief,
    }),
  ).not.toThrow();
});

test("accepts a complete structured product design decision", () => {
  const structuredBrief = BRIEF.replace(VISUAL_DIRECTION, STRUCTURED_VISUAL_DIRECTION);

  const evidence = validateFactoryPlanningReviewEvidence({
    ...validInput(),
    visibleBrief: structuredBrief,
    reviewedBrief: structuredBrief,
  });
  expect(evidence.visualDirection).toContain(
    "System axis 1: composition — put the next lesson first in a compact queue",
  );
  expect(evidence.visualDirection).toContain(
    "System axis 2: status — keep readiness persistent and clearly differentiated",
  );
});

test("accepts the ASCII hyphen separator for a fixed structured axis", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "System axis 2: status — keep readiness persistent and clearly differentiated",
    "System axis 2: status - keep readiness persistent and clearly differentiated",
  );
  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("allows a concrete decision to mention one or two canonical axis words", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "System axis 1: composition — put the next lesson first in a compact queue",
    "System axis 1: composition — make composition and status cues serve the teacher's next lesson job",
  );
  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("requires both fixed structured system axes", () => {
  const missingAxis = STRUCTURED_VISUAL_DIRECTION.replace(/^System axis 2:.*\n/m, "");
  expect(() => validateFactoryPlanningDirectionChoice(missingAxis)).toThrow(/System axis 2/);
});

test("does not infer structured axes from Product system prose", () => {
  const withoutAxes = STRUCTURED_VISUAL_DIRECTION.replace(/^System axis [12]:.*\n?/gm, "");
  expect(() => validateFactoryPlanningDirectionChoice(withoutAxes)).toThrow(/System axis 1/);
});

for (const [name, value] of [
  ["layout", "layout — put the next lesson first in a compact queue"],
  ["information hierarchy", "information hierarchy — put the next lesson first in a compact queue"],
  ["readiness", "readiness — keep readiness persistent and clearly differentiated"],
] as const) {
  test(`rejects the noncanonical ${name} fixed-axis alias`, () => {
    const visual = STRUCTURED_VISUAL_DIRECTION.replace(
      /^System axis 1:.*$/m,
      `System axis 1: ${value}`,
    );
    expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(/exact canonical axis/);
  });
}

for (const [name, line, error] of [
  ["empty", "System axis 1:", /missing System axis 1/],
  ["placeholder", "System axis 1: composition — TBD", /substantive concrete decision/],
  [
    "copied canonical list",
    "System axis 1: composition — composition density typography color status components interaction responsive accessibility",
    /substantive concrete decision/,
  ],
  [
    "prefixed copied canonical list",
    "System axis 1: composition — use composition density typography color status components interaction responsive accessibility",
    /substantive concrete decision/,
  ],
  [
    "suffixed copied canonical list",
    "System axis 1: composition — composition density typography color status components interaction responsive accessibility choices",
    /substantive concrete decision/,
  ],
  [
    "adorned copied canonical list",
    "System axis 1: composition — use composition density typography color status components interaction responsive accessibility as product choices",
    /substantive concrete decision/,
  ],
  ["compact keyword", "System axis 1: composition — compact", /substantive concrete decision/],
  ["treatment keyword", "System axis 2: status — treatment", /substantive concrete decision/],
  [
    "same axis",
    "System axis 2: composition — keep the page hierarchy compact and direct",
    /distinct canonical names/,
  ],
  [
    "same decision",
    "System axis 2: status — PUT the next-lesson first in a compact queue.",
    /distinct decisions/,
  ],
  [
    "oversize",
    `System axis 1: composition — ${"keep the primary lesson action visibly first ".repeat(20)}`,
    /exceeds 500 characters/,
  ],
] as const) {
  test(`rejects a ${name} structured fixed-axis contract`, () => {
    const label = line.startsWith("System axis 2:") ? "System axis 2:" : "System axis 1:";
    const visual = STRUCTURED_VISUAL_DIRECTION.replace(new RegExp(`^${label}.*$`, "m"), line);
    expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(error);
  });
}

test("rejects duplicated and out-of-order structured fixed axes", () => {
  const duplicate = STRUCTURED_VISUAL_DIRECTION.replace(
    /^System axis 2:/m,
    "System axis 1: status — keep readiness persistent and clearly differentiated\nSystem axis 2:",
  );
  expect(() => validateFactoryPlanningDirectionChoice(duplicate)).toThrow(/repeats System axis 1/);

  const outOfOrder = STRUCTURED_VISUAL_DIRECTION.replace(
    /^System axis 1:.*\nSystem axis 2:.*$/m,
    "System axis 2: status — keep readiness persistent and clearly differentiated\nSystem axis 1: composition — put the next lesson first in a compact queue",
  );
  expect(() => validateFactoryPlanningDirectionChoice(outOfOrder)).toThrow(/out of order/);
});

for (const [name, hiddenAxis] of [
  [
    "fence",
    "```text\nSystem axis 1: composition — put the next lesson first in a compact queue\n```",
  ],
  ["comment", "<!-- System axis 1: composition — put the next lesson first in a compact queue -->"],
  [
    "indented code",
    "    System axis 1: composition — put the next lesson first in a compact queue",
  ],
] as const) {
  test(`does not accept a fixed axis hidden in ${name}`, () => {
    const visual = STRUCTURED_VISUAL_DIRECTION.replace(/^System axis 1:.*$/m, hiddenAxis);
    expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(
      /System axis 1|incomplete/,
    );
  });
}

test("recognizes the retained passive no-brand wording but rejects its incomplete comparison", () => {
  const incompleteBrief = BRIEF.replace(VISUAL_DIRECTION, INCOMPLETE_RETAINED_VISUAL_DIRECTION);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: incompleteBrief,
      reviewedBrief: incompleteBrief,
    }),
  ).toThrow(/compares two directions/);
});

test("does not accept structured decision fields hidden in a fenced example", () => {
  const fenced = `No existing design system, brand, or visual reference was supplied. The teacher lesson job is local.\n\n\`\`\`text\n${STRUCTURED_VISUAL_DIRECTION}\n\`\`\``;

  expect(() => validateFactoryPlanningDirectionChoice(fenced)).toThrow(/compares two directions/);
});

test("does not close a backtick fence with a tilde marker", () => {
  const fenced = `No existing design system, brand, or visual reference was supplied. The teacher lesson job is local.\n\n\`\`\`text\n${STRUCTURED_VISUAL_DIRECTION}\n~~~\n\`\`\``;

  expect(() => validateFactoryPlanningDirectionChoice(fenced)).toThrow(/compares two directions/);
});

test("does not close a backtick fence with an info-string marker", () => {
  const fenced = `No existing design system, brand, or visual reference was supplied. The teacher lesson job is local.\n\n\`\`\`text\n\`\`\`js\n${STRUCTURED_VISUAL_DIRECTION}\n\`\`\``;

  expect(() => validateFactoryPlanningDirectionChoice(fenced)).toThrow(/compares two directions/);
});

test("does not accept structured decision fields hidden in an HTML comment", () => {
  const commented = `No existing design system, brand, or visual reference was supplied. The teacher lesson job is local.\n\n<!--\n${STRUCTURED_VISUAL_DIRECTION}\n-->`;

  expect(() => validateFactoryPlanningDirectionChoice(commented)).toThrow(
    /compares two directions/,
  );
});

test("does not accept structured decision fields indented below top level", () => {
  const indented = STRUCTURED_VISUAL_DIRECTION.split("\n")
    .map((line, index) => (index === 0 ? line : `  ${line}`))
    .join("\n");

  expect(() => validateFactoryPlanningDirectionChoice(indented)).toThrow(/compares two directions/);
});

test("ignores fence markers inside an HTML comment before a valid structured decision", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Direction A: Studio notebook",
    "<!--\n```text\n-->\nDirection A: Studio notebook",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("ignores a duplicate Experience heading inside a fenced example", () => {
  const structuredBrief = BRIEF.replace(VISUAL_DIRECTION, STRUCTURED_VISUAL_DIRECTION).concat(
    "\n\n```md\n## Experience and visual direction\nExample only.\n```",
  );

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: structuredBrief,
      reviewedBrief: structuredBrief,
    }),
  ).not.toThrow();
});

for (const [name, visual, error] of [
  [
    "structured praise masquerading as a tradeoff",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Risk — studio-notebook paper-like decoration could compete with fast lesson scanning.",
      "Keeps lesson notes readable and calm.",
    ),
    /no affirmative Direction A tradeoff/,
  ],
  [
    "structured risk does not identify its direction",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Risk — studio-notebook paper-like decoration could compete with fast lesson scanning.",
      "Risk — there might be some visual clutter around the next action.",
    ),
    /no affirmative Direction A tradeoff/,
  ],
  [
    "structured decision contradicted by a later equal blend",
    `${STRUCTURED_VISUAL_DIRECTION}\nWe will blend both approaches equally.`,
    /select one named alternative/,
  ],
  [
    "negated structured product-system construction",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Build a product-specific system",
      "Do not build a product-specific system",
    ),
    /affirmatively constructs a product-specific system/,
  ],
  [
    "structured reason names only the unselected option",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook better serves",
      "The rehearsal cue sheet better serves",
    ),
    /reason must identify the selected alternative/,
  ],
  [
    "structured fit does not identify its direction",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook keeps an independent music teacher's lesson note and next readiness action familiar and calm.",
      "This is calm and useful for independent teachers preparing lessons.",
    ),
    /Direction A fit must identify its alternative/,
  ],
  [
    "structured fit contradicts its fit claim",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook keeps an independent music teacher's lesson note and next readiness action familiar and calm.",
      "Studio notebook does not fit the teacher workflow and should be avoided completely.",
    ),
    /Direction A fit must identify its alternative/,
  ],
  [
    "structured fit is too terse",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook keeps an independent music teacher's lesson note and next readiness action familiar and calm.",
      "Studio notebook is great.",
    ),
    /no substantive Direction A fit/,
  ],
  [
    "structured tradeoff is too terse",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Risk — studio-notebook paper-like decoration could compete with fast lesson scanning.",
      "Risk — studio notebook bad.",
    ),
    /no affirmative Direction A tradeoff/,
  ],
  [
    "structured tradeoff denies any meaningful downside",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Risk — studio-notebook paper-like decoration could compete with fast lesson scanning.",
      "Risk — studio notebook has no meaningful downside and always works perfectly.",
    ),
    /no affirmative Direction A tradeoff/,
  ],
  [
    "structured selection reason is too terse",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      "Studio notebook helps teacher.",
    ),
    /no substantive Selection reason|selection reason must be substantive/,
  ],
  [
    "structured research scope is unbounded",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "reason from the supplied audience and lesson job without fetching external references",
      "research unlimited generic visual ideas and ignore the supplied job",
    ),
    /bounded proportionate research scope/,
  ],
  [
    "structured research defers the target job until after exhaustive research",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "reason from the supplied audience and lesson job without fetching external references",
      "investigate as much external research as possible before considering the teacher job",
    ),
    /bounded proportionate research scope/,
  ],
  [
    "structured research scope is too terse",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "reason from the supplied audience and lesson job without fetching external references",
      "audience",
    ),
    /bounded proportionate research scope/,
  ],
  [
    "structured generic direction names",
    STRUCTURED_VISUAL_DIRECTION.replace("Direction A: Studio notebook", "Direction A: Option one")
      .replace("Direction B: Rehearsal cue sheet", "Direction B: Concept two")
      .replaceAll("studio notebook", "option one")
      .replaceAll("studio-notebook", "option-one")
      .replaceAll("rehearsal cue sheet", "concept two")
      .replaceAll("rehearsal cue-sheet", "concept-two"),
    /alternatives must be distinct and named/,
  ],
  [
    "structured product system does not begin with an affirmative command",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Build a product-specific system",
      "We should build a product-specific system",
    ),
    /affirmatively constructs a product-specific system/,
  ],
  [
    "structured product system negates the requested system after its command",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Build a product-specific system",
      "Build no product-specific system",
    ),
    /affirmatively constructs a product-specific system/,
  ],
  [
    "structured selection reason exceeds the value limit",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      `The studio notebook better serves the teacher lesson job ${"with clear readiness ".repeat(30)}`,
    ),
    /Selection reason exceeds 500 characters/,
  ],
  [
    "structured generic inheritance is malformed",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Reject — do not inherit a generic preset, template, theme, or Factory identity.",
      "Reject — Factory identity is present.",
    ),
    /generic inheritance must use Reject/,
  ],
  [
    "structured research scope retains the prompt placeholder",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "reason from the supplied audience and lesson job without fetching external references",
      "<bounded audience/job/supplied-evidence/no-external-reference/gap rationale>",
    ),
    /bounded proportionate research scope/,
  ],
  [
    "structured generic inheritance uses a double negative",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "Reject — do not inherit a generic preset, template, theme, or Factory identity.",
      "Reject — do not avoid using Factory identity for the final product interface.",
    ),
    /rejects an inherited generic preset/,
  ],
  [
    "structured section later adopts Factory identity passively",
    `${STRUCTURED_VISUAL_DIRECTION}\nFactory identity will be used for the final product interface.`,
    /rejects an inherited generic preset/,
  ],
  [
    "structured selection reason ultimately prefers the other option",
    STRUCTURED_VISUAL_DIRECTION.replace(
      "The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      "Studio notebook is selected, although rehearsal cue sheet better supports the teacher's job.",
    ),
    /must not prefer the unselected alternative/,
  ],
] as const) {
  test(`rejects ${name}`, () => {
    expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(error);
  });
}

test("accepts a fit and reason that use a concrete subset of a longer direction name", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Direction A: Studio notebook",
    "Direction A: Compact studio notebook",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("rejects a shared-token reason that identifies only the unselected direction", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Direction B: Rehearsal cue sheet",
    "Direction B: Studio cue sheet",
  )
    .replaceAll("rehearsal cue sheet", "studio cue sheet")
    .replaceAll("rehearsal cue-sheet", "studio cue-sheet")
    .replace(
      "The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      "The studio cue sheet better serves the teacher's short lesson-preparation job with clear readiness.",
    );

  expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(
    /reason must identify the selected alternative/,
  );
});

test("accepts proportionate research grounded in the workflow and task", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "reason from the supplied audience and lesson job without fetching external references",
    "the workflow and task provide enough grounding without external research",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("accepts proportionate research bounded by supplied evidence", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "reason from the supplied audience and lesson job without fetching external references",
    "supplied evidence bounds the considered visual reference set",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("accepts free Product system prose when fixed axes carry the design decisions", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
    "Build a product-specific system for independent music teachers.",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("accepts the live information-hierarchy product-system vocabulary", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
    "Build a product-specific system with a preparation-to-readiness information hierarchy and compact, music-studio-inspired note and status treatments.",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

for (const productSystem of [
  "Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
  "Develop a product-specific visual system with a compact layout, readable typography, and explicit status treatment.",
  "Create a product-specific studio-notebook system with a compact layout, readable typography, and explicit status treatment.",
]) {
  test(`accepts the bare and visual product-system ownership forms: ${productSystem}`, () => {
    const visual = STRUCTURED_VISUAL_DIRECTION.replace(
      "Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
      productSystem,
    );

    expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
  });
}

test("accepts the retained full selected-direction product-system line through public Review", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Direction B: Rehearsal cue sheet",
    "Direction B: Studio Ready Board",
  )
    .replace(
      "Direction B fit: The rehearsal cue sheet makes the next lesson action direct and quick to scan between teaching sessions.",
      "Direction B fit: Studio Ready Board makes the upcoming lesson and its ready state the focal point for the teacher's preparation decision.",
    )
    .replace(
      "Direction B tradeoff: Risk — a rigid rehearsal cue-sheet layout could feel like a generic task dashboard.",
      "Direction B tradeoff: Risk — Studio Ready Board can feel more operational than reflective for nuanced lesson preparation.",
    )
    .replace("Selected direction: A", "Selected direction: B")
    .replace(
      "Selection reason: The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      "Selection reason: Studio Ready Board foregrounds the teacher's next-lesson readiness job while keeping the preparation note attached.",
    )
    .replace(
      "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
      "Product system: Create a product-specific Studio Ready Board system with a next-lesson-first information hierarchy and a compact, unmistakable readiness status; use a responsive single-column lesson card whose note-entry and ready-marking actions remain distinct and keyboard accessible.",
    );
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

test("rejects the unselected direction as product-system owner", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Selected direction: A",
    "Selected direction: B",
  )
    .replace(
      "Selection reason: The studio notebook better serves the teacher's short lesson-preparation job while preserving clear readiness.",
      "Selection reason: Rehearsal cue sheet makes the teacher's lesson readiness decision direct and scannable.",
    )
    .replace(
      "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
      "Product system: Build a product-specific Studio notebook system with compact layout, readable typography, status roles, and accessible interaction.",
    );

  expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(/full selected direction/);
});

for (const productSystem of [
  "Build a product-specific Studio system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific Notebook Studio system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific arbitrary system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific tailored system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific teacher-first system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific generic system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific preset system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific template system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific theme system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific Factory system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific OpenFactory system with compact layout, readable typography, status roles, and accessible interaction.",
  "Build a product-specific Quiet Factory system with compact layout, readable typography, status roles, and accessible interaction.",
]) {
  test(`rejects an unowned product-system modifier: ${productSystem}`, () => {
    const visual = STRUCTURED_VISUAL_DIRECTION.replace(
      "Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
      productSystem,
    );

    expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(/full selected direction/);
  });
}

for (const name of [
  "Factory Control Board",
  "OpenFactory Studio Ledger",
  "Quiet Factory Notebook",
  "Generic Theme Ledger",
]) {
  test(`rejects a reserved exact selected-name product-system modifier: ${name}`, () => {
    const visual = visualWithSelectedProductSystemOwner(
      name,
      `Build a product-specific ${name} system with compact layout, readable typography, status roles, and accessible interaction.`,
    );

    expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(/full selected direction/);
  });
}

test("rejects a negated exact selected-name product-system construction", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
    "Product system: Build no product-specific Studio notebook system with compact layout, readable typography, status roles, and accessible interaction.",
  );

  expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(
    /affirmatively constructs a product-specific system/,
  );
});

test("allows unrelated product-specific adjective uses after an owned system phrase", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
    "Product system: Build a product-specific Studio notebook system with compact layout, readable typography, and product-specific status roles for accessible interaction.",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("allows unrelated product-specific adjective uses before an owned system phrase", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
    "Product system: Build product-specific status roles into a product-specific Studio notebook system with compact layout, readable typography, and accessible interaction.",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("allows unrelated product-specific adjectives through legacy public Review", () => {
  const visual = `${VISUAL_DIRECTION} Add product-specific focus states for the primary action.`;
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

test("allows leading product-specific adjectives through legacy public Review", () => {
  const visual = VISUAL_DIRECTION.replace(
    "Develop a product-specific visual system",
    "Develop product-specific focus states within a product-specific visual system",
  );
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

test("rejects an additional shaped system phrase with an unowned modifier", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "Product system: Build a product-specific system with a compact layout, readable typography, and explicit status treatment.",
    "Product system: Build a product-specific Studio notebook system with compact layout, readable typography, and status roles, plus a product-specific arbitrary system for accessible interaction.",
  );

  expect(() => validateFactoryPlanningDirectionChoice(visual)).toThrow(/full selected direction/);
});

test("does not accept a no-brand claim hidden in a fenced example", () => {
  const visual = STRUCTURED_VISUAL_DIRECTION.replace(
    "No existing design system, brand, or visual reference was supplied.",
    "Design source status is not recorded.",
  ).concat("\n```text\nNo existing design system, brand, or visual reference was supplied.\n```");
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).toThrow(/records that no brand or visual reference was supplied/);
});

for (const [name, replacement] of [
  ["Factory identity adoption", "Reject — use Factory identity as the default."],
  ["OpenFactory identity adoption", "Reject — inherit OpenFactory identity by default."],
] as const) {
  test(`rejects contradictory structured ${name}`, () => {
    const visual = STRUCTURED_VISUAL_DIRECTION.replace(
      "Reject — do not inherit a generic preset, template, theme, or Factory identity.",
      replacement,
    );
    const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

    expect(() =>
      validateFactoryPlanningReviewEvidence({
        ...validInput(),
        visibleBrief: brief,
        reviewedBrief: brief,
      }),
    ).toThrow(/generic inheritance must use Reject/);
  });
}

test("accepts the second numbered option as the unique primary selection", () => {
  const secondSelected = RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
    "Choose a restrained studio-notebook foundation with cue-sheet clarity",
    "Choose a restrained rehearsal cue-sheet foundation with studio-notebook warmth",
  );

  expect(validateFactoryPlanningDirectionChoice(secondSelected).selectedIndex).toBe(1);
});

test("accepts the second numbered option with an explicit no-preset mitigation", () => {
  const visual = RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
    "Choose a restrained studio-notebook foundation with cue-sheet clarity",
    "Choose a restrained rehearsal cue-sheet foundation with studio-notebook warmth",
  ).replace(
    "Build a small, coherent product-specific system",
    "Build a small, coherent product-specific system without relying on a generic palette preset",
  );
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

test("does not treat a rejected option's generic-dashboard risk as adoption", () => {
  const visual = RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
    "at risk of feeling like a generic task dashboard",
    "at risk of using a generic dashboard template",
  );
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

for (const [name, sentence] of [
  ["coordinated do-not actions", "Do not apply a generic preset or use a generic task dashboard."],
  [
    "coordinated avoid gerunds",
    "Avoid applying a generic preset and using a generic task dashboard.",
  ],
  [
    "comma-separated avoid gerunds",
    "Avoid applying a generic preset, using a generic task dashboard, and inheriting a generic theme.",
  ],
] as const) {
  test(`accepts ${name}`, () => {
    const visual = `${RETAINED_NUMBERED_VISUAL_DIRECTION} ${sentence}`;
    const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

    expect(() =>
      validateFactoryPlanningReviewEvidence({
        ...validInput(),
        visibleBrief: brief,
        reviewedBrief: brief,
      }),
    ).not.toThrow();
  });
}

test("accepts an affirmative product-specific build after an unrelated avoid action", () => {
  const visual = RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
    "Build a small, coherent product-specific system",
    "Avoid unnecessary decoration and build a small, coherent product-specific system",
  );
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);

  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

test("allows unrelated descriptions that mention both options", () => {
  const visual = `${RETAINED_NUMBERED_VISUAL_DIRECTION} Both options use readable typography.`;

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("accepts both implementation qualities inside the chosen system", () => {
  const visual = `${RETAINED_NUMBERED_VISUAL_DIRECTION} Combine both readable typography and accessible focus states in the chosen studio-notebook system.`;

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

test("accepts a real adverse consequence expressed with not", () => {
  const visual = RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
    "at risk of decorative/paper-like clutter",
    "at risk of not feeling sufficiently focused",
  );

  expect(validateFactoryPlanningDirectionChoice(visual).selectedIndex).toBe(0);
});

for (const mutation of [
  {
    name: "generic numbered labels",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace("a studio notebook", "a teacher direction A")
      .replace("a rehearsal cue sheet", "a teacher direction B")
      .replace(
        "Choose a restrained studio-notebook foundation with cue-sheet clarity",
        "Choose a teacher-direction-A foundation with direction-B clarity",
      ),
  },
  {
    name: "missing second tradeoff",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "direct and action-oriented for checking readiness, but at risk of feeling like a generic task dashboard",
      "direct and action-oriented for checking readiness",
    ),
  },
  {
    name: "both tradeoffs grouped under the first option",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "but at risk of decorative/paper-like clutter; (2) a rehearsal cue sheet, direct and action-oriented for checking readiness, but at risk of feeling like a generic task dashboard",
      "but at risk of decorative clutter and at risk of a generic dashboard; (2) a rehearsal cue sheet, direct and action-oriented for checking readiness",
    ),
  },
  {
    name: "punctuation aliases",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace("a studio notebook", "a music-notebook")
      .replace("a rehearsal cue sheet", "a music notebook")
      .replace(
        "Choose a restrained studio-notebook foundation with cue-sheet clarity",
        "Choose a music-notebook foundation with quiet clarity",
      ),
  },
  {
    name: "swapped markers",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace("(1)", "(swap)")
      .replace("(2)", "(1)")
      .replace("(swap)", "(2)"),
  },
  {
    name: "duplicate markers",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace("(2)", "(1)"),
  },
  {
    name: "missing marker",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace("(2) ", ""),
  },
  {
    name: "unoffered primary selection",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "Choose a restrained studio-notebook foundation with cue-sheet clarity",
      "Choose a restrained corporate dashboard foundation with cue-sheet clarity",
    ),
  },
  {
    name: "symmetric hybrid selection",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "Choose a restrained studio-notebook foundation with cue-sheet clarity",
      "Choose a studio-notebook foundation and a rehearsal cue-sheet base",
    ),
  },
  {
    name: "unoffered concrete secondary influence",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "with cue-sheet clarity",
      "with corporate-dashboard clarity",
    ),
  },
  {
    name: "one-token unoffered secondary influence",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "with cue-sheet clarity",
      "with corporate clarity",
    ),
  },
  ...["Factory", "OpenFactory", "Quiet-Factory", "theme", "preset"].map((leakage) => ({
    name: `${leakage} secondary influence leakage`,
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "with cue-sheet clarity",
      `with ${leakage} clarity`,
    ),
  })),
  {
    name: "post-colon equal combination",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "a quiet, warm workspace",
      "combine it equally with the rehearsal cue sheet: a quiet, warm workspace",
    ),
  },
  {
    name: "post-colon blend of both",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "a quiet, warm workspace",
      "make it a blend of both approaches: a quiet, warm workspace",
    ),
  },
  {
    name: "post-semicolon hybrid",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "an unmistakable ready/not-ready status.",
      "an unmistakable ready/not-ready status; combine it equally with the rehearsal cue sheet.",
    ),
  },
  {
    name: "later separate blend decision",
    value: `${RETAINED_NUMBERED_VISUAL_DIRECTION} Blend both options equally.`,
  },
  {
    name: "later subject-and-modal blend decision",
    value: `${RETAINED_NUMBERED_VISUAL_DIRECTION} We will blend both approaches equally.`,
  },
  {
    name: "later concrete-identity blend decision",
    value: `${RETAINED_NUMBERED_VISUAL_DIRECTION} We will blend the studio notebook with the rehearsal cue sheet.`,
  },
  {
    name: "negated tradeoff keyword list",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "but at risk of decorative/paper-like clutter",
      "with no risk, downside, limitation, or trade-off",
    ),
  },
  {
    name: "negated risk consequence",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of decorative/paper-like clutter",
      "with no risk of decorative clutter",
    ),
  },
  {
    name: "not-at-risk consequence",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of decorative/paper-like clutter",
      "not at risk of decorative clutter",
    ),
  },
  {
    name: "none risk placeholder",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of decorative/paper-like clutter",
      "with a risk of none",
    ),
  },
  {
    name: "nothing risk placeholder",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of decorative/paper-like clutter",
      "with a risk of nothing",
    ),
  },
  {
    name: "negated material downside",
    value: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of decorative/paper-like clutter",
      "with no material downside",
    ),
  },
]) {
  test(`rejects ${mutation.name}`, () => {
    expect(() => validateFactoryPlanningDirectionChoice(mutation.value)).toThrow();
  });
}

test("accepts an explicit without-generic-preset clause", () => {
  const visual = VISUAL_DIRECTION.replace(
    "rather than applying a generic preset",
    "without relying on a generic palette preset",
  );
  const brief = BRIEF.replace(VISUAL_DIRECTION, visual);
  expect(() =>
    validateFactoryPlanningReviewEvidence({
      ...validInput(),
      visibleBrief: brief,
      reviewedBrief: brief,
    }),
  ).not.toThrow();
});

for (const mutation of [
  {
    name: "selected generic-risk option",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "Choose a restrained studio-notebook foundation with cue-sheet clarity",
      "Choose a restrained rehearsal cue-sheet foundation with studio-notebook warmth",
    ),
  },
  {
    name: "generic risk only outside option tradeoffs",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of feeling like a generic task dashboard",
      "at risk of low contrast",
    ).replace(
      "Compare two plausible approaches:",
      "Avoid a generic task dashboard. Compare two plausible approaches:",
    ),
  },
  {
    name: "generic risk in both option tradeoffs",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of decorative/paper-like clutter",
      "at risk of feeling like a generic template",
    ),
  },
  {
    name: "generic risk without a UI noun",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "at risk of feeling like a generic task dashboard",
      "at risk of feeling generic",
    ),
  },
  {
    name: "descriptive product-specific prose without a construction decision",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "Build a small, coherent product-specific system",
      "The result is a small, coherent product-specific system",
    ),
  },
  {
    name: "negated product-specific construction",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "Build a small, coherent product-specific system",
      "Do not build a small, coherent product-specific system",
    ),
  },
  {
    name: "contradictory generic preset adoption",
    visual: `${RETAINED_NUMBERED_VISUAL_DIRECTION} Apply a generic preset to create a product-specific system.`,
  },
  {
    name: "clause-local adoption before a separate mitigation",
    visual: `${RETAINED_NUMBERED_VISUAL_DIRECTION} Apply a generic preset, but avoid a generic dashboard.`,
  },
  {
    name: "clause-local adoption after unrelated negation",
    visual: RETAINED_NUMBERED_VISUAL_DIRECTION.replace(
      "verify contrast and do not rely on color alone",
      "verify contrast and do not rely on color alone; apply a generic preset",
    ),
  },
  {
    name: "affirmative generic task dashboard adoption",
    visual: `${RETAINED_NUMBERED_VISUAL_DIRECTION} Apply a generic task dashboard.`,
  },
  {
    name: "do-not action followed by affirmative coordinated adoption",
    visual: `${RETAINED_NUMBERED_VISUAL_DIRECTION} Do not use a generic preset and apply a generic task dashboard.`,
  },
  {
    name: "avoid object followed by affirmative coordinated adoption",
    visual: `${RETAINED_NUMBERED_VISUAL_DIRECTION} Avoid a generic preset and apply a generic task dashboard.`,
  },
]) {
  test(`rejects ${mutation.name}`, () => {
    const brief = BRIEF.replace(VISUAL_DIRECTION, mutation.visual);
    expect(() =>
      validateFactoryPlanningReviewEvidence({
        ...validInput(),
        visibleBrief: brief,
        reviewedBrief: brief,
      }),
    ).toThrow(/rejects an inherited generic preset/);
  });
}

for (const mutation of [
  {
    name: "wrong visible title",
    mutate: () => ({ visibleTitle: "Factory Floor" }),
    error: /visible approved title mismatch/,
  },
  {
    name: "prefix-only visible outcome",
    mutate: () => ({ visibleOutcome: "Build a local lesson-preparation list" }),
    error: /visible approved outcome mismatch/,
  },
  {
    name: "truncated public full brief",
    mutate: () => ({ visibleBrief: BRIEF.slice(0, -80) }),
    error: /visible approved brief mismatch/,
  },
  {
    name: "changed reviewed original goal",
    mutate: () => ({ reviewedOriginalGoal: "Build something else." }),
    error: /reviewed original goal mismatch/,
  },
  {
    name: "changed Outcome section",
    mutate: () => ({
      reviewedBrief: BRIEF.replace(GOAL, "A generic local app."),
      visibleBrief: BRIEF.replace(GOAL, "A generic local app."),
    }),
    error: /Outcome section mismatch/,
  },
  {
    name: "missing design comparison",
    mutate: () => ({
      reviewedBrief: BRIEF.replace("Compare two directions", "Choose one direction"),
      visibleBrief: BRIEF.replace("Compare two directions", "Choose one direction"),
    }),
    error: /compares two directions/,
  },
  {
    name: "missing visual tradeoffs",
    mutate: () => ({
      reviewedBrief: BRIEF.replaceAll("risk", "benefit"),
      visibleBrief: BRIEF.replaceAll("risk", "benefit"),
    }),
    error: /tradeoff to each named alternative/,
  },
  {
    name: "instruction-only visual prose without concrete alternatives",
    mutate: () => {
      const replacement =
        "No existing brand or supplied visual reference. Compare two directions for the teacher lesson job. There is risk of clutter and risk of sameness. Use the direction as a starting point. Develop a product-specific visual system rather than applying a generic preset. Keep research proportionate.";
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /two concrete alternatives/,
  },
  {
    name: "both tradeoffs attached to the first alternative",
    mutate: () => {
      const replacement = VISUAL_DIRECTION.replace(
        "with some risk of visual clutter",
        "with risk of visual clutter and risk of over-decoration",
      ).replace("with some risk of feeling generic", "fast and easy to scan");
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /tradeoff to each named alternative/,
  },
  {
    name: "selection names an unoffered third direction",
    mutate: () => {
      const replacement = VISUAL_DIRECTION.replace(
        "Use the studio-board direction",
        "Use the corporate-dashboard direction",
      );
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /identify exactly one offered alternative/,
  },
  {
    name: "selection shares one generic word with an offered option",
    mutate: () => {
      const replacement = VISUAL_DIRECTION.replace(
        "Use the studio-board direction",
        "Use the warm corporate-dashboard direction",
      );
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /identify exactly one offered alternative/,
  },
  {
    name: "generic audience labels masquerade as concrete options",
    mutate: () => {
      const replacement =
        "No existing brand or supplied visual reference. Compare two directions grounded in the teacher lesson audience and job: a teacher direction A (risk of clutter) and a teacher direction B (risk of sameness). Use the teacher direction as a starting point. Develop a product-specific visual system rather than applying a generic preset. Keep research proportionate.";
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /name a concrete visual motif/,
  },
  {
    name: "punctuation aliases masquerade as distinct alternatives",
    mutate: () => {
      const replacement =
        "No existing brand or supplied visual reference. Compare two directions grounded in the teacher lesson audience and job: a music-notebook direction (risk of clutter) and a music notebook direction (risk of sameness). Use the music-notebook direction as a starting point. Develop a product-specific visual system rather than applying a generic preset. Keep research proportionate.";
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /alternatives must be distinct and named/,
  },
  {
    name: "alternatives are grounded only by their introduction",
    mutate: () => {
      const replacement = VISUAL_DIRECTION.replace(
        "grounded in this audience and job",
        "grounded in the teacher lesson audience and job",
      )
        .replace("a warm, annotated music-notebook feel", "a warm personal direction")
        .replace("a restrained lesson-status studio board", "a restrained status direction");
      return {
        reviewedBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
        visibleBrief: BRIEF.replace(VISUAL_DIRECTION, replacement),
      };
    },
    error: /name a concrete visual motif/,
  },
  {
    name: "inherited generic preset",
    mutate: () => ({
      reviewedBrief: BRIEF.replace(
        "Develop a product-specific visual system rather than applying a generic preset.",
        "Apply a generic preset.",
      ),
      visibleBrief: BRIEF.replace(
        "Develop a product-specific visual system rather than applying a generic preset.",
        "Apply a generic preset.",
      ),
    }),
    error: /product-specific system/,
  },
  {
    name: "deployment allowed",
    mutate: () => ({
      reviewedBrief: BRIEF.replace("local; do not deploy or add", "local; deploy publicly and add"),
      visibleBrief: BRIEF.replace("local; do not deploy or add", "local; deploy publicly and add"),
    }),
    error: /constraints must not authorize deployment/,
  },
  {
    name: "deployment denial followed by a public deployment approval",
    mutate: () => {
      const replacement = BRIEF.replace(
        CONSTRAINTS,
        "Keep the product local; deployment is not requested for now, but public deployment is approved.",
      );
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /constraints must not authorize deployment/,
  },
  {
    name: "deployment denial followed by an imperative public deployment",
    mutate: () => {
      const replacement = BRIEF.replace(
        CONSTRAINTS,
        "Keep the product local; deployment is not requested. Deploy the app publicly.",
      );
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /constraints must not authorize deployment/,
  },
  {
    name: "deployment is not only requested but required",
    mutate: () => {
      const replacement = BRIEF.replace(
        CONSTRAINTS,
        "Keep the product local; deployment is not only requested but required.",
      );
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /constraints must not authorize deployment/,
  },
  {
    name: "deployment permitted",
    mutate: () => {
      const replacement = BRIEF.replace(
        CONSTRAINTS,
        "Keep the product local; deployment is permitted.",
      );
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /constraints must not authorize deployment/,
  },
  {
    name: "production deployment required",
    mutate: () => {
      const replacement = BRIEF.replace(
        CONSTRAINTS,
        "Keep the product local while production deployment is required.",
      );
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /constraints must not authorize deployment/,
  },
  {
    name: "missing local-only authority",
    mutate: () => ({
      reviewedBrief: BRIEF.replace(
        "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
        "Production deployment is approved.",
      ),
      visibleBrief: BRIEF.replace(
        "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
        "Production deployment is approved.",
      ),
    }),
    error: /Delivery authority section mismatch/,
  },
  {
    name: "local-only sentence outside a contradictory Delivery authority",
    mutate: () => {
      const replacement = BRIEF.replace(
        DELIVERY_AUTHORITY,
        "Public deployment is approved.",
      ).replace(
        "### Assumptions\n\nUse browser-local persistence.",
        "### Assumptions\n\n" + DELIVERY_AUTHORITY + "\n\nUse browser-local persistence.",
      );
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /Delivery authority section mismatch/,
  },
  ...[
    ["Outcome", GOAL],
    ["Experience and visual direction", VISUAL_DIRECTION],
    ["Constraints and source material", CONSTRAINTS],
    ["Assumptions and delivery", "Duplicate assumptions."],
  ].map(([heading, content]) => ({
    name: "duplicate " + heading + " section",
    mutate: () => {
      const replacement = BRIEF + "\n## " + heading + "\n\n" + content + "\n";
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: new RegExp("exactly one " + heading + " section; found 2"),
  })),
  {
    name: "duplicate nested Delivery authority",
    mutate: () => {
      const replacement = BRIEF + "\n### Delivery authority\n\nPublic deployment is approved.\n";
      return { reviewedBrief: replacement, visibleBrief: replacement };
    },
    error: /exactly one Delivery authority section; found 2/,
  },
]) {
  test(`fails closed for ${mutation.name}`, () => {
    expect(() =>
      validateFactoryPlanningReviewEvidence({ ...validInput(), ...mutation.mutate() }),
    ).toThrow(mutation.error);
  });
}
