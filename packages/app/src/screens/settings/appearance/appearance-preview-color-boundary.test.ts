import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = path.join(__dirname, "appearance-preview.tsx");

function boundaryViolations(source: string): string[] {
  const violations: string[] = [];
  const rawTints = [...source.matchAll(/const (ADDED_TINT|REMOVED_TINT) = "(rgba\([^"\n]+\))";/g)];
  if (
    rawTints.length !== 2 ||
    rawTints[0]?.[0] !== 'const REMOVED_TINT = "rgba(248, 81, 73, 0.1)";' ||
    rawTints[1]?.[0] !== 'const ADDED_TINT = "rgba(46, 160, 67, 0.15)";'
  ) {
    violations.push("only the two established diff tint literals may be owned here");
  }
  if (!/addRow:\s*\{\s*backgroundColor:\s*ADDED_TINT,\s*\}/.test(source)) {
    violations.push("added tint must remain on styles.addRow");
  }
  if (!/removeRow:\s*\{\s*backgroundColor:\s*REMOVED_TINT,\s*\}/.test(source)) {
    violations.push("removed tint must remain on styles.removeRow");
  }
  if (
    !/const DIFF_ROW_DATASET = \{\s*"functional-color-boundary": "true",\s*"functional-color-surface": "diff",\s*\} as const;/.test(
      source,
    )
  ) {
    violations.push("diff row dataset must identify the narrow functional boundary");
  }
  const rowOpening = source.match(/<View\s+key=\{row\.key\}[\s\S]*?>/)?.[0] ?? "";
  if (!/testID=\{`appearance-preview-row-\$\{row\.key\}`\}/.test(rowOpening)) {
    violations.push("each snippet row needs a stable row-key test ID");
  }
  if (!/dataSet=\{row\.type === "context" \? undefined : DIFF_ROW_DATASET\}/.test(rowOpening)) {
    violations.push("only add/remove snippet rows may own the diff boundary");
  }
  if (!/style=\{rowStyle\(row\.type\)\}/.test(rowOpening)) {
    violations.push("the boundary must stay on the row tint owner");
  }
  const cardOpening = source.match(/<View\s+accessibilityRole="image"[\s\S]*?>/)?.[0] ?? "";
  if (cardOpening.includes("DIFF_ROW_DATASET")) {
    violations.push("the whole preview card must not own the diff boundary");
  }
  if (!/<Text style=\{markerStyle\(row\.type\)\}>\{row\.marker\}<\/Text>/.test(source)) {
    violations.push("the diff marker must stay inside its snippet row text");
  }
  return violations;
}

describe("Appearance preview functional diff color boundary", () => {
  it("classifies only the exact tinted snippet rows, not context or card chrome", () => {
    const source = readFileSync(SOURCE, "utf8");
    expect(boundaryViolations(source)).toEqual([]);
  });
});
