import { askModel } from "./desktop.js";

async function ollamaReady(): Promise<boolean> {
  try {
    const response = await fetch("http://127.0.0.1:11434/api/tags", {
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function firstOllamaModel(): Promise<string | null> {
  try {
    const response = await fetch("http://127.0.0.1:11434/api/tags", {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("models" in body) || !Array.isArray(body.models)) {
      return null;
    }
    const first = body.models[0];
    if (
      !first ||
      typeof first !== "object" ||
      !("name" in first) ||
      typeof first.name !== "string"
    ) {
      return null;
    }
    return first.name;
  } catch {
    return null;
  }
}

async function askCapped(prompt: string, base: string, model: string): Promise<string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const key = process.env.OPENAI_API_KEY?.trim();
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      max_tokens: 400,
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error("The model address did not answer. Check it, then try again.");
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
  return message.content.trim();
}

/** AGY first, through KalFactory's askModel. OpenAI-compatible or Ollama next. */
export async function askFactoryModel(prompt: string): Promise<{ text: string; provider: string }> {
  const previous = process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_BASE_URL;
  try {
    const text = await askModel(prompt);
    return { text, provider: "Antigravity" };
  } catch {
    // Antigravity did not answer. Fall through to an open model.
  } finally {
    if (previous) process.env.OPENAI_BASE_URL = previous;
  }
  if (previous) {
    const text = await askCapped(
      prompt,
      previous,
      process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
    );
    return { text, provider: "OpenAI-compatible" };
  }
  if (await ollamaReady()) {
    const model = process.env.OPENAI_MODEL?.trim() || (await firstOllamaModel()) || "qwen-local";
    try {
      const text = await askCapped(prompt, "http://127.0.0.1:11434/v1", model);
      return { text, provider: "Ollama" };
    } catch {
      // One slow local answer should not fail the whole run.
      const text = await askCapped(prompt, "http://127.0.0.1:11434/v1", model);
      return { text, provider: "Ollama" };
    }
  }
  throw new Error(
    "No model answered. Sign in to Antigravity, or set the model address, then try again.",
  );
}

export function calmError(error: unknown): string {
  const raw = error instanceof Error ? error.message : "That step stopped.";
  if (/stack|exception|ECONN|ENOENT|timeout|aborted/i.test(raw)) {
    return "The factory hit a snag. You can try again with another public page.";
  }
  return raw.length > 180
    ? "The factory hit a snag. You can try again with another public page."
    : raw;
}
