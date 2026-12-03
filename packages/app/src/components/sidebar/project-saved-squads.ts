export interface ProjectSavedSquad {
  serverId: string;
  workspaceId: string;
  templateId: string;
  name: string;
}

/** A template is listed only beneath the host-local project which owns it. */
export function parseProjectSavedSquads(
  output: unknown,
  serverId: string,
  projectId: string,
  workspaceId: string,
): ProjectSavedSquad[] {
  if (
    !output ||
    typeof output !== "object" ||
    !("ok" in output) ||
    output.ok !== true ||
    !("templates" in output) ||
    !Array.isArray(output.templates)
  )
    throw new Error("Squads unavailable");
  const result: ProjectSavedSquad[] = [];
  const seen = new Set<string>();
  for (const item of output.templates) {
    const template = item?.template;
    if (
      !template ||
      typeof template.id !== "string" ||
      !template.id ||
      typeof template.name !== "string" ||
      !template.name ||
      template.projectScope?.projectId !== projectId ||
      seen.has(template.id)
    )
      continue;
    seen.add(template.id);
    result.push({ serverId, workspaceId, templateId: template.id, name: template.name });
  }
  return result;
}
