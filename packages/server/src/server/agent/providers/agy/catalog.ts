import type { AgentModelDefinition, AgentMode, AgentSelectOption } from "../../agent-sdk-types.js";

export const AGY_PROVIDER = "agy";

export const AGY_MODES: AgentMode[] = [
  {
    id: "plan",
    label: "Plan",
    description: "Analyze the workspace without applying edits",
  },
  {
    id: "accept-edits",
    label: "Accept edits",
    description: "Apply edits and run tools without asking",
  },
];

export const AGY_DEFAULT_MODE_ID = "accept-edits";

export const AGY_THINKING_OPTIONS: AgentSelectOption[] = [
  { id: "low", label: "Low", description: "Faster, less reasoning" },
  { id: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
  { id: "high", label: "High", description: "Deeper reasoning" },
];

export const AGY_DEFAULT_THINKING_OPTION_ID = "medium";

export function isAgyModeId(value: string): boolean {
  return AGY_MODES.some((mode) => mode.id === value);
}

export function isAgyThinkingOptionId(value: string): boolean {
  return AGY_THINKING_OPTIONS.some((option) => option.id === value);
}

export function parseAgyModelsOutput(stdout: string): AgentModelDefinition[] {
  const models: AgentModelDefinition[] = [];
  const seen = new Set<string>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    const tab = line.indexOf("\t");
    const [id, label] =
      tab >= 0 ? [line.slice(0, tab).trim(), line.slice(tab + 1).trim()] : splitIdAndLabel(line);
    if (id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    models.push({
      provider: AGY_PROVIDER,
      id,
      label: label.length > 0 ? label : id,
      isDefault: models.length === 0,
      thinkingOptions: AGY_THINKING_OPTIONS,
      defaultThinkingOptionId: AGY_DEFAULT_THINKING_OPTION_ID,
    });
  }

  return models;
}

function splitIdAndLabel(line: string): [string, string] {
  const match = /^(\S+)\s+(.*)$/.exec(line);
  if (!match) {
    return [line, ""];
  }
  return [match[1] ?? line, match[2] ?? ""];
}
