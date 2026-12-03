import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scanFontRoots } from "./font-audit/scan.mjs";

const help = `Static font inventory for host and plugin source (no source execution).

Usage: npm run audit:fonts -- [options]
  --root NAME=PATH   Repeat for host and each plugin; defaults to this repository
  --query TEXT       Literal, case-insensitive search of findings and source paths
  --kind KIND        Filter by finding kind
  --source-only      Hide test, documentation, example and tool findings
  --format text|json Output selected findings (default: text)
  --limit N          Limit text output only (default: 100); JSON is never limited
  --out PATH         Save the FULL inventory as JSON; never overwrite an existing file
  --help             Show this help

Queries filter the completed inventory, not the files scanned. Results are static
declarations/references and lexical candidates (including strings/comments),
not resolved styles or proof of the rendered font.
The inventory discloses excluded directories, unsupported files and read errors.
No scanned module is imported or evaluated; font binaries are inventoried only.
`;

function parseArgs(args) {
  const options = { roots: [], query: "", kind: "", sourceOnly: false, format: "text", limit: 100 };
  const names = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help") return { help: true };
    if (arg === "--source-only") {
      options.sourceOnly = true;
      continue;
    }
    if (!["--root", "--query", "--kind", "--format", "--limit", "--out"].includes(arg)) {
      throw new Error(`Unknown option: ${arg}`);
    }
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    if (arg === "--root") {
      const separator = value.indexOf("=");
      const name = value.slice(0, separator);
      if (separator < 1 || !/^[\w.-]+$/.test(name) || !value.slice(separator + 1)) {
        throw new Error("--root must be NAME=PATH with a simple, unique name");
      }
      if (names.has(name)) throw new Error(`Duplicate root name: ${name}`);
      names.add(name);
      options.roots.push({ name, path: resolve(value.slice(separator + 1)) });
    } else if (arg === "--limit") {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        throw new Error("--limit must be a positive integer");
      }
      options.limit = Number(value);
    } else if (arg === "--out") options.out = resolve(value);
    else options[arg.slice(2)] = value;
  }
  if (!["text", "json"].includes(options.format)) throw new Error("--format must be text or json");
  if (!options.roots.length) {
    options.roots.push({ name: "main", path: fileURLToPath(new URL("../", import.meta.url)) });
  }
  return options;
}

function selectFindings(report, options) {
  const query = options.query.toLowerCase();
  return report.findings.filter((finding) => {
    if (options.sourceOnly && finding.context !== "source") return false;
    if (options.kind && finding.kind !== options.kind) return false;
    return (
      !query ||
      [finding.root, finding.file, finding.key, finding.value, finding.snippet]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query)
    );
  });
}

function textReport(report, findings, options) {
  const lines = [
    "Static font inventory — declarations, references and lexical candidates; not rendered styles.",
  ];
  for (const root of report.roots) {
    lines.push(
      `${root.name}: ${root.path} (${root.sourceFiles} source files, ${root.fontAssets} font assets, ${root.skipped.length} skipped entries)`,
    );
  }
  lines.push(`Full inventory: ${report.findings.length} findings; ${report.errors.length} errors.`);
  if (report.exclusions) lines.push(`Exclusions: ${JSON.stringify(report.exclusions)}`);
  if (report.limitations) lines.push(`Limitations: ${JSON.stringify(report.limitations)}`);
  const counts = {};
  for (const finding of findings) counts[finding.kind] = (counts[finding.kind] ?? 0) + 1;
  lines.push(`Selected: ${findings.length} findings. By kind: ${JSON.stringify(counts)}`);
  lines.push(`Showing ${Math.min(findings.length, options.limit)} of ${findings.length}:`);
  for (const finding of findings.slice(0, options.limit)) {
    const root = report.roots.find((entry) => entry.name === finding.root);
    const location = `${root ? resolve(root.path, finding.file) : finding.file}:${finding.line}:${finding.column}`;
    const value = String(finding.value ?? "").replace(/\s+/g, " ");
    lines.push(
      `${location} [${finding.kind}/${finding.context}/${finding.classification}${finding.evidence ? `/${finding.evidence}` : ""}] ${finding.key}: ${value}`,
    );
  }
  for (const error of report.errors)
    lines.push(`ERROR ${error.root}/${error.file ?? ""}: ${error.code} ${error.message}`);
  if (options.out) lines.push(`Full inventory saved to ${options.out}`);
  return `${lines.join("\n")}\n`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(help);
    return;
  }
  const report = await scanFontRoots({ roots: options.roots });
  const findings = selectFindings(report, options);
  if (options.out)
    await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  if (options.format === "json") {
    process.stdout.write(
      `${JSON.stringify(
        {
          ...report,
          selection: {
            query: options.query,
            kind: options.kind,
            sourceOnly: options.sourceOnly,
            totalFindings: report.findings.length,
          },
          findings,
        },
        null,
        2,
      )}\n`,
    );
  } else process.stdout.write(textReport(report, findings, options));
  if (report.errors.length) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`Font audit failed: ${error.message}\n`);
  process.exitCode = 1;
});
