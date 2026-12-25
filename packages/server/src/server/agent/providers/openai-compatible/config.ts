export interface OpenModelsConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface OpenModelsModel {
  id: string;
  label: string;
}

function trimTrailingSlash(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/** Open models are configured, not discovered from a binary. No base URL means off. */
export function resolveOpenModelsConfig(
  runtimeEnv: Record<string, string> | undefined,
  processEnv: NodeJS.ProcessEnv,
): OpenModelsConfig | null {
  const baseUrl = trimTrailingSlash(
    firstNonEmpty([runtimeEnv?.OPENAI_BASE_URL, processEnv.OPENAI_BASE_URL]),
  );
  if (!baseUrl) return null;
  return {
    baseUrl,
    apiKey: firstNonEmpty([runtimeEnv?.OPENAI_API_KEY, processEnv.OPENAI_API_KEY, "ollama"]),
    model: firstNonEmpty([runtimeEnv?.OPENAI_MODEL, processEnv.OPENAI_MODEL, "llama3.1"]),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function modelsFromOpenAiList(body: string, fallbackModel: string): OpenModelsModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [{ id: fallbackModel, label: fallbackModel }];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
    return [{ id: fallbackModel, label: fallbackModel }];
  }
  const models: OpenModelsModel[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.data) {
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    const id = entry.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: id });
  }
  if (models.length === 0) {
    return [{ id: fallbackModel, label: fallbackModel }];
  }
  return models;
}

export function readChatCompletionText(body: string): string {
  const trimmed = body.trim();
  if (!trimmed.includes("data:")) {
    return readJsonMessage(trimmed);
  }
  let text = "";
  for (const line of trimmed.split(/\r?\n/)) {
    const data = line.trim();
    if (!data.startsWith("data:")) continue;
    const payload = data.slice(5).trim();
    if (payload === "[DONE]") continue;
    text += readDelta(payload);
  }
  return text;
}

function readJsonMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed) || !Array.isArray(parsed.choices)) return "";
    const choice = parsed.choices[0];
    if (!isRecord(choice) || !isRecord(choice.message)) return "";
    return typeof choice.message.content === "string" ? choice.message.content : "";
  } catch {
    return "";
  }
}

function readDelta(payload: string): string {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!isRecord(parsed) || !Array.isArray(parsed.choices)) return "";
    const choice = parsed.choices[0];
    if (!isRecord(choice) || !isRecord(choice.delta)) return "";
    return typeof choice.delta.content === "string" ? choice.delta.content : "";
  } catch {
    return "";
  }
}
