import type { ProviderAuthStatus } from "@openkals/protocol/agent-types";
import { isAbsolute } from "node:path";
import { execCommand } from "../../../../utils/spawn.js";
import {
  createProviderEnvSpec,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
} from "../../provider-launch-config.js";
import { withClaudeConsoleKeyStrip } from "./subscription-env.js";

export const CLAUDE_AUTH_TIMEOUT_MS = 1_500;

/** Only consume the reported authentication state; never retain the response. */
export function parseClaudeAuthStatus(output: string): ProviderAuthStatus {
  try {
    const value: unknown = JSON.parse(output);
    if (!value || typeof value !== "object" || Array.isArray(value)) return "unknown";
    const result = value as Record<string, unknown>;
    if (
      result.loggedIn === true &&
      typeof result.authMethod === "string" &&
      ["claude.ai", "oauth_token", "api_key", "api_key_helper", "third_party"].includes(
        result.authMethod,
      )
    )
      return "authenticated";
    // Global auth status cannot rule out a workspace or managed key helper.
    // A negative result is therefore insufficient to exclude this provider.
  } catch {
    // Older or custom CLIs can emit text instead of the documented JSON.
  }
  return "unknown";
}

export async function probeClaudeAuthStatus(input: {
  runtimeSettings?: ProviderRuntimeSettings;
  signal?: AbortSignal;
  cwd?: string;
  run?: typeof execCommand;
}): Promise<ProviderAuthStatus> {
  // A custom launch command may not implement Claude's status contract.
  if (input.runtimeSettings?.command) return "unknown";
  if (input.cwd !== undefined && (!isAbsolute(input.cwd) || input.cwd.includes("\0")))
    return "unknown";
  try {
    const launch = await resolveProviderLaunch({ defaultBinary: "claude" });
    const run = input.run ?? execCommand;
    const { stdout } = await run(launch.command, [...launch.args, "auth", "status"], {
      ...createProviderEnvSpec({
        runtimeSettings: input.runtimeSettings,
        overlays: withClaudeConsoleKeyStrip(input.runtimeSettings),
      }),
      timeout: CLAUDE_AUTH_TIMEOUT_MS,
      signal: input.signal,
      cwd: input.cwd,
      maxBuffer: 8_192,
    });
    return parseClaudeAuthStatus(stdout);
  } catch {
    return "unknown";
  }
}
