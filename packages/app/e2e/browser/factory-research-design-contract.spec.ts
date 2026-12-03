import { expect, test } from "@playwright/test";
import { researchDesignContractFailures } from "./factory-research-design-contract";

const brief = `
Direction A: Next-Lesson Triage Board
Direction A fit: Triage serves the urgent scan-and-act job.
Direction A tradeoff: It can feel task-like.
Direction B: Studio Notebook
Direction B fit: Notebook supports reflective preparation.
Direction B tradeoff: It can slow readiness scanning.
Selected direction: A
Selection reason: The next lesson must be identifiable at a glance.
`;

const directionAAxis =
  "One dominant “Next lesson” work surface; compact time/instrument metadata; a high-contrast prep state and two directly associated actions. Firm sans-serif hierarchy, restrained dark ink and green/amber state colors; save note then mark ready as separate steps.";
const directionBAxis =
  "A denser, student-centered journal page; larger editable note area and chronology ahead of the status; softer editorial typography and paper-like neutral roles; freeform writing is the central interaction.";

const comparisonTable = `
# Design

## Direction comparison

| Direction | Composition, density, type, color, and interaction | User need and trade-off |
| --- | --- | --- |
| **A. Next-Lesson Triage Board (selected)** | ${directionAAxis} | Serves the 30–90 second scan-and-act job. Trade-off: triage language can make teaching feel task-like and underplay reflective musical craft. |
| **B. Studio Notebook** | ${directionBAxis} | Serves continuity and reflective prep about a student's ongoing work. Trade-off: it can bury which student is next and slow the readiness decision. |

The selected direction is A because the supplied observation says next-student status and a missed prep note matter more than secondary detail. It is a product-specific choice, not inherited Factory/OpenFactory styling.
`;

const retainedColumnComparison = `
# Design

## Direction comparison

| Evidence | Next-Lesson Triage Board | Studio Notebook |
| --- | --- | --- |
| User need and fit | Next-Lesson Triage Board serves the 30–90 second scan-and-act job by keeping the next student first. | Studio Notebook supports reflective preparation by keeping the whole teaching day visible. |
| Composition | One dominant next-lesson card above a secondary queue. | Equal chronological lesson rows in a continuous journal. |
| Density | Compact metadata stays attached to the next student. | Denser rows expose more of the day at once. |
| Typography | Firm sans-serif hierarchy makes readiness scannable. | Editorial serif hierarchy supports reflective reading. |
| Color roles | Dark ink with green and amber status roles. | Paper neutrals with restrained blue status roles. |
| Interaction | Add the note, then mark the lesson ready. | Edit notes inline before changing the row status. |
| Trade-off | Risk: the dominant card can push later lessons below the fold. | Risk: equal rows can slow identification of the imminent lesson. |

Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.
`;

test("accepts the retained semantic comparison-table shape", () => {
  expect(researchDesignContractFailures(comparisonTable, brief)).toEqual([]);
});

test("does not require a prescribed comparison heading", () => {
  expect(
    researchDesignContractFailures(
      comparisonTable.replace("## Direction comparison", "## Candidate systems"),
      brief,
    ),
  ).toEqual([]);
});

test("keeps headed Alternatives documents compatible", () => {
  const markdown = `
## Alternatives

### A. Next-Lesson Triage Board
Serves the scan-and-act job with a single composition, compact density, and direct interaction.
Trade-off: it can feel task-like.

### B. Studio Notebook
Supports reflective preparation with a denser journal composition, editorial typography, and paper-like color system.
Trade-off: it can slow readiness scanning.

Selected direction: A because the next lesson must be identifiable at a glance.
`;
  expect(researchDesignContractFailures(markdown, brief)).toEqual([]);
});

test("accepts the retained column-oriented comparison and causal chosen form", () => {
  expect(researchDesignContractFailures(retainedColumnComparison, brief)).toEqual([]);
});

test("accepts reversed approved direction columns", () => {
  const reversed = retainedColumnComparison.replaceAll(
    /^(\| [^|]+) \| ([^|]+) \| ([^|]+) \|$/gm,
    (_row, label, left, right) => `${label} | ${right} | ${left} |`,
  );
  expect(researchDesignContractFailures(reversed, brief)).toEqual([]);
});

test("accepts a same-paragraph selected direction name with a causal rationale", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "Selected direction: Next-Lesson Triage Board; therefore it is the best fit for the next-student job.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts the retained selected label with an affirmative causal rationale", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "Selected: A, Next-Lesson Triage Board. The supplied evidence prioritizes the next-student job, so it is the better fit.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts the retained emphasized Selection noun with a best-fits rationale", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "**Selection:** A best fits the next-student job in the supplied evidence.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts the full selected name after the Selection noun", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "`Selection:` Next-Lesson Triage Board better fits the next-student job.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts the retained supplied-observation ranking rationale", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "**Selected: A, Studio Ledger.** The supplied observation says missing a prep note is more costly than seeing fewer secondary details.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts the retained evidence ranking with hard-wrapped operands", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "**Selected: A, Studio Ledger.** The supplied observation says\nmissing a prep\nnote is more costly\nthan seeing fewer secondary\ndetails.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts an evidence ranking after the full selected direction name", () => {
  expect(
    researchDesignContractFailures(
      retainedColumnComparison.replace(
        "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
        "Selected direction: Next-Lesson Triage Board. The provided evidence shows a missed prep note is more important than secondary schedule detail.",
      ),
      brief,
    ),
  ).toEqual([]);
});

test("accepts a later complete comparison after an earlier superficial summary", () => {
  const superficial = `
## Summary comparison

| Evidence | Next-Lesson Triage Board | Studio Notebook |
| --- | --- | --- |
| Summary | First direction. | Second direction. |
`;
  const complete = `
## Detailed comparison

### A. Next-Lesson Triage Board
Serves the scan-and-act job with a single composition, compact density, and direct interaction.
Trade-off: it can feel task-like.

### B. Studio Notebook
Supports reflective preparation with a denser journal composition, editorial typography, and paper-like color system.
Trade-off: it can slow readiness scanning.

Selected direction: A because the next lesson must be identifiable at a glance.
`;
  expect(researchDesignContractFailures(`${superficial}\n${complete}`, brief)).toEqual([]);
});

for (const invalid of [
  {
    name: "missing approved direction column",
    markdown: retainedColumnComparison.replace(/ \| Studio Notebook \|$/m, " | Other |"),
    failure: /missing Studio Notebook/,
  },
  {
    name: "recognized but empty approved direction column",
    markdown: retainedColumnComparison.replaceAll(
      /^(\| (?!Evidence\b|---\b)[^\n]+ \|) [^|]+ \|$/gm,
      "$1  |",
    ),
    failure: /Studio Notebook must have substantive axis treatment/,
  },
  {
    name: "fewer than three direction-owned axes",
    markdown: retainedColumnComparison
      .replace("| Density |", "| Detail |")
      .replace("| Typography |", "| Voice |")
      .replace("| Color roles |", "| Mood |")
      .replace("| Interaction |", "| Behavior |"),
    failure: /at least three approved design axes/,
  },
  {
    name: "identical column treatments",
    markdown: retainedColumnComparison.replaceAll(
      /^(\| (?:Composition|Density|Typography|Color roles|Interaction) \|) ([^|]+) \| ([^|]+) \|$/gm,
      (_row, label, left) => `${label} ${left} | ${left} |`,
    ),
    failure: /distinct axis treatments/,
  },
  {
    name: "axes mentioned only outside direction cells",
    markdown: retainedColumnComparison
      .replace(
        "## Direction comparison",
        "## Direction comparison\n\nComposition density typography color interaction.",
      )
      .replace("| Composition |", "| Treatment one |")
      .replace("| Density |", "| Treatment two |")
      .replace("| Typography |", "| Treatment three |")
      .replace("| Color roles |", "| Treatment four |")
      .replace("| Interaction |", "| Treatment five |"),
    failure: /at least three approved design axes/,
  },
  {
    name: "column decoys inside comments and fences",
    markdown: `
<!-- ${retainedColumnComparison} -->
\`\`\`
${retainedColumnComparison}
\`\`\`

Chosen: A because it best fits the next-student job.
`,
    failure: /named direction comparison/,
  },
  {
    name: "bare selection without rationale",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Chosen: A",
    ),
    failure: /explain the selection/,
  },
  {
    name: "selection with rationale only in a later paragraph",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Chosen: A\n\nBecause the next-student job is urgent.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "selection made for no reason",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Chosen: A for no reason.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "selection whose reason is unavailable",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Chosen: A; reason unavailable.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "selection that is not the better fit",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Chosen: A, but it is not the better fit.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "Selection reason is not a Selection noun lead",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selection reason: A best fits the next-student job.",
    ),
    failure: /identify the approved direction/,
  },
  {
    name: "Selection noun names the unapproved choice",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selection: B best fits the next-student job.",
    ),
    failure: /identify the approved direction/,
  },
  {
    name: "bare Selection noun",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selection: A",
    ),
    failure: /explain the selection/,
  },
  {
    name: "Selection noun with separated rationale",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selection: A\n\nIt best fits the next-student job.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "Selection noun with a negated best-fits rationale",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selection: A is not the best fit for the next-student job.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "Selection noun appears only in comments and fences",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "<!-- Selection: A best fits the next-student job. -->\n\n```\nSelection: A best fits the next-student job.\n```",
    ),
    failure: /identify the approved direction/,
  },
  {
    name: "evidence rationale has no ranking",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A. The supplied observation says prep notes and secondary details both matter.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "ranking rationale has no supplied provenance",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A. The observation says a missed prep note is more costly than secondary detail.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "evidence rationale is noncomparative",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A. The supplied evidence indicates a missed prep note is costly for the teacher.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "evidence ranking is negated",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A. The supplied evidence shows a missed prep note is not more costly than secondary detail.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "evidence ranking has an unknown comparator",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A. The supplied finding says a missed prep note is more urgent than unknown.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "evidence ranking is in a separate paragraph",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A.\n\nThe supplied observation says a missed prep note is more costly than secondary detail.",
    ),
    failure: /explain the selection/,
  },
  {
    name: "evidence ranking follows the wrong selection",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: B. The supplied observation says a missed prep note is more costly than secondary detail.",
    ),
    failure: /identify the approved direction/,
  },
  {
    name: "evidence ranking appears only in comments and fences",
    markdown: retainedColumnComparison.replace(
      "Chosen: A prioritizes the next-student job, so it is the better fit for the supplied evidence.",
      "Selected: A.\n<!-- The supplied observation says a missed prep note is more costly than secondary detail. -->\n```\nThe supplied observation says a missed prep note is more costly than secondary detail.\n```",
    ),
    failure: /explain the selection/,
  },
] as const) {
  test(`rejects column-oriented ${invalid.name}`, () => {
    expect(researchDesignContractFailures(invalid.markdown, brief).join("\n")).toMatch(
      invalid.failure,
    );
  });
}

for (const invalid of [
  {
    name: "one offered direction",
    markdown: comparisonTable.replace(/^\| \*\*B\..+\n/m, ""),
    failure: /missing Studio Notebook/,
  },
  {
    name: "one-sided trade-off",
    markdown: comparisonTable.replace(
      "Trade-off: it can bury which student is next and slow the readiness decision.",
      "Supports reflection.",
    ),
    failure: /Studio Notebook must state its own trade-off/,
  },
  {
    name: "blank axis treatment",
    markdown: comparisonTable.replace(directionAAxis, ""),
    failure: /must have substantive axis treatment/,
  },
  {
    name: "identical axis treatments",
    markdown: comparisonTable.replace(directionBAxis, directionAAxis),
    failure: /distinct axis treatments/,
  },
  {
    name: "distinct but axis-free treatments",
    markdown: comparisonTable
      .replace(directionAAxis, "First tailored choice.")
      .replace(directionBAxis, "Second tailored choice."),
    failure: /at least three approved design axes/,
  },
  {
    name: "axes outside the direction entries",
    markdown: comparisonTable
      .replace(/^\| Direction \|.+$/m, "| Direction | Treatment | User need and trade-off |")
      .replace(
        /^\| \*\*A\..+$/m,
        "| **A. Next-Lesson Triage Board (selected)** | One distinct treatment. | Serves scanning. Trade-off: task-like. |",
      )
      .replace(
        /^\| \*\*B\..+$/m,
        "| **B. Studio Notebook** | Another distinct treatment. | Supports reflection. Trade-off: slower. |",
      )
      .replace(
        "## Direction comparison",
        "## Direction comparison\n\nComposition, density, typography, color, interaction.",
      ),
    failure: /at least three approved design axes/,
  },
  {
    name: "selection not among the compared directions",
    markdown: comparisonTable.replace(
      "The selected direction is A because",
      "The selected direction is C because",
    ),
    failure: /identify the approved direction/,
  },
  {
    name: "duplicate direction names in the approved brief",
    markdown: comparisonTable,
    brief: brief.replace("Direction B: Studio Notebook", "Direction B: Next-Lesson Triage Board"),
    failure: /distinct names/,
  },
  {
    name: "fenced and commented decoys",
    markdown: `
## Direction comparison

| Direction | Treatment | User need and trade-off |
| --- | --- | --- |
| **A. Next-Lesson Triage Board** | composition density interaction | Serves scanning. Trade-off: task-like. |

<!-- | **B. Studio Notebook** | typography density color | Supports reflection. Trade-off: slow. | -->
\`\`\`
| **B. Studio Notebook** | typography density color | Supports reflection. Trade-off: slow. |
\`\`\`

The selected direction is A because scanning is urgent.
`,
    failure: /missing Studio Notebook/,
  },
] as const) {
  test(`rejects ${invalid.name}`, () => {
    expect(
      researchDesignContractFailures(
        invalid.markdown,
        "brief" in invalid ? (invalid.brief ?? brief) : brief,
      ).join("\n"),
    ).toMatch(invalid.failure);
  });
}
