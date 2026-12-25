import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { agyPath } from "./readiness.js";
import { noteModelMs } from "./bottleneck.js";
import { readDefaultAgent } from "./prefs.js";

const execFileAsync = promisify(execFile);

function stripFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:tsx|ts|jsx|js)?\n([\s\S]*?)\n```$/);
  return fenced?.[1]?.trim() ?? trimmed;
}

function firstNamed(list: unknown, key: "name" | "id"): string | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const first = list[0];
  if (!first || typeof first !== "object" || !(key in first)) return null;
  const value = first[key];
  return typeof value === "string" ? value : null;
}

/** Ollama rejects the hosted default name. Use the model that is actually pulled. */
async function localModelName(): Promise<string | null> {
  const named = process.env.OPENAI_MODEL?.trim();
  if (named) return named;
  const base = process.env.OPENAI_BASE_URL?.trim() ?? "";
  if (!base.includes("11434") && !base.includes("1234")) return null;
  const tags = base.includes("11434")
    ? "http://127.0.0.1:11434/api/tags"
    : "http://127.0.0.1:1234/v1/models";
  try {
    const response = await fetch(tags);
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") return null;
    if ("models" in body) return firstNamed(body.models, "name");
    if ("data" in body) return firstNamed(body.data, "id");
    return null;
  } catch {
    return null;
  }
}

async function askOpenAi(prompt: string): Promise<string | null> {
  const base = process.env.OPENAI_BASE_URL?.trim();
  if (!base) return null;
  const model = (await localModelName()) || "gpt-4o-mini";
  const headers: Record<string, string> = { "content-type": "application/json" };
  const key = process.env.OPENAI_API_KEY?.trim();
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!response.ok) {
    throw new Error("The model address did not answer. Check it, then try again.");
  }
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || !("choices" in body) || !Array.isArray(body.choices)) {
    throw new Error("The model address returned an answer this app could not read.");
  }
  const first = body.choices[0];
  if (!first || typeof first !== "object" || !("message" in first)) {
    throw new Error("The model address returned an empty answer.");
  }
  const message = first.message;
  if (!message || typeof message !== "object" || !("content" in message)) {
    throw new Error("The model address returned an empty answer.");
  }
  if (typeof message.content !== "string" || message.content.trim().length === 0) {
    throw new Error("The model address returned an empty answer.");
  }
  return stripFence(message.content);
}

async function askAgy(prompt: string): Promise<string | null> {
  const binary = agyPath();
  if (!binary) return null;
  try {
    const result = await execFileAsync(
      binary,
      ["--print", prompt, "--print-timeout", "90s", "--dangerously-skip-permissions"],
      { timeout: 100_000, maxBuffer: 2_000_000 },
    );
    const text = result.stdout.trim();
    if (text.includes("Authentication required")) return null;
    return text.length > 0 ? stripFence(text) : null;
  } catch {
    return null;
  }
}

function applyLocalServer(id: string | null): void {
  if (id === "ollama") process.env.OPENAI_BASE_URL = "http://127.0.0.1:11434/v1";
  if (id === "lmstudio") process.env.OPENAI_BASE_URL = "http://127.0.0.1:1234/v1";
}

/** The chosen default first. Antigravity, then a local OpenAI-compatible server. */
export async function askModel(prompt: string): Promise<string> {
  const started = Date.now();
  applyLocalServer(readDefaultAgent());
  const preferServer = readDefaultAgent() === "ollama" || readDefaultAgent() === "lmstudio";
  if (preferServer) {
    const fromOpenAi = await askOpenAi(prompt);
    noteModelMs(Date.now() - started);
    if (fromOpenAi) return fromOpenAi;
  }
  const fromAgy = await askAgy(prompt);
  if (fromAgy) {
    noteModelMs(Date.now() - started);
    return fromAgy;
  }
  const fromOpenAi = await askOpenAi(prompt);
  noteModelMs(Date.now() - started);
  if (fromOpenAi) return fromOpenAi;
  throw new Error(
    "No model answered. Sign in to Antigravity, or set the model address, then try again.",
  );
}
