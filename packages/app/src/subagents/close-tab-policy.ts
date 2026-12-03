import { isFactoryOwnedAgent } from "@/utils/factory-owned-agent";

export type CloseAgentTabPolicy = { kind: "archive-on-close" } | { kind: "layout-only" };

export function resolveCloseAgentTabPolicy(
  agent:
    | {
        parentAgentId?: string | null;
        labels?: Readonly<Record<string, string>> | null;
        cwd?: string | null;
      }
    | null
    | undefined,
): CloseAgentTabPolicy {
  if (agent?.parentAgentId || isFactoryOwnedAgent(agent)) {
    return { kind: "layout-only" };
  }

  return { kind: "archive-on-close" };
}
