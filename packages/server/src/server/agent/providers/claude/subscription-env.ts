import type { ProcessEnvRecord } from "../../../openkals-env.js";

const CLAUDE_CONSOLE_ENV_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;

/** Drop inherited console keys so Claude Code uses claude.ai Max/Pro unless Settings set them. */
export function claudeConsoleKeyStripOverlay(runtimeSettings?: {
  env?: ProcessEnvRecord;
}): ProcessEnvRecord {
  const overlay: ProcessEnvRecord = {};
  for (const key of CLAUDE_CONSOLE_ENV_KEYS) {
    if (runtimeSettings?.env?.[key] === undefined) {
      overlay[key] = undefined;
    }
  }
  return overlay;
}

export function withClaudeConsoleKeyStrip(
  runtimeSettings: { env?: ProcessEnvRecord } | undefined,
  overlays: Array<ProcessEnvRecord | undefined> = [],
): Array<ProcessEnvRecord | undefined> {
  return [...overlays, claudeConsoleKeyStripOverlay(runtimeSettings)];
}

export function annotateClaudeAuthDiagnostic(auth: string): string {
  const usesConsoleKey = /apikeysource["'\s:=]+anthropic_api_key/i.test(auth);
  if (!usesConsoleKey) {
    return auth;
  }
  return `${auth}\nNote: ANTHROPIC_API_KEY is billing the API console. Leave it unset unless Settings → Providers → Claude env set it, so Max/Pro is used.`;
}
