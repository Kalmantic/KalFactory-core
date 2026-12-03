import type { DraftInput } from "@/stores/draft-store";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import type { PendingWorkspaceDraftSubmission } from "@/stores/workspace-draft-submission-store";
import { buildProjectContextDraft, type ProjectContextDraftKind } from "./project-context-draft";

export interface OpenProjectContextDraftInput {
  kind: ProjectContextDraftKind;
  serverId: string;
  workspaceId: string;
}

export interface OpenProjectContextDraftDependencies {
  generateDraftId(): string;
  generateMessageId(): string;
  saveDraftInput(input: { draftKey: string; draft: DraftInput }): void;
  queueSubmission(input: PendingWorkspaceDraftSubmission): void;
  revealWorkspaceTab(input: {
    serverId: string;
    workspaceId: string;
    target: WorkspaceTabTarget;
  }): void;
}

/**
 * Plan opens an unsent draft. Report queues one start through the same draft
 * composer used by Send; the menu never creates an agent or chooses its model.
 */
export function openProjectContextDraft(
  input: OpenProjectContextDraftInput,
  dependencies: OpenProjectContextDraftDependencies,
): { draftId: string; target: WorkspaceTabTarget } {
  const draftId = dependencies.generateDraftId();
  const target: WorkspaceTabTarget = { kind: "draft", draftId };
  const draft = buildProjectContextDraft(input.kind);
  dependencies.saveDraftInput({
    draftKey: buildDraftStoreKey({
      serverId: input.serverId,
      agentId: draftId,
      draftId,
    }),
    draft,
  });
  if (input.kind === "report") {
    dependencies.queueSubmission({
      serverId: input.serverId,
      workspaceId: input.workspaceId,
      draftId,
      clientMessageId: dependencies.generateMessageId(),
      timestamp: Date.now(),
      text: draft.text,
      attachments: [],
      useComposerSettings: true,
    });
  }
  dependencies.revealWorkspaceTab({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    target,
  });
  return { draftId, target };
}
