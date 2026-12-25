import { execFileSync } from "node:child_process";

import { binaryFor } from "./detect.js";
import { readDefaultAgent } from "./prefs.js";

export interface ReadinessGap {
  id: "node" | "model";
  message: string;
  action: "install-node" | "install-agy" | "sign-in-agy" | "set-model";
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

export function agySignedIn(): boolean {
  const binary = binaryFor("agy");
  if (!binary) return false;
  try {
    const out = execFileSync(binary, ["models"], { encoding: "utf8", timeout: 8000 });
    return !out.toLowerCase().includes("sign in");
  } catch {
    return false;
  }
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
  const chosen = readDefaultAgent();
  if (chosen === "ollama" || chosen === "lmstudio") return null;
  if (agySignedIn()) return null;
  if (!agyPath()) {
    return {
      id: "model",
      message: "Antigravity is not installed yet.",
      action: "install-agy",
    };
  }
  return {
    id: "model",
    message: "Antigravity needs you to sign in.",
    action: "sign-in-agy",
  };
}

export function agyPath(): string | null {
  return binaryFor("agy");
}
