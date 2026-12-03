import ts from "typescript";
import path from "node:path";
import { constants } from "node:fs";
import { lstat, readdir, open } from "node:fs/promises";
import { createHash } from "node:crypto";

const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "test-results",
  ".dev",
  ".expo",
  ".cache",
  "bundled-plugins",
]);
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
]);
const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".html",
  ".htm",
  ".md",
  ".mdx",
  ".txt",
  ".vue",
  ".svelte",
  ".xml",
  ".svg",
  ".yaml",
  ".yml",
]);
const ASSET_EXTENSIONS = new Set([".ttf", ".otf", ".woff", ".woff2"]);
const SCRIPT_KINDS = new Map([
  [".ts", ts.ScriptKind.TS],
  [".tsx", ts.ScriptKind.TSX],
  [".js", ts.ScriptKind.JS],
  [".jsx", ts.ScriptKind.JSX],
  [".mjs", ts.ScriptKind.JS],
  [".cjs", ts.ScriptKind.JS],
  [".json", ts.ScriptKind.JSON],
]);
const FAMILY_KEYS = new Set([
  "fontfamily",
  "uifamily",
  "datafamily",
  "displayfamily",
  "monofamily",
  "fontstack",
  "appfont",
  "uifont",
  "displayfont",
  "monofont",
  "uifontfamily",
  "monofontfamily",
  "displayfontfamily",
  "datafontfamily",
]);
const METRIC_KEYS = new Set([
  "fontsize",
  "fontweight",
  "fontstyle",
  "fontvariant",
  "fontstretch",
  "fontdisplay",
  "fontfeaturesettings",
  "fontvariationsettings",
  "lineheight",
  "letterspacing",
  "uibasefontsize",
  "codefontsize",
  "fontscale",
]);
const FAMILY_ROLES = new Set(["ui", "mono", "display", "data", "sans"]);
const ROLE_KEYS = new Set([
  ...FAMILY_ROLES,
  "pagetitle",
  "contentheading",
  "cardtitle",
  "sectiontitle",
  "body",
  "secondary",
]);
const MARKER_KEYS = new Set(["pdisplay", "pmono", "datapdisplay", "datapmono"]);
const FONT_NAME = /font|typograph/i;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_VALUE = 512;
const MAX_SNIPPET = 240;
const QUOTES = new Set(['"', "'"]);
const CSS_END = new Set([";", "}", "\n", "\r"]);

function normalizedKey(key) {
  return key.replace(/[-_]/g, "").toLowerCase();
}
function comparison(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
function findingOrder(a, b) {
  return (
    comparison(a.root, b.root) ||
    comparison(a.file, b.file) ||
    a.line - b.line ||
    a.column - b.column ||
    comparison(a.kind, b.kind) ||
    comparison(a.key, b.key) ||
    comparison(a.value, b.value)
  );
}
function contextFor(file) {
  const lower = file.toLowerCase();
  if (/(^|\/)(?:__tests__|tests?|e2e|test-fixtures)(\/|$)|\.(?:test|spec)\./.test(lower))
    return "test";
  if (/(^|\/)(?:docs|public-docs)(\/|$)|\.(?:md|mdx|txt)$/.test(lower)) return "documentation";
  if (/(^|\/)(?:examples?|plugin-examples)(\/|$)/.test(lower)) return "example";
  if (/(^|\/)(?:scripts|tools)(\/|$)/.test(lower)) return "tool";
  return "source";
}
function expressionValue(node, source) {
  return ts.isStringLiteralLike(node) ? node.text : node.getText(source);
}
function expressionClass(node) {
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  )
    return "literal";
  if (
    ts.isIdentifier(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  )
    return "reference";
  return "computed";
}
function keyPosition(node, source) {
  return node.getStart(source) + (ts.isStringLiteralLike(node) ? 1 : 0);
}
function propertyKind(key, fontContainer = false) {
  if (METRIC_KEYS.has(key)) return "metric";
  if (FAMILY_KEYS.has(key)) return "family";
  if (fontContainer && FAMILY_ROLES.has(key)) return "family";
  if (key === "font") return "shorthand";
  return null;
}
function fontVariable(name) {
  return name.startsWith("--") && /font|sans|mono|typograph/i.test(name);
}
function familyFunction(name) {
  return (
    /(?:font|family|stack)$/i.test(name) &&
    !/(?:size|weight|scale|style|variant|spacing|height)/i.test(name)
  );
}

function emitter({ root, file, content }) {
  const findings = new Map();
  const starts = [0];
  for (let index = 0; index < content.length; index += 1)
    if (content[index] === "\n") starts.push(index + 1);
  function emit({ offset, kind, key, value, classification, evidence }) {
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid;
    }
    const start = starts[low];
    const next = content.indexOf("\n", start);
    const end = next < 0 ? content.length : next;
    const snippetStart = Math.max(start, offset - 60);
    const text = String(value);
    const finding = {
      root,
      file,
      line: low + 1,
      column: offset - start + 1,
      kind,
      key,
      value: text.slice(0, MAX_VALUE),
      classification,
      context: contextFor(file),
      evidence,
      snippet: content.slice(snippetStart, Math.min(end, snippetStart + MAX_SNIPPET)),
    };
    if (text.length > MAX_VALUE || snippetStart > start || end > snippetStart + MAX_SNIPPET)
      finding.truncated = true;
    const identity = `${offset}:${kind}:${normalizedKey(key)}`;
    if (!findings.has(identity)) findings.set(identity, finding);
  }
  return { emit, findings };
}

function cssStep(content, index, state) {
  const char = content[index];
  const top = !state.quote && !state.parentheses && !state.interpolation;
  if (top && content.startsWith("\\n", index)) return 0;
  if (char === "\\" && QUOTES.has(content[index + 1])) {
    const escaped = content[index + 1];
    state.quote = state.quote === escaped ? "" : escaped;
    return 2;
  }
  if (state.quote) {
    if (char === state.quote && content[index - 1] !== "\\") state.quote = "";
    return 1;
  }
  if (QUOTES.has(char)) {
    state.quote = char;
    return 1;
  }
  if (state.interpolation) {
    if (char === "{") state.interpolation += 1;
    if (char === "}") state.interpolation -= 1;
    return 1;
  }
  if (content.startsWith("${", index)) {
    state.interpolation = 1;
    return 2;
  }
  if (char === "(") state.parentheses += 1;
  if (char === ")") state.parentheses -= 1;
  if (!state.parentheses && CSS_END.has(char)) return 0;
  return 1;
}
function cssValue(content, start) {
  const state = { quote: "", parentheses: 0, interpolation: 0 };
  let end = start;
  while (end < content.length) {
    const step = cssStep(content, end, state);
    if (!step) break;
    end += step;
  }
  return content.slice(start, end).trim();
}
function scanText(content, emit) {
  const property =
    /\b(font(?:-?(?:family|size|weight|style|variant|stretch|display|feature-settings|variation-settings))?|line-?height|letter-?spacing)\s*:/gi;
  for (const match of content.matchAll(property)) {
    const key = match[1];
    const value = cssValue(content, match.index + match[0].length);
    const kind = propertyKind(normalizedKey(key)) ?? "metric";
    const canonicalCss =
      /^(?:font(?:-(?:family|size|weight|style|variant|stretch|display|feature-settings|variation-settings))?|line-height|letter-spacing)$/i.test(
        key,
      );
    const dynamic = !canonicalCss || /\$\{|\bvar\(|\bv-bind\(/.test(value);
    emit({
      offset: match.index,
      kind,
      key,
      value,
      classification: dynamic ? "computed" : "literal",
      evidence: "text",
    });
  }
  scanAttributes(content, emit);
  for (const match of content.matchAll(/--[\w-]+/g)) {
    if (!fontVariable(match[0])) continue;
    const tail = content.slice(match.index + match[0].length);
    const colon = /^\s*:/.exec(tail);
    const value = colon
      ? cssValue(content, match.index + match[0].length + colon[0].length)
      : match[0];
    emit({
      offset: match.index,
      kind: "css-variable",
      key: match[0],
      value,
      classification: colon ? "definition" : "reference",
      evidence: "text",
    });
  }
  for (const match of content.matchAll(/\bdata-p(?:display|mono)\b/g))
    emit({
      offset: match.index,
      kind: "override-marker",
      key: match[0],
      value: match[0],
      classification: "reference",
      evidence: "text",
    });
  for (const match of content.matchAll(
    /[\w./:@%+?=#~-]+\.(?:ttf|otf|woff2?)\b(?:\?[^\s"'`);}]*)?/gi,
  ))
    emit({
      offset: match.index,
      kind: "asset-reference",
      key: "font-asset",
      value: match[0],
      classification: "asset",
      evidence: "text",
    });
}
function scanAttributes(content, emit) {
  const attributes =
    /\b(font(?:-?family|-?size|-?weight|-?style|-?variant)?|line-?height|letter-?spacing|data-p(?:display|mono))\s*=\s*["']([^"']*)["']/gi;
  for (const match of content.matchAll(attributes)) {
    const key = normalizedKey(match[1]);
    const marker = MARKER_KEYS.has(key);
    emit({
      offset: match.index,
      kind: marker ? "override-marker" : (propertyKind(key) ?? "family"),
      key: match[1],
      value: match[2],
      classification: marker ? "set" : "literal",
      evidence: "text",
    });
  }
  for (const tag of content.matchAll(/<font\b[^>]*>/gi)) {
    const face = /\bface\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
    if (face)
      emit({
        offset: tag.index + face.index,
        kind: "family",
        key: "face",
        value: face[1],
        classification: "literal",
        evidence: "text",
      });
  }
}

function declarationFrame(node, source, frame, emit) {
  const declaration =
    ts.isVariableDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isMethodDeclaration(node);
  if (!declaration || !node.name) return frame;
  const name = node.name.getText(source);
  if (!FONT_NAME.test(name)) return frame;
  emit({
    offset: keyPosition(node.name, source),
    kind: "token-definition",
    key: name,
    value: node.initializer ? expressionValue(node.initializer, source) : node.getText(source),
    classification: "definition",
    evidence: "ast",
  });
  return { ...frame, fontContainer: true, fontFunction: familyFunction(name) };
}
function scanProperty(node, source, frame, emit) {
  const property =
    ts.isPropertyAssignment(node) ||
    ts.isPropertySignature(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isJsxAttribute(node);
  if (!property) return frame;
  const name = ts.isStringLiteralLike(node.name) ? node.name.text : node.name.getText(source);
  const key = normalizedKey(name);
  const valueNode = node.initializer ?? node.type;
  if (!valueNode) return frame;
  const kind = propertyKind(key, frame.fontContainer);
  const metadata = {
    offset: keyPosition(node.name, source),
    key: name,
    value: expressionValue(valueNode, source),
    evidence: "ast",
  };
  if (kind)
    emit({
      ...metadata,
      kind,
      classification: node.initializer ? expressionClass(valueNode) : "definition",
    });
  if (MARKER_KEYS.has(key)) emit({ ...metadata, kind: "override-marker", classification: "set" });
  if (!kind && FONT_NAME.test(name))
    emit({ ...metadata, kind: "token-definition", classification: "definition" });
  if (FONT_NAME.test(name))
    return { ...frame, fontContainer: true, fontFunction: familyFunction(name) };
  return frame;
}
function scanFamilyOutput(expression, source, emit) {
  const pending = [expression];
  while (pending.length) {
    const node = pending.pop();
    if (ts.isConditionalExpression(node)) {
      pending.push(node.whenFalse, node.whenTrue);
      continue;
    }
    if (ts.isParenthesizedExpression(node)) {
      pending.push(node.expression);
      continue;
    }
    const family =
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      ts.isIdentifier(node) ||
      ts.isPropertyAccessExpression(node);
    if (family)
      emit({
        offset: node.getStart(source),
        kind: "family",
        key: "return",
        value: expressionValue(node, source),
        classification: expressionClass(node),
        evidence: "ast",
      });
  }
}
function scanReference(node, source, emit) {
  if (ts.isPropertyAccessExpression(node)) {
    const expression = node.getText(source);
    const base = node.expression.getText(source);
    const role =
      ROLE_KEYS.has(normalizedKey(node.name.text)) &&
      (/^(?:t|type|roles)$/.test(base) || FONT_NAME.test(base));
    if (role)
      emit({
        offset: node.getStart(source),
        kind: "role-reference",
        key: expression,
        value: expression,
        classification: "reference",
        evidence: "ast",
      });
    else if (FONT_NAME.test(expression))
      emit({
        offset: node.getStart(source),
        kind: "reference",
        key: expression,
        value: expression,
        classification: "reference",
        evidence: "ast",
      });
    return;
  }
  if (!ts.isIdentifier(node) || !FONT_NAME.test(node.text)) return;
  const parent = node.parent;
  if (parent.name === node || ts.isPropertyAccessExpression(parent)) return;
  emit({
    offset: node.getStart(source),
    kind: "reference",
    key: node.text,
    value: node.text,
    classification: "reference",
    evidence: "ast",
  });
}
function scanAssignments(node, source, emit) {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(node.left)
  )
    return;
  const name = node.left.name.text;
  const kind = propertyKind(normalizedKey(name));
  if (kind)
    emit({
      offset: node.left.name.getStart(source),
      kind,
      key: name,
      value: expressionValue(node.right, source),
      classification: expressionClass(node.right),
      evidence: "ast",
    });
}
function scanDomCalls(node, source, emit) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const method = node.expression.name.text;
  const keyNode = node.arguments[0];
  if (!keyNode || !ts.isStringLiteralLike(keyNode)) return;
  const key = keyNode.text;
  const metadata = {
    offset: keyPosition(keyNode, source),
    key,
    value: node.arguments[1] ? expressionValue(node.arguments[1], source) : method,
    evidence: "ast",
  };
  if (/^data-p(?:display|mono)$/.test(key)) {
    const actions = { setAttribute: "set", removeAttribute: "remove" };
    emit({ ...metadata, kind: "override-marker", classification: actions[method] ?? "reference" });
  }
  const methods = { setProperty: "set", removeProperty: "remove", getPropertyValue: "reference" };
  if (!methods[method]) return;
  const kind = fontVariable(key) ? "css-variable" : propertyKind(normalizedKey(key));
  if (kind) emit({ ...metadata, kind, classification: methods[method] });
}
function scanAst({ file, content, emit }) {
  const scriptKind = SCRIPT_KINDS.get(path.extname(file).toLowerCase());
  if (scriptKind === undefined) return [];
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind);
  const pending = [{ node: source, fontFunction: false, fontContainer: false }];
  while (pending.length) {
    const frame = pending.pop();
    const node = frame.node;
    const declared = declarationFrame(node, source, frame, emit);
    const next = scanProperty(node, source, declared, emit);
    if (ts.isReturnStatement(node) && node.expression && next.fontFunction)
      scanFamilyOutput(node.expression, source, emit);
    if (ts.isArrowFunction(node) && next.fontFunction && !ts.isBlock(node.body))
      scanFamilyOutput(node.body, source, emit);
    scanReference(node, source, emit);
    scanAssignments(node, source, emit);
    scanDomCalls(node, source, emit);
    const children = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let index = children.length - 1; index >= 0; index -= 1)
      pending.push({ ...next, node: children[index] });
  }
  return source.parseDiagnostics.map((diagnostic) => ({
    code: "parse-error",
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    offset: diagnostic.start ?? 0,
  }));
}
function scanSource({ root, file, content }) {
  const collector = emitter({ root, file, content });
  const diagnostics = scanAst({ file, content, emit: collector.emit });
  scanText(content, collector.emit);
  return { findings: [...collector.findings.values()].sort(findingOrder), diagnostics };
}
export function scanFontSource({ root, file, content }) {
  return scanSource({ root, file: file.replaceAll("\\", "/"), content }).findings;
}

async function readSource(file) {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile())
      throw Object.assign(new Error("Source is not a regular file"), { code: "not-regular-file" });
    if (stat.size > MAX_SOURCE_BYTES)
      throw Object.assign(new Error(`Source exceeds ${MAX_SOURCE_BYTES} byte read budget`), {
        code: "source-too-large",
      });
    const chunks = [];
    let total = 0;
    while (total <= MAX_SOURCE_BYTES) {
      const buffer = Buffer.alloc(Math.min(65536, MAX_SOURCE_BYTES + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      chunks.push(buffer.subarray(0, bytesRead));
    }
    if (total > MAX_SOURCE_BYTES)
      throw Object.assign(new Error(`Source exceeds ${MAX_SOURCE_BYTES} byte read budget`), {
        code: "source-too-large",
      });
    const bytes = Buffer.concat(chunks, total);
    return {
      content: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    await handle.close();
  }
}
function reportError(report, root, file, cause) {
  report.errors.push({
    root: root.name,
    file,
    code: cause.code ?? "read-error",
    message: cause.message ?? String(cause),
  });
}
function directoryExcluded(name) {
  return IGNORED_DIRECTORIES.has(name) || /\.(?:app|xcarchive)$/i.test(name);
}
async function scanEntry({ entry, directory, root, summary, report }) {
  const relative = path.posix.join(directory, entry.name);
  let reason = null;
  if (entry.isSymbolicLink()) reason = "symlink";
  else if (entry.isDirectory()) {
    if (!directoryExcluded(entry.name)) return relative;
    reason = "excluded-directory";
  } else if (!entry.isFile()) reason = "not-regular-file";
  else if (LOCKFILES.has(entry.name)) reason = "lockfile";
  if (reason) {
    summary.skipped.push({ path: relative, reason });
    return null;
  }
  const extension = path.extname(entry.name).toLowerCase();
  if (ASSET_EXTENSIONS.has(extension)) {
    summary.fontAssets += 1;
    report.findings.push({
      root: root.name,
      file: relative,
      line: 1,
      column: 1,
      kind: "asset",
      key: extension.slice(1),
      value: relative,
      classification: "asset",
      context: contextFor(relative),
      snippet: relative.slice(0, MAX_SNIPPET),
    });
    return null;
  }
  if (!SOURCE_EXTENSIONS.has(extension)) {
    summary.skipped.push({ path: relative, reason: "unsupported-extension" });
    return null;
  }
  try {
    const source = await readSource(path.join(root.path, relative));
    const scanned = scanSource({ root: root.name, file: relative, content: source.content });
    summary.sourceFiles += 1;
    report.files.push({ root: root.name, path: relative, sha256: source.sha256 });
    report.findings.push(...scanned.findings);
    for (const diagnostic of scanned.diagnostics) reportError(report, root, relative, diagnostic);
  } catch (cause) {
    reportError(report, root, relative, cause);
    summary.skipped.push({ path: relative, reason: cause.code ?? "read-error" });
  }
  return null;
}
async function scanRoot(root, report) {
  const summary = { ...root, sourceFiles: 0, fontAssets: 0, skipped: [] };
  report.roots.push(summary);
  let stat;
  try {
    stat = await lstat(root.path);
  } catch (cause) {
    reportError(report, root, ".", cause);
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    const reason = stat.isSymbolicLink() ? "symlink" : "not-directory";
    summary.skipped.push({ path: ".", reason });
    reportError(report, root, ".", { code: reason, message: `Requested scan root is ${reason}` });
    return;
  }
  const pending = [""];
  while (pending.length) {
    const directory = pending.pop();
    let entries;
    try {
      entries = await readdir(path.join(root.path, directory), { withFileTypes: true });
    } catch (cause) {
      reportError(report, root, directory || ".", cause);
      continue;
    }
    entries.sort((a, b) => comparison(a.name, b.name));
    const directories = [];
    for (const entry of entries) {
      const child = await scanEntry({ entry, directory, root, summary, report });
      if (child !== null) directories.push(child);
    }
    for (let index = directories.length - 1; index >= 0; index -= 1)
      pending.push(directories[index]);
  }
  summary.skipped.sort((a, b) => comparison(a.path, b.path));
}
export async function scanFontRoots({ roots }) {
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    roots: [],
    files: [],
    findings: [],
    errors: [],
    exclusions: {
      directories: [...IGNORED_DIRECTORIES].sort(),
      directorySuffixes: [".app", ".xcarchive"],
      lockfiles: [...LOCKFILES].sort(),
      sourceExtensions: [...SOURCE_EXTENSIONS].sort(),
      maxSourceBytes: MAX_SOURCE_BYTES,
      symlinks: "not followed during enumeration; leaf reads use O_NOFOLLOW where available",
      unsupportedExtensions: "disclosed in each root's skipped list",
      snapshot:
        "non-atomic: assumes quiescent directory topology; does not lock ancestors or resolve runtime font/CSS precedence",
    },
  };
  const sorted = roots
    .map((root) => ({ name: root.name, path: path.resolve(root.path) }))
    .sort((a, b) => comparison(a.name, b.name) || comparison(a.path, b.path));
  for (const root of sorted) await scanRoot(root, report);
  report.files.sort((a, b) => comparison(a.root, b.root) || comparison(a.path, b.path));
  report.findings.sort(findingOrder);
  report.errors.sort(
    (a, b) =>
      comparison(a.root, b.root) ||
      comparison(a.file, b.file) ||
      comparison(a.code, b.code) ||
      comparison(a.message, b.message),
  );
  return report;
}
