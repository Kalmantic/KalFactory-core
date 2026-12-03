import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { scanFontRoots, scanFontSource } from "./scan.mjs";

const kinds = new Set([
  "family",
  "metric",
  "token-definition",
  "reference",
  "role-reference",
  "css-variable",
  "override-marker",
  "asset-reference",
  "asset",
  "shorthand",
]);
const classifications = new Set([
  "literal",
  "computed",
  "reference",
  "definition",
  "asset",
  "set",
  "remove",
]);
const contexts = new Set(["source", "test", "documentation", "example", "tool"]);

function position(content, needle) {
  const offset = content.indexOf(needle);
  assert.ok(offset >= 0, `Fixture is missing ${needle}`);
  const before = content.slice(0, offset).split("\n");
  return { line: before.length, column: before.at(-1).length + 1 };
}

function finding(findings, predicate, message) {
  const result = findings.find(predicate);
  assert.ok(result, `${message}\n${JSON.stringify(findings, null, 2)}`);
  return result;
}

function atLocation(actual, content, needle) {
  assert.deepEqual({ line: actual.line, column: actual.column }, position(content, needle));
}

async function source(content, file = "src/widget.tsx") {
  const findings = await scanFontSource({ root: "host", file, content });
  assert.ok(Array.isArray(findings));
  for (const entry of findings) {
    assert.equal(entry.root, "host");
    assert.equal(entry.file, file);
    assert.ok(Number.isInteger(entry.line) && entry.line >= 1);
    assert.ok(Number.isInteger(entry.column) && entry.column >= 1);
    assert.ok(kinds.has(entry.kind), `Unknown kind ${entry.kind}`);
    assert.ok(
      classifications.has(entry.classification),
      `Unknown classification ${entry.classification}`,
    );
    assert.ok(contexts.has(entry.context), `Unknown context ${entry.context}`);
    assert.equal(typeof entry.key, "string");
    assert.equal(typeof entry.value, "string");
    assert.equal(typeof entry.snippet, "string");
    assert.ok(entry.snippet.length <= 240);
    assert.ok(entry.value.length <= 512);
  }
  return findings;
}

test("TSX family declarations, computed references and metrics retain exact locations", async () => {
  const content = `throw new Error("SCANNED CODE MUST NOT EXECUTE");
const literal = { fontFamily: "Georgia, serif", fontSize: 28, fontWeight: 500, lineHeight: 35 };
const dynamic = { fontFamily: theme.fontFamily.ui };
export const view = <Text style={dynamic}>Hello</Text>;`;
  const findings = await source(content);
  const family = finding(
    findings,
    (entry) => entry.kind === "family" && entry.value.includes("Georgia"),
    "Literal family omitted",
  );
  assert.equal(family.classification, "literal");
  atLocation(family, content, "fontFamily:");
  const computed = finding(
    findings,
    (entry) => entry.kind === "family" && entry.value.includes("theme.fontFamily.ui"),
    "Computed family omitted",
  );
  assert.ok(["computed", "reference"].includes(computed.classification));
  atLocation(computed, content, "fontFamily: theme");
  for (const key of ["fontSize", "fontWeight", "lineHeight"]) {
    atLocation(
      finding(findings, (entry) => entry.kind === "metric" && entry.key === key, `${key} omitted`),
      content,
      `${key}:`,
    );
  }
  assert.ok(
    findings.some(
      (entry) => entry.kind === "role-reference" && entry.value.includes("theme.fontFamily.ui"),
    ),
  );
});

test("font defaults and font containers are discoverable without module execution", async () => {
  const content = `function defaultUIFont() { return "system-ui, sans-serif"; }
const fonts = { ui: "Arial, sans-serif", display: "Georgia, serif", data: "Courier New, monospace" };
const typography = { pageTitle: { fontSize: 28, fontWeight: 500 } };
const unrelated = "This is ordinary product copy";`;
  const findings = await source(content);
  for (const value of ["system-ui", "Arial", "Georgia", "Courier New"]) {
    finding(
      findings,
      (entry) => entry.kind === "family" && entry.value.includes(value),
      `${value} font default/container omitted`,
    );
  }
  finding(
    findings,
    (entry) =>
      entry.kind === "token-definition" && /fonts|typography/.test(entry.key + entry.value),
    "Named font tokens omitted",
  );
  assert.ok(!findings.some((entry) => entry.value.includes("ordinary product copy")));
});

test("conditional host defaults and uppercase font containers retain all platform choices", async () => {
  const content = `export const QUIET_FACTORY_FONTS = {
  ui: "Instrument Sans", mono: "IBM Plex Mono", display: "Young Serif",
} as const;
export function quietFactoryUiFontStack(os: string): string {
  if (os === "web") return "system-ui, sans-serif";
  return os === "ios" ? "System" : "sans-serif";
}
export function quietFactoryMonoFontStack(os: string): string {
  if (os === "web") return \`"\${QUIET_FACTORY_FONTS.mono}", ui-monospace, monospace\`;
  return QUIET_FACTORY_FONTS.mono;
}
export function quietFactoryDisplayFontStack(os: string): string {
  if (os === "web") return "Georgia, serif";
  return os === "ios" ? "Georgia" : "serif";
}`;
  const findings = await source(content);
  for (const value of [
    "Instrument Sans",
    "IBM Plex Mono",
    "Young Serif",
    "system-ui",
    "System",
    "sans-serif",
    "Georgia",
    "serif",
  ]) {
    finding(
      findings,
      (entry) => entry.kind === "family" && entry.value.includes(value),
      `${value} platform default omitted`,
    );
  }
  finding(
    findings,
    (entry) => entry.kind === "role-reference" && entry.value.includes("QUIET_FACTORY_FONTS.mono"),
    "Host mono token reference omitted",
  );
});

test("Wiki role routing exposes each semantic UI role call with its source location", async () => {
  const content = `const type = factoryTypography(theme);
const roles = {
  pageTitle: role(type.ui, 28, 35, "500"),
  contentHeading: role(type.ui, 22, 28.6, "500"),
  body: role(type.ui, 14, 21.7, "400"),
};`;
  const findings = await source(content);
  for (const line of [3, 4, 5]) {
    finding(
      findings,
      (entry) =>
        entry.kind === "role-reference" && entry.line === line && entry.value.includes("type.ui"),
      `Wiki semantic role at line ${line} omitted`,
    );
  }
});

test("Appearance setting family and size keys are classified by their semantic role", async () => {
  const content = `const preferences = {
  uiFontFamily: "Arial", monoFontFamily: "Courier New", displayFontFamily: "Georgia",
  uiBaseFontSize: 18, codeFontSize: 14, fontScale: 1.25,
};`;
  const findings = await source(content);
  for (const key of ["uiFontFamily", "monoFontFamily", "displayFontFamily"]) {
    atLocation(
      finding(findings, (entry) => entry.kind === "family" && entry.key === key, `${key} omitted`),
      content,
      `${key}:`,
    );
  }
  for (const key of ["uiBaseFontSize", "codeFontSize", "fontScale"]) {
    atLocation(
      finding(findings, (entry) => entry.kind === "metric" && entry.key === key, `${key} omitted`),
      content,
      `${key}:`,
    );
  }
});

test("numeric font-size helper returns do not claim to be font-family declarations", async () => {
  const findings = await source(
    "function fontSize() { return 14; }\nfunction codeFontSize() { return 12; }",
  );
  assert.ok(
    !findings.some((entry) => entry.kind === "family"),
    "Numeric font-size returns must not claim to be font families",
  );
});

test("lexical JS candidates are not mislabeled as literal font-family values", async () => {
  const content = `function choose(fontFamily: string): string { return fontFamily; }
const logMessage = "fontFamily: theme.fontFamily.ui";
const css = ".body { font-family: Arial; }";`;
  const findings = await source(content);
  for (const line of [1, 2]) {
    const candidates = findings.filter(
      (entry) => entry.line === line && /fontFamily/.test(entry.key),
    );
    assert.ok(candidates.length > 0, `Lexical candidate at line ${line} disappeared`);
    assert.ok(
      !candidates.some((entry) => entry.kind === "family" && entry.classification === "literal"),
      `Code at line ${line} was mislabeled as a literal font name`,
    );
    assert.ok(
      candidates.some((entry) => ["computed", "reference"].includes(entry.classification)),
      `Code at line ${line} needs lexical/computed or reference classification`,
    );
  }
  const css = finding(
    findings,
    (entry) => entry.line === 3 && entry.kind === "family" && entry.key === "font-family",
    "Canonical CSS font family omitted",
  );
  assert.equal(css.classification, "literal");
  assert.equal(css.value, "Arial");
  atLocation(css, content, "font-family:");
});

test("prefixed App CSS font variables and DOM setters retain their actual values", async () => {
  const content = `const css = \`:root { --openkals-ui-font: "Arial", sans-serif; --openkals-display-font: Georgia, serif; }\`;
document.documentElement.style.setProperty("--openkals-ui-font", uiFontFamily);
element.style.setProperty("--openkals-mono-font", "Courier New, monospace");
element.style.removeProperty("--openkals-ui-font");
element.style.getPropertyValue("--openkals-mono-font");`;
  const findings = await source(content);
  for (const key of ["--openkals-ui-font", "--openkals-display-font"]) {
    atLocation(
      finding(
        findings,
        (entry) =>
          entry.kind === "css-variable" &&
          entry.key === key &&
          entry.classification === "definition",
        `${key} definition omitted`,
      ),
      content,
      `${key}:`,
    );
  }
  finding(
    findings,
    (entry) =>
      entry.kind === "css-variable" &&
      entry.line === 2 &&
      entry.classification === "set" &&
      entry.key === "--openkals-ui-font" &&
      entry.value.includes("uiFontFamily"),
    "App UI variable setter lost its supplied value",
  );
  finding(
    findings,
    (entry) =>
      entry.kind === "css-variable" &&
      entry.line === 3 &&
      entry.classification === "set" &&
      entry.key === "--openkals-mono-font" &&
      entry.value.includes("Courier New"),
    "App Code variable setter lost its supplied literal",
  );
  for (const [line, action] of [
    [4, "remove"],
    [5, "reference"],
  ]) {
    finding(
      findings,
      (entry) =>
        entry.kind === "css-variable" && entry.line === line && entry.classification === action,
      `CSS variable ${action} action omitted`,
    );
  }
});

test("role calls, font-role spreads and explicit override marker actions are indexed", async () => {
  const content = `const heading = role(type.display, { fontSize: 28 });
const style = { ...fonts.pageTitle, ...type.ui };
node.setAttribute("data-pdisplay", "");
node.removeAttribute("data-pdisplay");
code.setAttribute("data-pmono", "");`;
  const findings = await source(content);
  for (const value of ["type.display", "fonts.pageTitle", "type.ui"]) {
    finding(
      findings,
      (entry) => entry.kind === "role-reference" && entry.value.includes(value),
      `${value} role reference omitted`,
    );
  }
  for (const [key, action] of [
    ["data-pdisplay", "set"],
    ["data-pdisplay", "remove"],
    ["data-pmono", "set"],
  ]) {
    finding(
      findings,
      (entry) =>
        entry.kind === "override-marker" &&
        entry.key.includes(key) &&
        entry.classification === action,
      `${key} ${action} omitted`,
    );
  }
});

test("embedded CSS uses raw offsets after long vendor prefixes and interpolation", async () => {
  const prefix = ".vendor{color:red}".repeat(90);
  const content = `const css = \`${prefix}
/* interpolation must stay unevaluated: \${getPrivateRuntimeFont()} */
.heading { font-family: \${theme.fontFamily.ui}; font-size: 28px; }
.body { font: italic 500 14px/1.55 "Arial", sans-serif; }
:root { --font-ui: "system-ui", sans-serif; --mono: "Courier New"; }
.code { font-family: var(--mono); }
\`;`;
  const findings = await source(content);
  const family = finding(
    findings,
    (entry) => entry.kind === "family" && entry.value.includes("theme.fontFamily.ui"),
    "Interpolated CSS family omitted",
  );
  atLocation(family, content, "font-family: ${theme");
  atLocation(
    finding(
      findings,
      (entry) => entry.kind === "metric" && entry.key === "font-size",
      "CSS size omitted",
    ),
    content,
    "font-size:",
  );
  atLocation(
    finding(
      findings,
      (entry) => entry.kind === "shorthand" && entry.value.includes("italic"),
      "Font shorthand omitted",
    ),
    content,
    "font: italic",
  );
  for (const key of ["--font-ui", "--mono"]) {
    atLocation(
      finding(
        findings,
        (entry) => entry.kind === "css-variable" && entry.key === key,
        `${key} omitted`,
      ),
      content,
      `${key}:`,
    );
  }
  assert.ok(findings.some((entry) => /var\(--mono\)/.test(entry.value)));
});

test("standalone CSS and HTML style attributes expose family and metric declarations", async () => {
  const css =
    "/* retained comment */\n.title { font-family: Georgia, serif; line-height: 1.25; letter-spacing: .02em; }";
  const cssFindings = await source(css, "src/style.css");
  atLocation(
    finding(cssFindings, (entry) => entry.kind === "family", "CSS family omitted"),
    css,
    "font-family:",
  );
  for (const key of ["line-height", "letter-spacing"]) {
    finding(cssFindings, (entry) => entry.kind === "metric" && entry.key === key, `${key} omitted`);
  }
  const html = '<div style="font-family: Arial; font-size: 14px">Visible text</div>';
  atLocation(
    finding(
      await source(html, "src/template.html"),
      (entry) => entry.kind === "family",
      "HTML inline CSS omitted",
    ),
    html,
    "font-family:",
  );
});

test("large values are explicitly bounded without losing findings or locations", async () => {
  const content = `const styles = { fontFamily: "${"Custom Font, ".repeat(80)}serif" };`;
  const findings = await source(content);
  const family = finding(findings, (entry) => entry.kind === "family", "Long font family omitted");
  assert.equal(family.truncated, true);
  atLocation(family, content, "fontFamily:");
});

test("source context distinguishes test, docs, examples and scanner tools", async () => {
  for (const [file, context, content] of [
    ["src/widget.test.tsx", "test", 'const x = { fontFamily: "Arial" };'],
    ["docs/design.md", "documentation", "```css\n.title { font-family: Arial; }\n```"],
    ["examples/widget.tsx", "example", 'const x = { fontFamily: "Arial" };'],
    ["scripts/font-audit/demo.mjs", "tool", 'const x = { fontFamily: "Arial" };'],
    ["src/widget.tsx", "source", 'const x = { fontFamily: "Arial" };'],
  ]) {
    const findings = await source(content, file);
    assert.ok(findings.length > 0, `${file} has no findings`);
    assert.ok(
      findings.every((entry) => entry.context === context),
      `${file} has wrong context`,
    );
  }
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "open-factory-font-scan-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const host = join(directory, "host");
  const plugin = join(directory, "plugin");
  await mkdir(host);
  await mkdir(plugin);
  return { directory, host, plugin };
}

async function put(root, file, content) {
  const path = join(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

test("multi-root filesystem scan inventories assets, hashes and exclusions without mutations", async (t) => {
  const { directory, host, plugin } = await fixture(t);
  const hostSource =
    'throw new Error("MUST NOT EXECUTE");\nimport font from "./fonts/Widget.woff2";\nconst x = { fontFamily: "Arial", fontSize: 14 };';
  const pluginSource = "const css = `.wiki { font-family: var(--font-ui); }`;";
  await put(host, "src/widget.tsx", hostSource);
  await put(host, "src/fonts/Widget.woff2", Buffer.from([0, 1, 2, 255]));
  await put(host, "node_modules/vendor/index.js", 'const x={fontFamily:"Excluded vendor"};');
  await put(host, "dist/output.js", 'const x={fontFamily:"Excluded generated"};');
  await put(host, "package-lock.json", '{"fontFamily":"Excluded lock"}');
  await put(host, "notes.bin", Buffer.from([0, 255]));
  await put(plugin, "src/wiki.ts", pluginSource);
  const outside = join(directory, "outside.ts");
  await writeFile(outside, 'const x={fontFamily:"Escaped secret"};');
  await symlink(outside, join(host, "escape.ts"));
  await symlink(plugin, join(host, "escape-directory"));
  const roots = [
    { name: "plugin", path: plugin },
    { name: "host", path: host },
  ];
  const before = new Map([
    [join(host, "src/widget.tsx"), hostSource],
    [join(plugin, "src/wiki.ts"), pluginSource],
  ]);
  const report = await scanFontRoots({ roots });
  assert.equal(report.schemaVersion, 1);
  assert.ok(Number.isFinite(Date.parse(report.generatedAt)));
  assert.deepEqual(report.errors, []);
  assert.equal(report.roots.length, 2);
  const hostRoot = report.roots.find((entry) => entry.name === "host");
  assert.equal(hostRoot.sourceFiles, 1);
  assert.equal(hostRoot.fontAssets, 1);
  for (const path of [
    "node_modules",
    "dist",
    "package-lock.json",
    "notes.bin",
    "escape.ts",
    "escape-directory",
  ]) {
    assert.ok(
      hostRoot.skipped.some((entry) => entry.path === path && typeof entry.reason === "string"),
      `${path} exclusion undisclosed`,
    );
  }
  const file = report.files.find(
    (entry) => entry.root === "host" && entry.path === "src/widget.tsx",
  );
  assert.equal(file.sha256, createHash("sha256").update(hostSource).digest("hex"));
  assert.equal(report.files.length, 2);
  finding(
    report.findings,
    (entry) => entry.kind === "asset-reference" && entry.value.includes("Widget.woff2"),
    "Font asset reference omitted",
  );
  finding(
    report.findings,
    (entry) => entry.kind === "asset" && entry.file === "src/fonts/Widget.woff2",
    "Font binary inventory omitted",
  );
  assert.ok(!report.findings.some((entry) => /Excluded|Escaped secret/.test(entry.value)));
  const second = await scanFontRoots({ roots: roots.toReversed() });
  assert.deepEqual(
    second.findings,
    report.findings,
    "Input root ordering must not affect findings",
  );
  assert.deepEqual(
    second.files,
    report.files,
    "Input root ordering must not affect file inventory",
  );
  assert.equal(
    new Set(
      report.findings.map((entry) =>
        [entry.root, entry.file, entry.line, entry.column, entry.kind, entry.key].join(":"),
      ),
    ).size,
    report.findings.length,
  );
  for (const [path, contents] of before) assert.equal(await readFile(path, "utf8"), contents);
  assert.deepEqual(
    await readFile(join(host, "src/fonts/Widget.woff2")),
    Buffer.from([0, 1, 2, 255]),
  );
});

test("missing roots are actionable errors while remaining roots are still scanned", async (t) => {
  const { directory, host } = await fixture(t);
  await put(host, "src/visible.ts", 'const x = { fontFamily: "Arial" };');
  const report = await scanFontRoots({
    roots: [
      { name: "missing", path: join(directory, "not-created") },
      { name: "host", path: host },
    ],
  });
  assert.ok(report.errors.some((entry) => entry.root === "missing" && entry.code && entry.message));
  assert.ok(report.findings.some((entry) => entry.root === "host" && entry.kind === "family"));
});

test("invalid UTF-8 and malformed code are disclosed without concealing valid findings", async (t) => {
  const { host } = await fixture(t);
  await put(host, "src/invalid-utf8.ts", Buffer.from([0xff, 0xfe, 0x00]));
  await put(host, "src/malformed.ts", 'const x = { fontFamily: "Visible partial Arial";');
  await put(host, "src/valid.ts", 'const x = { fontFamily: "Georgia" };');
  const report = await scanFontRoots({ roots: [{ name: "host", path: host }] });
  assert.ok(
    report.errors.some(
      (entry) => entry.file === "src/invalid-utf8.ts" && entry.code && entry.message,
    ),
  );
  assert.ok(
    report.errors.some(
      (entry) => entry.file === "src/malformed.ts" && entry.code === "parse-error",
    ),
  );
  assert.ok(!report.files.some((entry) => entry.path === "src/invalid-utf8.ts"));
  assert.ok(report.files.some((entry) => entry.path === "src/malformed.ts"));
  assert.ok(report.roots[0].skipped.some((entry) => entry.path === "src/invalid-utf8.ts"));
  finding(
    report.findings,
    (entry) => entry.kind === "family" && entry.value === "Georgia",
    "Valid source concealed by other file errors",
  );
});
