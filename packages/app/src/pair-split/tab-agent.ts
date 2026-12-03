import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { COWORKER_RUN_LABEL, COWORKER_WORKSPACE_PANEL_ID } from "@/utils/factory-owned-agent";

/** Coworker run tabs embed an agent; chooser and document tabs do not. */
export function workspaceTabAgentId(target: WorkspaceTabTarget): string | null {
  if (target.kind === "agent") return target.agentId;
  if (
    target.kind !== "plugin" ||
    target.pluginId !== "software-factory" ||
    target.panelId !== COWORKER_WORKSPACE_PANEL_ID ||
    target.context !== "workspace"
  )
    return null;
  const context = target.panelContext;
  if (!context || typeof context !== "object" || Array.isArray(context) || context.view !== "run")
    return null;
  return typeof context.agentId === "string" && context.agentId.length > 0 ? context.agentId : null;
}

export function coworkerTabName(target: WorkspaceTabTarget): string | null {
  if (target.kind !== "plugin" || !workspaceTabAgentId(target) || target.context !== "workspace")
    return null;
  const context = target.panelContext;
  if (!context || typeof context !== "object" || Array.isArray(context)) return null;
  const presentation = context.presentation;
  return presentation &&
    typeof presentation === "object" &&
    !Array.isArray(presentation) &&
    typeof presentation.title === "string"
    ? presentation.title
    : null;
}

export function tabAgentBelongsToWorkspace(
  target: WorkspaceTabTarget,
  agent:
    | {
        workspaceId?: string | null;
        labels?: Readonly<Record<string, string>> | null;
        archivedAt?: string | Date | null;
      }
    | undefined,
  workspaceId: string,
): boolean {
  if (!agent || agent.archivedAt || agent.workspaceId !== workspaceId) return false;
  if (target.kind === "agent") return true;
  if (target.kind !== "plugin" || target.context !== "workspace") return false;
  const context = target.panelContext;
  return Boolean(
    context &&
    typeof context === "object" &&
    !Array.isArray(context) &&
    typeof context.runId === "string" &&
    agent.labels?.[COWORKER_RUN_LABEL] === context.runId,
  );
}
