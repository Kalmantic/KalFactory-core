import type { ComposerAttachment } from "@/attachments/types";
import type { PluginResourceComposerAttachment } from "./model";

export const RESOURCE_PREVIEW_LIMIT = 65_536;

export interface ResourcePreviewOwner {
  serverId: string;
  client: object | null;
  agentId: string;
  workspaceId: string | null | undefined;
  cwd: string | undefined;
}

export interface ResourcePreview {
  owner: ResourcePreviewOwner;
  attachment: PluginResourceComposerAttachment;
}

export function visibleResourcePreview(
  preview: ResourcePreview | null,
  owner: ResourcePreviewOwner,
  attachments: readonly ComposerAttachment[],
): PluginResourceComposerAttachment | null {
  if (!preview || !owner.client) return null;
  const previous = preview.owner;
  if (
    previous.serverId !== owner.serverId ||
    previous.client !== owner.client ||
    previous.agentId !== owner.agentId ||
    previous.workspaceId !== owner.workspaceId ||
    previous.cwd !== owner.cwd
  )
    return null;
  // A changed or removed snapshot must not leave the old body visible.
  return attachments.includes(preview.attachment) ? preview.attachment : null;
}

export function resourcePreviewText(text: string): { text: string; truncated: boolean } {
  return {
    text: text.slice(0, RESOURCE_PREVIEW_LIMIT),
    truncated: text.length > RESOURCE_PREVIEW_LIMIT,
  };
}
