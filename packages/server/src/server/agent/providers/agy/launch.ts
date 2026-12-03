import { AGY_DEFAULT_MODE_ID, isAgyModeId, isAgyThinkingOptionId } from "./catalog.js";

export interface BuildAgyPrintArgsInput {
  launchArgs: readonly string[];
  prompt: string;
  modeId?: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  conversationId?: string | null;
}

export function resolveAgyModeId(modeId: string | null | undefined): string {
  if (modeId && isAgyModeId(modeId)) {
    return modeId;
  }
  return AGY_DEFAULT_MODE_ID;
}

export function buildAgyPrintArgs(input: BuildAgyPrintArgsInput): string[] {
  const args = [...input.launchArgs];
  args.push("--output-format", "stream-json");
  args.push("--mode", resolveAgyModeId(input.modeId));
  args.push("--dangerously-skip-permissions");
  args.push("--agent", "default");
  args.push("--print-timeout", "30m");
  if (input.model) {
    args.push("--model", input.model);
  }
  if (input.thinkingOptionId && isAgyThinkingOptionId(input.thinkingOptionId)) {
    args.push("--effort", input.thinkingOptionId);
  }
  if (input.conversationId) {
    args.push("--conversation", input.conversationId);
  }
  args.push(`--print=${input.prompt}`);
  return args;
}
