import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface FoundAgent {
  id: string;
  name: string;
  kind: "cli" | "server" | "app";
  version: string | null;
  ready: boolean;
  detail: string;
}

export interface Detection {
  agents: FoundAgent[];
  recommendedId: string | null;
  sentence: string;
}

const CLIS: { id: string; name: string; command: string }[] = [
  { id: "agy", name: "Antigravity", command: "agy" },
  { id: "gemini", name: "Gemini", command: "gemini" },
  { id: "codex", name: "Codex", command: "codex" },
  { id: "cursor-agent", name: "Cursor", command: "cursor-agent" },
  { id: "opencode", name: "OpenCode", command: "opencode" },
  { id: "aider", name: "Aider", command: "aider" },
  { id: "goose", name: "Goose", command: "goose" },
  { id: "qwen", name: "Qwen", command: "qwen" },
  { id: "claude", name: "Claude", command: "claude" },
];

const APPS = ["Antigravity", "Cursor", "Ollama", "LM Studio"];

let loginPath: string | null = null;

/** Electron often starts with a short PATH. Ask the login shell for the real one. */
export function loginShellPath(): string {
  if (loginPath) return loginPath;
  const shell = process.env.SHELL || "/bin/zsh";
  try {
    const printed = execFileSync(shell, ["-lc", 'printf %s "$PATH"'], {
      encoding: "utf8",
      timeout: 4000,
    }).trim();
    loginPath = printed.length > 0 ? printed : (process.env.PATH ?? "");
  } catch {
    loginPath = process.env.PATH ?? "";
  }
  return loginPath;
}

function which(command: string): string | null {
  const local = path.join(homedir(), ".local", "bin", command);
  if (existsSync(local)) return local;
  const pathValue = loginShellPath();
  for (const dir of pathValue.split(path.delimiter)) {
    const candidate = path.join(dir, command);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function versionOf(binary: string): string | null {
  try {
    const out = execFileSync(binary, ["--version"], {
      encoding: "utf8",
      timeout: 4000,
      env: { ...process.env, PATH: loginShellPath() },
    }).trim();
    return out.split("\n")[0]?.slice(0, 80) ?? null;
  } catch {
    return null;
  }
}

function agyReady(binary: string): boolean {
  try {
    const out = execFileSync(binary, ["models"], {
      encoding: "utf8",
      timeout: 8000,
      env: { ...process.env, PATH: loginShellPath() },
    });
    return !out.toLowerCase().includes("sign in");
  } catch {
    return false;
  }
}

function fileReady(relative: string): boolean {
  return existsSync(path.join(homedir(), relative));
}

function cliReady(id: string, binary: string): boolean {
  if (id === "agy") return agyReady(binary);
  if (id === "gemini") {
    return Boolean(process.env.GEMINI_API_KEY) || fileReady(".gemini/oauth_creds.json");
  }
  if (id === "codex") return fileReady(".codex/auth.json") || Boolean(process.env.OPENAI_API_KEY);
  if (id === "cursor-agent") return fileReady(".cursor") || Boolean(process.env.CURSOR_API_KEY);
  if (id === "opencode") return fileReady(".local/share/opencode") || fileReady(".config/opencode");
  if (id === "aider") return Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
  if (id === "goose") return fileReady(".config/goose");
  if (id === "qwen") return Boolean(process.env.DASHSCOPE_API_KEY) || fileReady(".qwen");
  if (id === "claude") return fileReady(".claude") || Boolean(process.env.ANTHROPIC_API_KEY);
  return false;
}

async function serverReady(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(800) });
    return response.ok;
  } catch {
    return false;
  }
}

function sentenceFor(agents: FoundAgent[], recommendedId: string | null): string {
  const picked = agents.find((agent) => agent.id === recommendedId);
  if (!picked) return "No signed-in agent or local model is ready yet.";
  if (picked.kind === "server") return `We'll use ${picked.name}. Change`;
  return `We'll use ${picked.name} (signed in). Change`;
}

/** Prefer Antigravity when it is signed in. Claude is never the default. */
export function recommend(agents: FoundAgent[]): string | null {
  const agy = agents.find((agent) => agent.id === "agy" && agent.ready);
  if (agy) return agy.id;
  const other = agents.find(
    (agent) => agent.kind === "cli" && agent.ready && agent.id !== "claude" && agent.id !== "agy",
  );
  if (other) return other.id;
  const server = agents.find((agent) => agent.kind === "server" && agent.ready);
  return server?.id ?? null;
}

export async function detectSetup(): Promise<Detection> {
  const agents: FoundAgent[] = [];
  for (const cli of CLIS) {
    const binary = which(cli.command);
    if (!binary) continue;
    const ready = cliReady(cli.id, binary);
    agents.push({
      id: cli.id,
      name: cli.name,
      kind: "cli",
      version: versionOf(binary),
      ready,
      detail: ready ? "signed in" : "installed, needs sign-in or a key",
    });
  }
  if (await serverReady("http://127.0.0.1:11434/api/tags")) {
    agents.push({
      id: "ollama",
      name: "Ollama",
      kind: "server",
      version: null,
      ready: true,
      detail: "running on this machine",
    });
  }
  if (await serverReady("http://127.0.0.1:1234/v1/models")) {
    agents.push({
      id: "lmstudio",
      name: "LM Studio",
      kind: "server",
      version: null,
      ready: true,
      detail: "running on this machine",
    });
  }
  if (process.platform === "darwin") {
    for (const name of APPS) {
      if (!existsSync(`/Applications/${name}.app`)) continue;
      agents.push({
        id: `app-${name.toLowerCase().replace(/\s+/g, "-")}`,
        name,
        kind: "app",
        version: null,
        ready: false,
        detail: "app installed",
      });
    }
  }
  const recommendedId = recommend(agents);
  return { agents, recommendedId, sentence: sentenceFor(agents, recommendedId) };
}

export function binaryFor(id: string): string | null {
  const cli = CLIS.find((item) => item.id === id);
  return cli ? which(cli.command) : null;
}
