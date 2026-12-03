/**
 * A provider config failure the user can act on.
 * A stack or a long dump stays out of the sentence; the fallback is the known reason.
 */
export function safeProviderFailureReason(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.trim();
  if (message.length === 0 || message.length > 160 || message.includes("\n")) return fallback;
  if (message.startsWith("Error:") || message.includes("    at ")) return fallback;
  return message;
}

export function providerFailureBody(input: {
  reason: string;
  unchanged: string;
  tryAgain: string;
}): string {
  return `${input.reason} ${input.unchanged} ${input.tryAgain}`;
}
