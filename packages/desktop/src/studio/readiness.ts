import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface ReadinessGap {
  id: "node" | "model";
  message: string;
  action: "install-node" | "install-agy" | "sign-in-agy" | "set-model";
}

function agyBinary(): string | null {
  const local = path.join(homedir(), ".local", "bin", "agy");
  if (existsSync(local)) return local;
  try {
    const found = execFileSync("which", ["agy"], { encoding: "utf8" }).trim();
    return found.length > 0 ? found : null;
  } catch {
    return null;
  }
}

function nodeReady(): boolean {
  try {
    const version = execFileSync("node", ["-v"], { encoding: "utf8" }).trim();
    const major = Number(version.replace(/^v/, "").split(".")[0]);
    return Number.isFinite(major) && major >= 20;
  } catch {
    return false;
  }
}

function modelAddress(): string | null {
  const value = process.env.OPENAI_BASE_URL?.trim();
  return value && value.length > 0 ? value : null;
}

/** One missing piece, in the order a first run should fix it. */
export function readinessGap(): ReadinessGap | null {
  if (!nodeReady()) {
    return {
      id: "node",
      message: "KalFactory R Edition needs Node 20 or newer to run the app.",
      action: "install-node",
    };
  }
  if (modelAddress()) return null;
  const agy = agyBinary();
  if (!agy) {
    return {
      id: "model",
      message:
        "KalFactory R Edition needs a model. Install Antigravity, or add an OpenAI-compatible address.",
      action: "install-agy",
    };
  }
  return {
    id: "model",
    message:
      "Antigravity is installed and still needs a sign-in. Or add an OpenAI-compatible address.",
    action: "sign-in-agy",
  };
}

export function agyPath(): string | null {
  return agyBinary();
}
