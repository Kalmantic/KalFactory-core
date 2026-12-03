const DIRECTION_LINE = /^Direction\s+([A-Z0-9]+)\s*:\s*(.+)$/gim;
const DESIGN_AXIS_PATTERNS = [
  /\b(?:composition|layout|surface|page|panel)\b/i,
  /\b(?:density|dense|denser|compact|spacious)\b/i,
  /\b(?:typography|type|typeface|font|sans|serif)\b/i,
  /\b(?:colors?|palette|ink|neutral|green|amber)\b/i,
  /\b(?:interaction|actions?|steps?|input|writing)\b/i,
] as const;

interface ApprovedDirection {
  id: string;
  name: string;
}

interface ApprovedDesignContract {
  directions: ApprovedDirection[];
  selected: ApprovedDirection | null;
  failures: string[];
}

interface ComparisonEntry {
  body: string;
  axisContent: string;
}

type ComparisonEntries = Map<string, ComparisonEntry[]>;

function normalize(value: string): string {
  return value.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function visibleMarkdown(markdown: string): string {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "");
}

function approvedDirections(brief: string): ApprovedDirection[] {
  return [...brief.matchAll(DIRECTION_LINE)].map((match) => ({
    id: match[1]?.trim() ?? "",
    name: match[2]?.trim() ?? "",
  }));
}

function markdownSections(markdown: string): string[] {
  const headings = [...markdown.matchAll(/^##\s+(.+)$/gm)];
  if (headings.length === 0) return [markdown];
  return headings.map((heading, index) => {
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? markdown.length;
    return markdown.slice(start, end);
  });
}

function directionForLabel(
  label: string,
  directions: readonly ApprovedDirection[],
): ApprovedDirection | null {
  const normalizedLabel = normalize(label);
  return (
    directions.find((direction) => normalizedLabel.includes(normalize(direction.name))) ?? null
  );
}

function addEntry(
  entries: ComparisonEntries,
  direction: ApprovedDirection,
  body: string,
  axisContent: string,
): void {
  entries.set(direction.id, [...(entries.get(direction.id) ?? []), { body, axisContent }]);
}

function headedComparisonEntries(
  section: string,
  directions: readonly ApprovedDirection[],
): ComparisonEntries {
  const entries: ComparisonEntries = new Map();
  const headings = [...section.matchAll(/^###\s+(.+)$/gm)];
  for (const [index, heading] of headings.entries()) {
    const direction = directionForLabel(heading[1] ?? "", directions);
    if (!direction) continue;
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? section.length;
    const body = section.slice(start, end);
    addEntry(entries, direction, body, body);
  }
  return entries;
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function tableComparisonEntries(
  table: string,
  directions: readonly ApprovedDirection[],
): ComparisonEntries {
  const entries: ComparisonEntries = new Map();
  const rows = table.split("\n").filter((line) => /^\s*\|.*\|\s*$/.test(line));
  const headerCells = tableCells(rows[0] ?? "||");
  const declaredAxisIndexes = headerCells.flatMap((cell, index) =>
    index > 0 && DESIGN_AXIS_PATTERNS.some((pattern) => pattern.test(cell)) ? [index] : [],
  );
  const axisIndexes =
    declaredAxisIndexes.length > 0
      ? declaredAxisIndexes
      : headerCells.slice(1, -1).map((_, index) => index + 1);
  const header = axisIndexes.map((index) => headerCells[index] ?? "").join(" ");
  for (const row of rows.slice(1)) {
    const cells = tableCells(row);
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    const direction = directionForLabel(cells[0] ?? "", directions);
    if (!direction) continue;
    const axisContent = axisIndexes.map((index) => cells[index] ?? "").join(" ");
    addEntry(entries, direction, `${header}\n${cells.slice(1).join(" ")}`, axisContent);
  }
  return entries;
}

function columnTableComparisonEntries(
  table: string,
  directions: readonly ApprovedDirection[],
): ComparisonEntries {
  const entries: ComparisonEntries = new Map();
  const rows = table.split("\n").filter((line) => /^\s*\|.*\|\s*$/.test(line));
  const headerCells = tableCells(rows[0] ?? "||");
  const directionColumns = headerCells.flatMap((cell, index) => {
    if (index === 0) return [];
    const direction = directionForLabel(cell, directions);
    return direction ? [{ direction, index }] : [];
  });
  if (directionColumns.length === 0) return entries;

  const content = new Map<
    number,
    { direction: ApprovedDirection; body: string[]; axisContent: string[] }
  >();
  for (const column of directionColumns) {
    content.set(column.index, { direction: column.direction, body: [], axisContent: [] });
  }
  for (const row of rows.slice(1)) {
    const cells = tableCells(row);
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    const label = cells[0]?.trim() ?? "";
    if (!label) continue;
    const isAxis = DESIGN_AXIS_PATTERNS.some((pattern) => pattern.test(label));
    for (const column of directionColumns) {
      const cell = cells[column.index]?.trim() ?? "";
      if (!cell) continue;
      const line = `${label}: ${cell}`;
      const columnContent = content.get(column.index)!;
      columnContent.body.push(line);
      if (isAxis) columnContent.axisContent.push(line);
    }
  }
  for (const columnContent of content.values()) {
    addEntry(
      entries,
      columnContent.direction,
      columnContent.body.join("\n"),
      columnContent.axisContent.join("\n"),
    );
  }
  return entries;
}

function comparisonCandidates(
  markdown: string,
  directions: readonly ApprovedDirection[],
): ComparisonEntries[] {
  return markdownSections(markdown).flatMap((section) => {
    const headed = headedComparisonEntries(section, directions);
    const tables = section.match(/(?:^\s*\|.*\|\s*$\n?){2,}/gm) ?? [];
    return [
      headed,
      ...tables.flatMap((table) => [
        tableComparisonEntries(table, directions),
        columnTableComparisonEntries(table, directions),
      ]),
    ].filter((entries) => entries.size > 0);
  });
}

function approvedDesignContract(brief: string): ApprovedDesignContract {
  const directions = approvedDirections(brief);
  const failures: string[] = [];
  if (directions.length < 2) {
    failures.push("approved brief must contain at least two named directions");
  }
  if (
    new Set(directions.map((direction) => normalize(direction.name))).size !== directions.length
  ) {
    failures.push("approved brief directions must have distinct names");
  }

  const selectedValue = brief.match(/^Selected direction:\s*(.+)$/im)?.[1]?.trim() ?? "";
  const selected =
    directions.find(
      (direction) =>
        normalize(selectedValue) === normalize(direction.id) ||
        normalize(selectedValue) === normalize(direction.name),
    ) ?? null;
  if (!selected) failures.push("approved brief selection must name one approved direction");
  if (!(brief.match(/^Selection reason:\s*(.+)$/im)?.[1]?.trim() ?? "")) {
    failures.push("approved brief must contain a selection reason");
  }
  return { directions, selected, failures };
}

function directionEntryFailures(
  directions: readonly ApprovedDirection[],
  entries: ReadonlyMap<string, ComparisonEntry[]>,
): string[] {
  const failures: string[] = [];
  for (const direction of directions) {
    const directionEntries = entries.get(direction.id) ?? [];
    if (directionEntries.length === 0) {
      failures.push(`docs/design.md comparison is missing ${direction.name}`);
      continue;
    }
    const body = directionEntries.map((entry) => entry.body).join("\n");
    const axisContent = directionEntries
      .map((entry) => entry.axisContent)
      .join("\n")
      .trim();
    if (!axisContent) {
      failures.push(`${direction.name} must have substantive axis treatment`);
    }
    if (!/\b(?:serves?|supports?|fit|user need|audience|job)\b/i.test(body)) {
      failures.push(`${direction.name} must state the user need it serves`);
    }
    if (!/\b(?:trade-?off|risk|limitation|cost|drawback)\b/i.test(body)) {
      failures.push(`${direction.name} must state its own trade-off`);
    }
    const coveredAxes = DESIGN_AXIS_PATTERNS.filter((pattern) => pattern.test(axisContent));
    if (coveredAxes.length < 3) {
      failures.push(`${direction.name} must compare at least three approved design axes`);
    }
  }
  const signatures = directions.map((direction) =>
    normalize((entries.get(direction.id) ?? []).map((entry) => entry.axisContent).join("\n")),
  );
  if (signatures.every(Boolean) && new Set(signatures).size !== signatures.length) {
    failures.push("approved directions must have distinct axis treatments");
  }
  return failures;
}

function selectionFailures(visible: string, selected: ApprovedDirection | null): string[] {
  if (!selected) return [];
  const selectedValue = `(?:${escapeRegExp(selected.id)}\\b|${escapeRegExp(selected.name)}\\b)`;
  const verbIdentifiesSelected = new RegExp(
    `\\b(?:selected|chosen)(?:\\s+direction)?\\s*(?:is|:)?\\s*(?:${escapeRegExp(selected.id)}\\b|${escapeRegExp(selected.name)}\\b)`,
    "i",
  );
  const nounIdentifiesSelected = new RegExp(`\\bselection\\s*:\\s*${selectedValue}`, "i");
  const negatesRationale =
    /\b(?:no|not|without)\s+(?:\w+\s+){0,3}(?:reason|priority|prioritize(?:s|d|r|ing)?|prioritise(?:s|d|r|ing)?|(?:the\s+)?(?:better|best)\s+fits?)\b|\breason(?:\s+is|\s*:)?\s+(?:unavailable|unknown|missing|none)\b/i;
  const hasEvidenceRankingRationale = (paragraph: string): boolean =>
    (paragraph.match(/[^.!?]+(?:[.!?]+|$)/g) ?? []).some((sentence) => {
      const ranking = sentence.match(
        /\b(?:supplied|provided)\s+(?:observation|evidence|findings?)\s+(?:says|shows|indicates)\s+([^.!?]{1,160}?)\s+(?:is|are)\s+(?:more|less)\s+(?:costly|important|urgent|valuable)\s+than\s+([^.!?]{1,160})[.!?]*$/i,
      );
      if (!ranking) return false;
      const rankedContent = ranking[1]?.trim() ?? "";
      const comparator = ranking[2]?.trim() ?? "";
      const negated = /\b(?:no|not|never|without)\b/i;
      const unknown = /\b(?:unknown|unavailable|unspecified|unclear|none|tbd)\b/i;
      return (
        Boolean(rankedContent) &&
        Boolean(comparator) &&
        !negated.test(rankedContent) &&
        !negated.test(comparator) &&
        !unknown.test(rankedContent) &&
        !unknown.test(comparator)
      );
    });
  const explainsSelection = (paragraph: string): boolean => {
    if (negatesRationale.test(paragraph)) return false;
    return (
      [
        /\bbecause\s+(?!(?:no|not|without|unknown|unavailable|missing|none)\b)\S+/i,
        /\breason(?:\s+is|\s*:|\s+—|\s+-)?\s+(?!(?:no|not|without|unknown|unavailable|missing|none)\b)\S+/i,
        /\b(?:therefore|so)\b\s*[,;:]?\s+(?!(?:no|not|without|unknown|unavailable|missing|none)\b)\S+/i,
        /\b(?:priority|prioritize(?:s|d|r|ing)?|prioritise(?:s|d|r|ing)?)\b\s+(?!(?:no|not|without|unknown|unavailable|missing|none)\b)\S+/i,
        /\b(?:better|best)\s+fits?\b/i,
      ].some((pattern) => pattern.test(paragraph)) || hasEvidenceRankingRationale(paragraph)
    );
  };
  const validSelection = visible
    .split(/\n\s*\n+/)
    .map((paragraph) => paragraph.replace(/[*_`]/g, ""))
    .some(
      (paragraph) =>
        (verbIdentifiesSelected.test(paragraph) || nounIdentifiesSelected.test(paragraph)) &&
        explainsSelection(paragraph),
    );
  return validSelection
    ? []
    : ["docs/design.md must identify the approved direction and explain the selection"];
}

export function researchDesignContractFailures(markdown: string, brief: string): string[] {
  const approved = approvedDesignContract(brief);
  if (approved.directions.length < 2) return approved.failures;

  const visible = visibleMarkdown(markdown);
  const candidates = comparisonCandidates(visible, approved.directions);
  if (candidates.length === 0) {
    return [...approved.failures, "docs/design.md must contain a named direction comparison"];
  }
  const evaluated = candidates.map((entries) => ({
    entries,
    failures: directionEntryFailures(approved.directions, entries),
  }));
  const comparison =
    evaluated.find((candidate) => candidate.failures.length === 0) ??
    evaluated.toSorted(
      (left, right) =>
        right.entries.size - left.entries.size || left.failures.length - right.failures.length,
    )[0];
  if (!comparison) {
    return [...approved.failures, "docs/design.md comparison could not be read"];
  }
  const failures = [
    ...approved.failures,
    ...comparison.failures,
    ...selectionFailures(visible, approved.selected),
  ];

  return failures;
}
