#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");
const install = process.argv.includes("--install");

function flag(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} needs a value`);
  }
  return value;
}

function commandExists(name) {
  const result = spawnSync("bash", ["-lc", `command -v ${name}`], { stdio: "ignore" });
  return result.status === 0;
}

function nodeIsNewEnough() {
  const [major, minor] = process.versions.node.split(".").map((part) => Number(part));
  return major > 22 || (major === 22 && minor >= 20);
}

function detectProject(start) {
  let current = path.resolve(start);
  const rootPath = path.parse(current).root;
  while (current !== rootPath) {
    if (existsSync(path.join(current, ".git"))) return current;
    current = path.dirname(current);
  }
  return null;
}

function readConfig(file) {
  if (!existsSync(file)) return { version: 1 };
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return parsed;
}

function section(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function mergeConfig(current, openModels) {
  const agents = section(current.agents);
  const providers = section(agents.providers);
  const features = section(current.features);
  const daemon = section(current.daemon);
  const browserTools = section(daemon.browserTools);
  const dictation = section(features.dictation);
  const voiceMode = section(features.voiceMode);
  return {
    ...current,
    version: 1,
    daemon: {
      ...daemon,
      browserTools: { ...browserTools, enabled: browserTools.enabled ?? true },
    },
    agents: {
      ...agents,
      providers: {
        ...providers,
        agy: { enabled: true, ...section(providers.agy) },
        "open-models": openModels,
      },
    },
    features: {
      ...features,
      dictation: {
        ...dictation,
        enabled: dictation.enabled ?? true,
        stt: { provider: "local", ...section(dictation.stt) },
      },
      voiceMode: {
        ...voiceMode,
        enabled: voiceMode.enabled ?? true,
        stt: { provider: "local", ...section(voiceMode.stt) },
        tts: { provider: "local", ...section(voiceMode.tts) },
        turnDetection: { provider: "local", ...section(voiceMode.turnDetection) },
      },
    },
  };
}

const issues = [];
if (!nodeIsNewEnough()) {
  issues.push(
    `Node ${process.versions.node} is older than 22.20.0. Install the version in .tool-versions. Newer 22.x is fine.`,
  );
}
if (!commandExists("git")) issues.push("git is not on PATH.");
if (!existsSync(path.join(root, "node_modules"))) {
  issues.push("Dependencies are not installed. Run npm run setup -- --install.");
}
const agy = commandExists("agy");
const claude = commandExists("claude");
if (!agy) {
  issues.push(
    "agy (Google Antigravity CLI) is not on PATH. Install it, then run agy login. Claude is optional.",
  );
}
if (!claude) {
  issues.push(
    "claude is not installed. That is fine. KalFactory does not require an Anthropic key.",
  );
}
const plugins = path.resolve(root, "..", "KalFactory-plugins");
if (!existsSync(plugins)) {
  issues.push(
    "Factory mode needs the sibling checkout KalFactory-plugins next to this repo. Core chat, voice, and terminal tasks work without it.",
  );
}
const project = detectProject(root);

const baseUrl = flag("--base-url");
const model = flag("--model") ?? "llama3.1";
const apiKey = flag("--api-key") ?? "ollama";
const home = process.env.OPENKALS_HOME ?? path.join(root, ".dev", "openkals-home");

console.log("KalFactory setup");
console.log(`Node ${process.versions.node}`);
console.log(`agy: ${agy ? "found" : "missing"}`);
console.log(`claude: ${claude ? "found (optional)" : "not installed (optional)"}`);
console.log(`project: ${project ?? "no git root detected"}`);
console.log(`home: ${home}`);
if (issues.length > 0) {
  console.log("");
  console.log("First-run notes:");
  for (const issue of issues) console.log(`- ${issue}`);
}

if (!nodeIsNewEnough()) process.exit(1);
if (checkOnly) process.exit(0);

if (install) {
  execFileSync("npm", ["ci"], { cwd: root, stdio: "inherit" });
  execFileSync("npm", ["run", "build:server"], { cwd: root, stdio: "inherit" });
  execFileSync("npm", ["run", "build:app-deps"], { cwd: root, stdio: "inherit" });
}

function openModelsConfig(current) {
  const providers = section(section(current.agents).providers);
  const existing = providers["open-models"];
  const saved = section(existing);
  const hasSaved = existing && typeof existing === "object" && !Array.isArray(existing);
  if (!baseUrl) {
    return hasSaved ? existing : { enabled: false, label: "Open models" };
  }
  return {
    ...saved,
    enabled: true,
    label: saved.label ?? "Open models",
    env: {
      ...section(saved.env),
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: apiKey,
      OPENAI_MODEL: model,
    },
  };
}
mkdirSync(home, { recursive: true });
const configPath = path.join(home, "config.json");
const current = readConfig(configPath);
const next = mergeConfig(current, openModelsConfig(current));
writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`);
console.log("");
console.log(`Wrote ${configPath}`);
console.log(
  "Default provider: Antigravity (agy), when the agy command is installed and signed in.",
);
if (baseUrl) {
  console.log(`Open models: ${baseUrl} model ${model}`);
} else {
  console.log(
    "Open models are off. Pass --base-url http://127.0.0.1:11434/v1 to use Ollama or another OpenAI-compatible endpoint.",
  );
}
console.log("Voice is on and uses the local speech models. The first use downloads them.");
console.log("Browser tools are on. A new browser tab opens blank.");
console.log("");
console.log("Next:");
console.log("  npm run dev");
console.log("  npm run dev:app");
console.log('Then press Ctrl+D or Cmd+D, say "run the tests", and press Enter twice.');
console.log("The second Enter runs the previewed command in a terminal tab.");
