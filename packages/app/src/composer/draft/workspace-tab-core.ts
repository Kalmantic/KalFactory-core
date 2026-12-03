import { resolveSubmissionReadiness } from "@/provider-selection/provider-selection";
import type { PendingWorkspaceDraftSubmission } from "@/stores/workspace-draft-submission-store";

export interface WorkspaceDraftAutoSubmitConfig {
  provider: string;
  modeId: string | null;
  model: string | null;
  thinkingOptionId: string | null;
  featureValues: Record<string, unknown>;
}

/** Menu actions borrow the hydrated composer's settings; they never guess a provider. */
export function resolveWorkspaceDraftAutoSubmitConfig(
  pending: PendingWorkspaceDraftSubmission | null,
): WorkspaceDraftAutoSubmitConfig | null {
  if (!pending || pending.useComposerSettings) return null;
  return {
    provider: pending.provider,
    modeId: pending.modeId ?? null,
    model: pending.model ?? null,
    thinkingOptionId: pending.thinkingOptionId ?? null,
    featureValues: pending.featureValues ?? {},
  };
}

export interface DraftAgentSettings {
  provider: string | null;
  modeId: string | null;
  model: string | null;
  thinkingOptionId: string | null;
  featureValues: Record<string, unknown> | undefined;
}

/**
 * The settings a draft creates its agent with. A handed-over setup (the start chat's) is taken
 * whole: what it leaves unset stays unset, never filled from this tab's composer, whose
 * provider may differ (Claude's "auto" mode on a Pi agent).
 */
export function resolveDraftAgentSettings(input: {
  autoSubmitConfig: WorkspaceDraftAutoSubmitConfig | null;
  composerState: {
    selectedProvider: string | null;
    selectedMode: string;
    modeOptions: readonly { id: string }[];
    effectiveModelId: string | null;
    effectiveThinkingOptionId: string | null;
    featureValues: Record<string, unknown> | undefined;
  };
}): DraftAgentSettings {
  const { autoSubmitConfig, composerState } = input;
  if (autoSubmitConfig) {
    return {
      provider: autoSubmitConfig.provider,
      modeId: autoSubmitConfig.modeId || null,
      model: autoSubmitConfig.model || null,
      thinkingOptionId: autoSubmitConfig.thinkingOptionId || null,
      featureValues: autoSubmitConfig.featureValues,
    };
  }
  const modeIds = composerState.modeOptions.map((mode) => mode.id);
  const modeId = modeIds.includes(composerState.selectedMode)
    ? composerState.selectedMode
    : (modeIds[0] ?? null);
  return {
    provider: composerState.selectedProvider,
    modeId: modeId || null,
    model: composerState.effectiveModelId || null,
    thinkingOptionId: composerState.effectiveThinkingOptionId || null,
    featureValues: composerState.featureValues,
  };
}

export function shouldAllowEmptyDraftText(input: {
  allowsEmptyAutoSubmit: boolean;
  attachments: readonly unknown[];
}): boolean {
  return input.allowsEmptyAutoSubmit || input.attachments.length > 0;
}

export function validateDraftSubmission(input: {
  text: string;
  allowsEmptyAutoSubmit: boolean;
  composerState: {
    providerDefinitions: unknown[];
    selectedProvider: string | null;
    isModelLoading: boolean;
    effectiveModelId: string | null;
    availableModels: unknown[];
  };
  autoSubmitConfig: WorkspaceDraftAutoSubmitConfig | null;
  workspaceDirectory: string | null;
  hasClient: boolean;
}): string | null {
  const {
    text,
    allowsEmptyAutoSubmit,
    composerState,
    autoSubmitConfig,
    workspaceDirectory,
    hasClient,
  } = input;
  const readiness = resolveSubmissionReadiness({
    text,
    allowsEmptyAutoSubmit,
    providerCount: composerState.providerDefinitions.length,
    selection: {
      provider: composerState.selectedProvider,
      modelId: composerState.effectiveModelId ?? "",
      availableModels: composerState.availableModels,
      isModelLoading: composerState.isModelLoading,
    },
    autoSubmitConfig,
    workspaceDirectory,
    hasClient,
  });
  return readiness.ok ? null : (readiness.reason ?? null);
}
