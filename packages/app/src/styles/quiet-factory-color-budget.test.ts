import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname, "..");

type CategoryRole =
  | "semantic-mark"
  | "semantic-text"
  | "diff-content"
  | "chart-content"
  | "plugin-theme-export"
  | "pair-identity";

interface CategoryUse {
  file: string;
  owner: string;
  field: string;
  token: string;
  line: number;
}

type CategoryApproval = Omit<CategoryUse, "line"> & { role: CategoryRole; reason: string };

// An approval names one read at one structural site. It is not a whole-file escape hatch:
// moving a status token into a row/header fill, adding another read, or deleting an approved
// read changes the multiset and requires a deliberate review.
const APPROVED_CATEGORY_USES: readonly CategoryApproval[] = [
  {
    file: "pair-split/pair-colors.ts",
    owner: "pairColorOf",
    field: "return",
    token: "pairColors",
    role: "pair-identity",
    reason: "One pair's tab mark and pane edge; docs/pair-split.md owns where they draw",
  },
  {
    file: "plugins/theme.ts",
    owner: "toPluginTheme",
    field: "statusDanger",
    token: "statusDanger",
    role: "plugin-theme-export",
    reason: "Export the host role without painting plugin content",
  },
  {
    file: "plugins/theme.ts",
    owner: "toPluginTheme",
    field: "statusSuccess",
    token: "statusSuccess",
    role: "plugin-theme-export",
    reason: "Export the host role without painting plugin content",
  },
  {
    file: "plugins/theme.ts",
    owner: "toPluginTheme",
    field: "statusWarning",
    token: "statusWarning",
    role: "plugin-theme-export",
    reason: "Export the host role without painting plugin content",
  },
  {
    file: "plugins/theme.ts",
    owner: "toPluginTheme",
    field: "statusOnDarkSuccess",
    token: "statusOnDarkSuccess",
    role: "plugin-theme-export",
    reason: "Export the host role without painting plugin content",
  },
  {
    file: "plugins/theme.ts",
    owner: "toPluginTheme",
    field: "statusOnDarkWarning",
    token: "statusOnDarkWarning",
    role: "plugin-theme-export",
    reason: "Export the host role without painting plugin content",
  },
  {
    file: "plugins/theme.ts",
    owner: "toPluginTheme",
    field: "statusOnDarkDanger",
    token: "statusOnDarkDanger",
    role: "plugin-theme-export",
    reason: "Export the host role without painting plugin content",
  },
  {
    file: "agent-stream/working-path.tsx",
    owner: "styles.queuedNode",
    field: "borderColor",
    token: "statusWarning",
    role: "semantic-mark",
    reason: "Queued path node mark",
  },
  {
    file: "agent-stream/working-path.tsx",
    owner: "styles.completeSegment",
    field: "backgroundColor",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Completed path segment mark",
  },
  {
    file: "agent-stream/working-path.tsx",
    owner: "styles.queuedSegment",
    field: "backgroundColor",
    token: "statusWarning",
    role: "semantic-mark",
    reason: "Queued path segment mark",
  },
  {
    file: "agent-stream/working-path.tsx",
    owner: "styles.activeHalo",
    field: "borderColor",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Active path halo mark",
  },
  {
    file: "agent-stream/working-path.tsx",
    owner: "styles.activeNode",
    field: "borderColor",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Active path node mark",
  },
  {
    file: "agent-stream/working-path.tsx",
    owner: "styles.activeNodeCore",
    field: "backgroundColor",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Active path core mark",
  },
  {
    file: "utils/status-dot-color.ts",
    owner: "getStatusDotColor",
    field: "return",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Shared running and attention dot",
  },
  {
    file: "utils/status-dot-color.ts",
    owner: "getStatusDotColor",
    field: "return",
    token: "statusWarning",
    role: "semantic-mark",
    reason: "Shared needs-input dot",
  },
  {
    file: "utils/status-dot-color.ts",
    owner: "getStatusDotColor",
    field: "return",
    token: "statusDanger",
    role: "semantic-mark",
    reason: "Shared failed dot",
  },
  {
    file: "components/sidebar/project-leading-visual.tsx",
    owner: "failedColorMapping",
    field: "color",
    token: "statusDanger",
    role: "semantic-mark",
    reason: "Collapsed-project failed glyph stroke",
  },
  {
    file: "git/pull-request-panel/check-status-color.ts",
    owner: "checkStatusColor",
    field: "return",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "CI success ring and glyph marks; count text shares the role",
  },
  {
    file: "git/pull-request-panel/check-status-color.ts",
    owner: "checkStatusColor",
    field: "return",
    token: "statusDanger",
    role: "semantic-mark",
    reason: "CI failure ring and glyph marks; count text shares the role",
  },
  {
    file: "git/pull-request-panel/check-status-color.ts",
    owner: "checkStatusColor",
    field: "return",
    token: "statusWarning",
    role: "semantic-mark",
    reason: "CI pending ring and glyph marks; count text shares the role",
  },
  {
    file: "components/ui/status-badge.tsx",
    owner: "styles.pillTextSuccess",
    field: "color",
    token: "statusSuccess",
    role: "semantic-text",
    reason: "Success badge text",
  },
  {
    file: "components/ui/status-badge.tsx",
    owner: "styles.pillTextWarning",
    field: "color",
    token: "statusWarning",
    role: "semantic-text",
    reason: "Warning badge text",
  },
  {
    file: "components/ui/status-badge.tsx",
    owner: "styles.pillTextError",
    field: "color",
    token: "statusDanger",
    role: "semantic-text",
    reason: "Error badge text",
  },
  {
    file: "git/diff-document/palette.ts",
    owner: "createDiffPalette",
    field: "addition",
    token: "statusSuccess",
    role: "diff-content",
    reason: "Diff addition foreground",
  },
  {
    file: "git/diff-document/palette.ts",
    owner: "createDiffPalette",
    field: "deletion",
    token: "statusDanger",
    role: "diff-content",
    reason: "Diff deletion foreground",
  },
  {
    file: "git/diff-document/palette.ts",
    owner: "createDiffPalette",
    field: "additionBackground",
    token: "statusSuccess",
    role: "diff-content",
    reason: "Diff addition canvas background",
  },
  {
    file: "git/diff-document/palette.ts",
    owner: "createDiffPalette",
    field: "deletionBackground",
    token: "statusDanger",
    role: "diff-content",
    reason: "Diff deletion canvas background",
  },
  {
    file: "provider-usage/card.tsx",
    owner: "styles.statusDotAvailable",
    field: "backgroundColor",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Provider availability dot",
  },
  {
    file: "provider-usage/card.tsx",
    owner: "styles.statusDotError",
    field: "backgroundColor",
    token: "statusDanger",
    role: "semantic-mark",
    reason: "Provider error dot",
  },
  {
    file: "provider-usage/window-bar.tsx",
    owner: "styles.atRisk",
    field: "color",
    token: "statusDanger",
    role: "semantic-text",
    reason: "Usage forecast risk text",
  },
  {
    file: "provider-usage/window-bar.tsx",
    owner: "styles.fillOk",
    field: "backgroundColor",
    token: "statusSuccess",
    role: "chart-content",
    reason: "Usage chart ok fill",
  },
  {
    file: "provider-usage/window-bar.tsx",
    owner: "styles.fillWarning",
    field: "backgroundColor",
    token: "statusWarning",
    role: "chart-content",
    reason: "Usage chart warning fill",
  },
  {
    file: "provider-usage/window-bar.tsx",
    owner: "styles.fillDanger",
    field: "backgroundColor",
    token: "statusDanger",
    role: "chart-content",
    reason: "Usage chart danger fill",
  },
  {
    file: "provider-usage/balance-bar.tsx",
    owner: "styles.fillOk",
    field: "backgroundColor",
    token: "statusSuccess",
    role: "chart-content",
    reason: "Balance chart ok fill",
  },
  {
    file: "provider-usage/balance-bar.tsx",
    owner: "styles.fillWarning",
    field: "backgroundColor",
    token: "statusWarning",
    role: "chart-content",
    reason: "Balance chart warning fill",
  },
  {
    file: "provider-usage/balance-bar.tsx",
    owner: "styles.fillDanger",
    field: "backgroundColor",
    token: "statusDanger",
    role: "chart-content",
    reason: "Balance chart danger fill",
  },
  {
    file: "provider-usage/balance-bar.tsx",
    owner: "styles.exhaustedValue",
    field: "color",
    token: "statusDanger",
    role: "semantic-text",
    reason: "Exhausted remaining-only credit amount",
  },
  {
    file: "components/context-window-meter.tsx",
    owner: "getMeterColors",
    field: "progress",
    token: "statusDanger",
    role: "chart-content",
    reason: "Context meter danger progress",
  },
  {
    file: "components/context-window-meter.tsx",
    owner: "getMeterColors",
    field: "progress",
    token: "palette.amber[500]",
    role: "chart-content",
    reason: "Context meter warning progress",
  },
  {
    file: "components/sidebar-workspace-list.tsx",
    owner: "styles.factoryStatusDotSuccess",
    field: "backgroundColor",
    token: "statusSuccess",
    role: "semantic-mark",
    reason: "Sidebar Factory project running or verified status dot",
  },
  {
    file: "components/sidebar-workspace-list.tsx",
    owner: "styles.factoryStatusDotWarning",
    field: "backgroundColor",
    token: "statusWarning",
    role: "semantic-mark",
    reason: "Sidebar Factory project waiting status dot",
  },
  {
    file: "components/sidebar-workspace-list.tsx",
    owner: "styles.factoryStatusDotDanger",
    field: "backgroundColor",
    token: "statusDanger",
    role: "semantic-mark",
    reason: "Sidebar Factory project failed or blocked status dot",
  },
  {
    file: "components/sidebar-workspace-list.tsx",
    owner: "styles.factoryStatusTextSuccess",
    field: "color",
    token: "statusSuccess",
    role: "semantic-text",
    reason: "Sidebar Factory project running or verified status label",
  },
  {
    file: "components/sidebar-workspace-list.tsx",
    owner: "styles.factoryStatusTextWarning",
    field: "color",
    token: "statusWarning",
    role: "semantic-text",
    reason: "Sidebar Factory project waiting status label",
  },
  {
    file: "components/sidebar-workspace-list.tsx",
    owner: "styles.factoryStatusTextDanger",
    field: "color",
    token: "statusDanger",
    role: "semantic-text",
    reason: "Sidebar Factory project failed or blocked status label",
  },
];

const PALETTE_HUES = new Set([
  "blue",
  "green",
  "red",
  "teal",
  "amber",
  "yellow",
  "purple",
  "orange",
]);
// This computed access is confined to a neutral status-dot helper whose return type is
// "foreground" | "foregroundMuted" (covered by provider-status-dot.test.ts).
const NEUTRAL_COMPUTED_COLOR_ACCESS = {
  file: "screens/settings/providers-section.tsx",
  owner: "getDotColor",
  key: "providerStatusDotColorRole(tone)",
} as const;
const ACCENT_BRIGHT_TEXT = /\bcolor:\s*theme\.colors\.accentBright\b/;
const LEGACY_COLOR_ALIAS =
  /theme\.colors(?:\.(?:background|popover|popoverForeground|primary|primaryForeground|secondary|secondaryForeground|muted|mutedForeground|accentBorder|input|ring)\b|\[\s*["'](?:background|popover|popoverForeground|primary|primaryForeground|secondary|secondaryForeground|muted|mutedForeground|accentBorder|input|ring)["']\s*\])/;
const ACCENT_TEXT = /\bcolor:\s*theme\.colors\.accent\b/;
const SEND_BACK_BACKGROUND = /backgroundColor:\s*theme\.colors\.sendbackText\b/;
const SEND_BACK_STATUS_FILL =
  /(?:backgroundColor|statusDotColor)\s*[:=]\s*theme\.colors\.sendbackText\b|return\s+theme\.colors\.sendbackText\b/;
const CHROME_STATUS_FILL_FILES = [
  "components/app-diagnostic-sheet.tsx",
  "components/host-status-dot.tsx",
  "components/sidebar/project-leading-visual.tsx",
  "screens/settings/host-page.tsx",
  "screens/settings/providers-section.tsx",
];

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(entryPath);
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [entryPath];
  });
}

function memberSegments(node: ts.Node): string[] | null {
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const base = memberSegments(node.expression);
    return base ? [...base, node.name.text] : null;
  }
  if (ts.isElementAccessExpression(node)) {
    const base = memberSegments(node.expression);
    const index = node.argumentExpression;
    return base && (ts.isStringLiteral(index) || ts.isNumericLiteral(index))
      ? [...base, index.text]
      : null;
  }
  return null;
}

function categoryToken(node: ts.Node): string | null {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
  const segments = memberSegments(node);
  if (!segments) return null;
  if (
    segments.length === 3 &&
    segments[0] === "theme" &&
    segments[1] === "colors" &&
    (segments[2]?.startsWith("status") || segments[2] === "pairColors")
  ) {
    return segments[2];
  }
  let paletteSegments: string[] | null = null;
  if (segments[0] === "theme" && segments[1] === "colors") {
    paletteSegments = segments.slice(2);
  } else if (segments[0] === "palette") {
    paletteSegments = segments;
  }
  if (
    paletteSegments?.length === 3 &&
    paletteSegments[0] === "palette" &&
    PALETTE_HUES.has(paletteSegments[1]!) &&
    /^\d+$/.test(paletteSegments[2]!)
  ) {
    return `palette.${paletteSegments[1]}[${paletteSegments[2]}]`;
  }
  return null;
}

function propertyName(node: ts.PropertyName): string {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)
    ? node.text
    : node.getText();
}

function categoryOwnerAndField(node: ts.Node): { owner: string; field: string } {
  const properties: string[] = [];
  let owner = "module";
  let inStyleSheet = false;
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isPropertyAssignment(current)) properties.push(propertyName(current.name));
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      ts.isIdentifier(current.expression.expression) &&
      current.expression.expression.text === "StyleSheet" &&
      current.expression.name.text === "create"
    ) {
      inStyleSheet = true;
    }
    if (owner === "module" && ts.isFunctionDeclaration(current) && current.name) {
      owner = current.name.text;
    }
    if (
      ts.isVariableDeclaration(current) &&
      ts.isIdentifier(current.name) &&
      current.initializer &&
      (ts.isArrowFunction(current.initializer) || ts.isFunctionExpression(current.initializer))
    ) {
      if (owner === "module") owner = current.name.text;
    }
  }
  return {
    owner: inStyleSheet ? `styles.${properties[1] ?? "unknown"}` : owner,
    field: properties[0] ?? "return",
  };
}

function categoryUseKey(use: Omit<CategoryUse, "line">): string {
  return `${use.file}|${use.owner}|${use.field}|${use.token}`;
}

function trackedColorObject(segments: string[] | null): boolean {
  if (segments?.[0] !== "theme" || segments[1] !== "colors") return false;
  if (segments.length === 2) return true;
  if (segments[2] !== "palette") return false;
  return segments.length === 3 || (segments.length === 4 && PALETTE_HUES.has(segments[3]!));
}

function themeColorDestructure(node: ts.Node): boolean {
  if (!ts.isVariableDeclaration(node) || !ts.isObjectBindingPattern(node.name)) return false;
  if (!node.initializer || memberSegments(node.initializer)?.join(".") !== "theme") return false;
  return node.name.elements.some((element) => {
    const name = element.propertyName ?? element.name;
    return ts.isIdentifier(name) && name.text === "colors";
  });
}

function wholeColorObjectAlias(node: ts.Node): boolean {
  if (trackedColorObject(memberSegments(node))) {
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) return false;
    if (ts.isElementAccessExpression(node.parent) && node.parent.expression === node) return false;
    if (ts.isVariableDeclaration(node.parent) && ts.isObjectBindingPattern(node.parent.name)) {
      return false;
    }
    return true;
  }
  return themeColorDestructure(node);
}

function computedColorKey(
  node: ts.Node,
  relative: string,
  sourceFile: ts.SourceFile,
): "approved-neutral" | string | null {
  if (!ts.isElementAccessExpression(node)) return null;
  if (ts.isStringLiteral(node.argumentExpression) || ts.isNumericLiteral(node.argumentExpression)) {
    return null;
  }
  const base = memberSegments(node.expression);
  if (base?.[0] !== "theme" || base[1] !== "colors") return null;
  const key = node.argumentExpression.getText(sourceFile);
  if (
    relative === NEUTRAL_COMPUTED_COLOR_ACCESS.file &&
    categoryOwnerAndField(node).owner === NEUTRAL_COMPUTED_COLOR_ACCESS.owner &&
    key === NEUTRAL_COMPUTED_COLOR_ACCESS.key
  ) {
    return "approved-neutral";
  }
  return key;
}

function destructuredCategoryAliases(node: ts.Node): string[] {
  if (!ts.isVariableDeclaration(node) || !ts.isObjectBindingPattern(node.name)) return [];
  const base = node.initializer && memberSegments(node.initializer);
  if (base?.join(".") !== "theme.colors" && base?.join(".") !== "theme.colors.palette") {
    return [];
  }
  return node.name.elements.flatMap((element) => {
    const name = element.propertyName ?? element.name;
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) return [];
    return name.text.startsWith("status") ||
      (base.length === 2 && name.text === "palette") ||
      (base.length === 3 && PALETTE_HUES.has(name.text))
      ? [name.text]
      : [];
  });
}

function scanCategoryUses(
  relative: string,
  source: string,
): {
  uses: CategoryUse[];
  violations: string[];
} {
  const uses: CategoryUse[] = [];
  const violations: string[] = [];
  if (
    !/\btheme\s*(?:\.\s*colors|\[\s*["']colors["']\s*\])|\b(?:const|let|var)\s*\{[^}]*\bcolors\b[^}]*\}\s*=\s*theme\b|\bpalette\s*(?:\.|\[)/.test(
      source,
    )
  ) {
    return { uses, violations };
  }
  const sourceFile = ts.createSourceFile(
    relative,
    source,
    ts.ScriptTarget.Latest,
    true,
    relative.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let neutralComputedCount = 0;
  const lineOf = (node: ts.Node) =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const visit = (node: ts.Node): void => {
    if (wholeColorObjectAlias(node)) {
      violations.push(`${relative}:${lineOf(node)} whole-object theme.colors alias`);
    }
    const computedKey = computedColorKey(node, relative, sourceFile);
    if (computedKey === "approved-neutral") {
      neutralComputedCount += 1;
      if (neutralComputedCount > 1) {
        violations.push(`${relative}:${lineOf(node)} duplicate neutral computed theme.colors key`);
      }
    } else if (computedKey) {
      violations.push(`${relative}:${lineOf(node)} computed theme.colors key ${computedKey}`);
    }
    const token = categoryToken(node);
    if (token) {
      uses.push({
        file: relative,
        ...categoryOwnerAndField(node),
        token,
        line: lineOf(node),
      });
    }
    for (const alias of destructuredCategoryAliases(node)) {
      violations.push(`${relative}:${lineOf(node)} destructured category-color alias ${alias}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (relative === NEUTRAL_COMPUTED_COLOR_ACCESS.file && neutralComputedCount === 0) {
    violations.push(`${relative}:0 missing approved neutral computed theme.colors key`);
  }
  return { uses, violations };
}

function categoryColorHits(filePath: string, source = readFileSync(filePath, "utf8")): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  const { uses, violations } = scanCategoryUses(relative, source);
  const approvals = APPROVED_CATEGORY_USES.filter((approval) => approval.file === relative);
  const approvedCounts = new Map<string, number>();
  for (const approval of approvals) {
    const key = categoryUseKey(approval);
    approvedCounts.set(key, (approvedCounts.get(key) ?? 0) + 1);
  }
  const observedCounts = new Map<string, number>();
  for (const use of uses) {
    const key = categoryUseKey(use);
    const count = (observedCounts.get(key) ?? 0) + 1;
    observedCounts.set(key, count);
    if (count > (approvedCounts.get(key) ?? 0)) {
      violations.push(
        `${relative}:${use.line} unapproved category-color read ${use.owner}.${use.field} = ${use.token}`,
      );
    }
  }
  for (const approval of approvals) {
    const key = categoryUseKey(approval);
    if ((observedCounts.get(key) ?? 0) < (approvedCounts.get(key) ?? 0)) {
      violations.push(
        `${relative}:0 missing approved ${approval.role} read ${approval.owner}.${approval.field} = ${approval.token} (${approval.reason})`,
      );
      observedCounts.set(key, approvedCounts.get(key)!);
    }
  }
  source.split("\n").forEach((line, index) => {
    if (ACCENT_BRIGHT_TEXT.test(line)) {
      violations.push(`${relative}:${index + 1} bright accent text ${line.trim()}`);
    }
  });
  return violations;
}

function legacyColorAliasHits(filePath: string): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  return readFileSync(filePath, "utf8")
    .split("\n")
    .flatMap((line, index) =>
      LEGACY_COLOR_ALIAS.test(line) ? [`${relative}:${index + 1} ${line.trim()}`] : [],
    );
}

function accentRoleHits(filePath: string): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  return readFileSync(filePath, "utf8")
    .split("\n")
    .flatMap((line, index) =>
      /theme\.colors\.accent\b/.test(line) ? [`${relative}:${index + 1} ${line.trim()}`] : [],
    );
}

function accentTextHits(filePath: string): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  return readFileSync(filePath, "utf8")
    .split("\n")
    .flatMap((line, index) =>
      ACCENT_TEXT.test(line) ? [`${relative}:${index + 1} ${line.trim()}`] : [],
    );
}

function sendBackBackgroundHits(filePath: string): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  return readFileSync(filePath, "utf8")
    .split("\n")
    .flatMap((line, index) =>
      SEND_BACK_BACKGROUND.test(line) ? [`${relative}:${index + 1} ${line.trim()}`] : [],
    );
}

function sendBackStatusFillHits(filePath: string): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  return readFileSync(filePath, "utf8")
    .split("\n")
    .flatMap((line, index) =>
      SEND_BACK_STATUS_FILL.test(line) ? [`${relative}:${index + 1} ${line.trim()}`] : [],
    );
}

function terminalDropOverlayViolations(source: string): string[] {
  const syntax = ts.createSourceFile(
    "terminal-emulator.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const ownedSources: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "terminalDropNeutral") {
      ownedSources.push(node.getText(syntax));
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "dropOverlayStyle"
    ) {
      ownedSources.push(node.getText(syntax));
    }
    ts.forEachChild(node, visit);
  };
  visit(syntax);

  const violations: string[] = [];
  if (ownedSources.length !== 2) violations.push("terminal drop neutral paint owner is missing");
  if (
    !/<div\s+data-testid="terminal-file-drop-overlay"\s+data-functional-color-owner="host-chrome"\s+style=\{dropOverlayStyle\}\s*\/>/.test(
      source,
    )
  ) {
    violations.push("terminal drop overlay has moved or unknown host ownership");
  }
  const rawColor =
    /#[\da-f]{3,8}\b|rgba?\(\s*\d{1,3}\s*[, ]\s*\d{1,3}\s*[, ]\s*\d{1,3}(?:\s*[,/]\s*[\d.]+)?\s*\)/gi;
  for (const color of ownedSources.join("\n").match(rawColor) ?? []) {
    const channels = color.startsWith("#")
      ? (() => {
          const digits = color.slice(1);
          const expanded =
            digits.length === 3 ? [...digits].map((digit) => digit.repeat(2)).join("") : digits;
          return [0, 2, 4].map((offset) => Number.parseInt(expanded.slice(offset, offset + 2), 16));
        })()
      : color
          .match(/\d{1,3}/g)!
          .slice(0, 3)
          .map(Number);
    if (Math.max(...channels) - Math.min(...channels) > 3) {
      violations.push(`terminal drop overlay has raw chromatic paint ${color}`);
    }
  }
  return violations;
}

describe("quiet-factory color budget", () => {
  it("keeps live host sheet drag handles on the passive neutral theme role", () => {
    const memoizedHandles = [
      "components/adaptive-modal-sheet.tsx",
      "components/ui/combobox.tsx",
      "components/tool-call-sheet.tsx",
    ];

    for (const relative of memoizedHandles) {
      const source = readFileSync(path.join(SOURCE_ROOT, relative), "utf8");
      expect(source).toMatch(
        /const handleIndicatorStyle = useMemo\(\s*\(\) => \(\{ backgroundColor: theme\.colors\.foregroundExtraMuted \}\),\s*\[theme\.colors\.foregroundExtraMuted\]/,
      );
    }
    const commandCenter = readFileSync(
      path.join(SOURCE_ROOT, "command-center/command-center.tsx"),
      "utf8",
    );
    expect(commandCenter).toMatch(
      /sheetHandle:\s*\{\s*backgroundColor: theme\.colors\.foregroundExtraMuted/,
    );
    const fileExplorer = readFileSync(
      path.join(SOURCE_ROOT, "components/file-explorer-pane.tsx"),
      "utf8",
    );
    expect(fileExplorer).not.toMatch(/\bhandleIndicator\s*:/);
  });

  it("keeps host-owned terminal drop paint achromatic inside the functional boundary", () => {
    const source = readFileSync(path.join(SOURCE_ROOT, "components/terminal-emulator.tsx"), "utf8");
    expect(terminalDropOverlayViolations(source)).toEqual([]);

    const blue = source.replace(
      "border: `2px solid ${neutral.border}`",
      'border: "2px solid rgba(78, 161, 255, 0.72)"',
    );
    const unknownOwner = source.replace(
      'data-functional-color-owner="host-chrome"',
      'data-functional-color-owner="terminal-content"',
    );
    expect(blue).not.toBe(source);
    expect(unknownOwner).not.toBe(source);
    expect(terminalDropOverlayViolations(blue)).toEqual([
      "terminal drop overlay has raw chromatic paint rgba(78, 161, 255, 0.72)",
    ]);
    expect(terminalDropOverlayViolations(unknownOwner)).toEqual([
      "terminal drop overlay has moved or unknown host ownership",
    ]);
  });

  it("keeps status and palette category color inside functional content", () => {
    const sourceFiles = listSourceFiles(SOURCE_ROOT);
    const violations = sourceFiles.flatMap((filePath) => categoryColorHits(filePath));
    const existingFiles = new Set(
      sourceFiles.map((filePath) => path.relative(SOURCE_ROOT, filePath)),
    );
    for (const approval of APPROVED_CATEGORY_USES) {
      if (!existingFiles.has(approval.file)) {
        violations.push(`${approval.file}:0 missing approved source file`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("rejects a new category-color header inside a formerly exempt source file", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/card.tsx");
    const source = readFileSync(filePath, "utf8");
    const injected = source.replace(
      "  header: {\n",
      "  header: {\n    backgroundColor: theme.colors.statusSuccess,\n",
    );
    expect(injected).not.toBe(source);
    expect(categoryColorHits(filePath, injected)).toEqual([
      expect.stringContaining("provider-usage/card.tsx"),
    ]);
  });

  it("rejects a chart file's category color when moved into its label-row chrome", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/window-bar.tsx");
    const source = readFileSync(filePath, "utf8");
    const injected = source.replace(
      "  labelRow: {\n",
      "  labelRow: {\n    backgroundColor: theme.colors.statusWarning,\n",
    );
    expect(injected).not.toBe(source);
    expect(categoryColorHits(filePath, injected)).toEqual([
      expect.stringContaining("styles.labelRow.backgroundColor = statusWarning"),
    ]);
  });

  it("rejects duplicate and stale category-color approvals", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/card.tsx");
    const source = readFileSync(filePath, "utf8");
    const approvedRead = "backgroundColor: theme.colors.statusSuccess,";
    const duplicate = source.replace(
      approvedRead,
      "backgroundColor: theme.colors.statusSuccess || theme.colors.statusSuccess,",
    );
    const removed = source.replace(approvedRead, "backgroundColor: theme.colors.foregroundMuted,");
    expect(duplicate).not.toBe(source);
    expect(removed).not.toBe(source);
    expect(categoryColorHits(filePath, duplicate)).toEqual([
      expect.stringContaining(
        "unapproved category-color read styles.statusDotAvailable.backgroundColor",
      ),
    ]);
    expect(categoryColorHits(filePath, removed)).toEqual([
      expect.stringContaining(
        "missing approved semantic-mark read styles.statusDotAvailable.backgroundColor",
      ),
    ]);
  });

  it("rejects bracket access and destructured category-color aliases", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/card.tsx");
    const source = readFileSync(filePath, "utf8");
    const injected = source.replace(
      "  header: {\n",
      '  header: {\n    backgroundColor: theme["colors"]["statusSuccess"],\n    borderColor: theme.colors.palette["green"][500],\n',
    );
    const destructured = source.replace(
      "function statusText(usage: ProviderUsage): string | null {",
      "function statusText(usage: ProviderUsage): string | null {\n  const { statusSuccess: unreviewedColor } = theme.colors;",
    );
    expect(injected).not.toBe(source);
    expect(destructured).not.toBe(source);
    expect(categoryColorHits(filePath, injected)).toEqual([
      expect.stringContaining("styles.header.backgroundColor = statusSuccess"),
      expect.stringContaining("styles.header.borderColor = palette.green[500]"),
    ]);
    expect(categoryColorHits(filePath, destructured)).toEqual([
      expect.stringContaining("destructured category-color alias statusSuccess"),
    ]);
  });

  it("rejects aliases of the whole theme color object", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/card.tsx");
    const source = readFileSync(filePath, "utf8");
    const alias = source.replace(
      "const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });",
      "const mutedIconColor = (theme: Theme) => { const paletteRoles = theme.colors; return { color: paletteRoles.statusSuccess }; };",
    );
    const destructured = source.replace(
      "const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });",
      "const mutedIconColor = (theme: Theme) => { const { colors: paletteRoles } = theme; return { color: paletteRoles.statusSuccess }; };",
    );
    expect(alias).not.toBe(source);
    expect(destructured).not.toBe(source);
    expect(categoryColorHits(filePath, alias)).toEqual([
      expect.stringContaining("whole-object theme.colors alias"),
    ]);
    expect(categoryColorHits(filePath, destructured)).toEqual([
      expect.stringContaining("whole-object theme.colors alias"),
    ]);
  });

  it("rejects aliases of the chromatic palette object and hue scale", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/card.tsx");
    const source = readFileSync(filePath, "utf8");
    const palette = source.replace(
      "const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });",
      "const mutedIconColor = (theme: Theme) => { const chromatic = theme.colors.palette; return { color: chromatic.purple[500] }; };",
    );
    const hue = source.replace(
      "const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });",
      "const mutedIconColor = (theme: Theme) => { const purple = theme.colors.palette.purple; return { color: purple[500] }; };",
    );
    expect(palette).not.toBe(source);
    expect(hue).not.toBe(source);
    expect(categoryColorHits(filePath, palette)).toEqual([
      expect.stringContaining("whole-object theme.colors alias"),
    ]);
    expect(categoryColorHits(filePath, hue)).toEqual([
      expect.stringContaining("whole-object theme.colors alias"),
    ]);
  });

  it("rejects dynamic theme color keys and chromatic teal/purple in chrome", () => {
    const filePath = path.join(SOURCE_ROOT, "provider-usage/card.tsx");
    const source = readFileSync(filePath, "utf8");
    const computed = source.replace(
      "const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });",
      'const mutedIconColor = (theme: Theme) => { const dynamicKey = "statusSuccess"; return { color: theme.colors[dynamicKey] }; };',
    );
    const palette = source.replace(
      "  header: {\n",
      "  header: {\n    backgroundColor: theme.colors.palette.teal[200],\n    borderColor: theme.colors.palette.purple[500],\n",
    );
    expect(computed).not.toBe(source);
    expect(palette).not.toBe(source);
    expect(categoryColorHits(filePath, computed)).toEqual([
      expect.stringContaining("computed theme.colors key"),
    ]);
    expect(categoryColorHits(filePath, palette)).toEqual([
      expect.stringContaining("styles.header.backgroundColor = palette.teal[200]"),
      expect.stringContaining("styles.header.borderColor = palette.purple[500]"),
    ]);
  });

  it("allows exactly one existing neutral computed provider-dot lookup", () => {
    const filePath = path.join(SOURCE_ROOT, "screens/settings/providers-section.tsx");
    const source = readFileSync(filePath, "utf8");
    const duplicate = source.replace(
      "return theme.colors[providerStatusDotColorRole(tone)];",
      "return theme.colors[providerStatusDotColorRole(tone)] || theme.colors[providerStatusDotColorRole(tone)];",
    );
    expect(duplicate).not.toBe(source);
    expect(categoryColorHits(filePath, duplicate)).toEqual([
      expect.stringContaining("duplicate neutral computed theme.colors key"),
    ]);
  });

  it("keeps approvals unique and explains each permitted role", () => {
    const keys = APPROVED_CATEGORY_USES.map(categoryUseKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      APPROVED_CATEGORY_USES.filter((approval) => approval.reason.trim().length === 0),
    ).toEqual([]);
  });

  it("tracks every authored chromatic palette scale", () => {
    const themeSource = readFileSync(path.join(SOURCE_ROOT, "styles/theme.ts"), "utf8");
    const sourceFile = ts.createSourceFile("theme.ts", themeSource, ts.ScriptTarget.Latest, true);
    let baseColors: ts.VariableDeclaration | undefined;
    for (const statement of sourceFile.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      baseColors = statement.declarationList.declarations.find(
        (declaration) =>
          ts.isIdentifier(declaration.name) && declaration.name.text === "baseColors",
      );
      if (baseColors) break;
    }
    expect(baseColors).toBeDefined();
    const initializer = baseColors?.initializer;
    expect(initializer && ts.isAsExpression(initializer)).toBe(true);
    const palette = initializer && ts.isAsExpression(initializer) ? initializer.expression : null;
    expect(palette && ts.isObjectLiteralExpression(palette)).toBe(true);
    const authoredHues =
      palette && ts.isObjectLiteralExpression(palette)
        ? palette.properties
            .filter(ts.isPropertyAssignment)
            .map((property) => propertyName(property.name))
            .filter((name) => !["white", "black", "zinc", "gray", "slate"].includes(name))
            .sort()
        : [];
    expect([...PALETTE_HUES].sort()).toEqual(authoredHues);
  });

  it("keeps removed legacy color aliases out of application code", () => {
    const violations = listSourceFiles(SOURCE_ROOT).flatMap(legacyColorAliasHits);
    expect(violations).toEqual([]);
  });

  it("keeps Lemon out of text roles", () => {
    const violations = listSourceFiles(SOURCE_ROOT).flatMap(accentTextHits);
    expect(violations).toEqual([]);
  });

  it("keeps send-back color out of first-party chrome fills", () => {
    const violations = listSourceFiles(SOURCE_ROOT).flatMap(sendBackBackgroundHits);
    expect(violations).toEqual([]);
  });

  it("keeps indirect send-back roles out of known chrome status-fill producers", () => {
    const violations = CHROME_STATUS_FILL_FILES.flatMap((relative) =>
      sendBackStatusFillHits(path.join(SOURCE_ROOT, relative)),
    );
    expect(violations).toEqual([]);
  });

  it("keeps Review focus and browser toolbar chrome neutral", () => {
    const neutralChromeFiles = [
      path.join(SOURCE_ROOT, "review/surface.tsx"),
      path.join(SOURCE_ROOT, "desktop/browser/pane/index.electron.tsx"),
    ];
    const violations = neutralChromeFiles.flatMap(accentRoleHits);
    expect(violations).toEqual([]);
  });

  it("keeps project-row hover chevrons on the muted foreground role", () => {
    const source = readFileSync(
      path.join(SOURCE_ROOT, "components/sidebar/project-leading-visual.tsx"),
      "utf8",
    );
    expect(source).toMatch(/const ThemedChevronDown = withUnistyles\(ChevronDown\)/);
    expect(source).toMatch(/const ThemedChevronRight = withUnistyles\(ChevronRight\)/);
    expect(source).toMatch(
      /<ThemedChevronDown size=\{14\} uniProps=\{foregroundMutedColorMapping\} \/>/,
    );
    expect(source).toMatch(
      /<ThemedChevronRight size=\{14\} uniProps=\{foregroundMutedColorMapping\} \/>/,
    );
    expect(source).not.toMatch(/<Chevron(?:Down|Right)[^>]*\bcolor=/);
  });

  it("keeps every change-request action icon generic and neutral", () => {
    const source = readFileSync(path.join(SOURCE_ROOT, "git/use-actions.tsx"), "utf8");
    expect(source).not.toMatch(/\b(?:ForgeBrandIcon|getForgeBrandColorMapping)\b/);
    expect(source).toMatch(
      /withUnistyles\(GitPullRequest,\s*\(theme\)\s*=>\s*\(\{\s*color:\s*theme\.colors\.foregroundMuted,?\s*\}\)\)/,
    );
    for (const actionId of [
      "pr",
      "merge-pr-squash",
      "merge-pr-merge",
      "merge-pr-rebase",
      "enable-pr-auto-merge-squash",
      "enable-pr-auto-merge-merge",
      "enable-pr-auto-merge-rebase",
      "disable-pr-auto-merge",
    ]) {
      expect(source).toMatch(
        new RegExp(`(?:["']${actionId}["']|${actionId}):\\s*\\{[^}]*\\bicon:\\s*prIcon\\b`),
      );
    }
  });

  it("keeps the first-party browser inspector neutral and separate from page elements", () => {
    const selector = readFileSync(
      path.join(SOURCE_ROOT, "desktop/browser/pane/element-selector.electron.ts"),
      "utf8",
    );
    const colors = [...selector.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(([color]) => color);
    expect(colors.filter((color) => !["#14120D", "#FAFDF7", "#D2CDBD"].includes(color))).toEqual(
      [],
    );
    expect(selector).not.toContain("last.classList.add('__openkals-hover')");
    expect(selector).toContain("hoverRect.className = '__openkals-hover-rect'");
  });
});
