export type PrimaryActionKind = "send" | "active" | "none";
export type PrimaryActionTone = "accent" | "neutral";

export function resolvePrimaryActionTone(tone: PrimaryActionTone | undefined): PrimaryActionTone {
  return tone ?? "accent";
}

export function shouldUseAccentPrimaryAction(input: {
  ready: boolean;
  tone: PrimaryActionTone | undefined;
}): boolean {
  return input.ready && resolvePrimaryActionTone(input.tone) === "accent";
}

export function resolvePrimaryActionKind(input: {
  hasSendableContent: boolean;
  allowEmptySubmit: boolean;
  isAgentRunning: boolean;
  isSubmitLoading: boolean;
  interruptWhenEmpty: boolean;
}): PrimaryActionKind {
  if (input.hasSendableContent || input.allowEmptySubmit) {
    return "send";
  }
  if (input.isAgentRunning && input.interruptWhenEmpty) {
    return "active";
  }
  if (input.isSubmitLoading || !input.interruptWhenEmpty) {
    return "send";
  }
  return "none";
}
